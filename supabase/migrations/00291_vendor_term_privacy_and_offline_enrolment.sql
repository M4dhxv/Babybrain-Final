-- 00291_vendor_term_privacy_and_offline_enrolment.sql
--
-- Issues sheet 7 Dec (Term enrolments), rows 93 and 95.
--
--  93. Parent email addresses are not shared with providers: term_roster() and term_waitlist_roster()
--      return parent_email as NULL (the column stays, so an older vendor portal reads them as before and
--      simply shows the name).
--
--  95. "Add a family" as paid outside BabyBrain (vendor_enrol_in_term, 00288) was refused: the enrolment
--      runs the parent's own checks, which asked them to accept the provider's terms (00044) and to answer
--      the activity's booking question (00281). Neither is asked for a family the provider adds themselves:
--      both checks skip only while that function runs (bb.vendor_enrolling, which no client can set). Nothing
--      records the family as having accepted anything. "Send them a link to pay" is unchanged: the parent
--      accepts and answers at checkout.
--
-- Each function is the newest definition (00044, 00281, 00257, 00261) with only the lines marked 00291
-- changed. Needs 00288. Idempotent.

begin;

-- ---- Row 95: the provider's terms (00044)
create or replace function public.enforce_booking_policies()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_missing text;
begin
  -- 00291: a family the vendor adds to a term as paid outside BabyBrain (vendor_enrol_in_term, 00288)
  -- accepts nothing here: the provider takes that paperwork themselves. Only that function sets this.
  if coalesce(current_setting('bb.vendor_enrolling', true), '') = 'on' then
    return new;
  end if;
  -- Vendors entering a walk-in take the paperwork on paper; only the parent
  -- self-serve path is gated.
  if coalesce(auth.role(), '') = 'service_role' or new.guest_name is not null then
    return new;
  end if;

  select string_agg(p.title, ', ')
    into v_missing
  from public.session_required_policies(new.session_id) p
  where p.required
    and not (p.id = any(coalesce(new.policies_accepted, '{}'::uuid[])));

  if v_missing is not null then
    raise exception 'Please accept the provider''s terms before booking: %', v_missing;
  end if;
  return new;
end;
$$;

-- ---- Row 95: the booking question (00281's function)
CREATE OR REPLACE FUNCTION public.enforce_booking_insert_defaults()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_price numeric;
  v_paused boolean;
  v_session_paused boolean;
  v_provider uuid;
  v_provider_status text;
  v_is_manager boolean := false;
  v_starts_at timestamptz;
  v_cutoff int;
  v_info_enabled boolean;
begin
  if coalesce(auth.role(), '') = 'service_role' then
    return new;  -- trusted server path (Stripe webhook) sets its own state
  end if;

  select coalesce(s.price, a.price), a.bookings_paused, s.bookings_paused, a.provider_id,
         s.starts_at, coalesce(s.booking_cutoff_minutes, a.booking_cutoff_minutes),
         a.info_request_enabled, pr.status
    into v_price, v_paused, v_session_paused, v_provider,
         v_starts_at, v_cutoff, v_info_enabled, v_provider_status
  from public.activity_sessions s
  join public.activities a on a.id = s.activity_id
  left join public.providers pr on pr.id = a.provider_id
  where s.id = new.session_id;

  v_is_manager := v_provider in (select public.user_manage_provider_ids());

  -- H-1: a draft/suspended/pending provider is not taking bookings. Checked
  -- here so it covers the native, package-credit and make-up-token paths at
  -- once (all run as the caller, not the service role). A provider-less
  -- activity (v_provider_status null) is treated as available, unchanged.
  if coalesce(v_provider_status, 'active') <> 'active' then
    raise exception 'This provider is not currently taking bookings.';
  end if;

  -- 1.1: parents cannot book a paused class; vendors can still record manual
  -- bookings against it. The pause is per-session as well as per-activity, and
  -- the message says which.
  if not v_is_manager then
    if coalesce(v_paused, false) then
      raise exception 'Bookings for this class are currently paused.';
    end if;
    -- 00281: pausing one date closes it to one-off bookings. It no longer blocks a whole-term
    -- enrolment, whose seats cover every date (the kind is set only by the enrolment functions).
    if coalesce(v_session_paused, false)
       and coalesce(current_setting('bb.term_booking_kind', true), '') <> 'term' then
      raise exception 'Bookings for this session are currently paused — other dates may still be available.';
    end if;
  end if;

  if not v_is_manager
     and v_starts_at is not null
     and v_starts_at - make_interval(mins => coalesce(v_cutoff, 15)) <= now() then
    if coalesce(v_cutoff, 15) = 0 then
      raise exception 'This class has already started.';
    end if;
    raise exception 'Bookings for this class are closed.';
  end if;

  -- 1.3 (00074): the vendor's booking question must be answered — except on a
  -- companion seat of a multi-child booking (00084), where it rode in on the
  -- primary seat.
  -- 00291: nor from a family the vendor adds to a term as paid outside BabyBrain.
  if coalesce(v_info_enabled, false) and not v_is_manager
     and coalesce(current_setting('bb.vendor_enrolling', true), '') <> 'on'
     and coalesce(new.guest_name, '') = ''
     and coalesce(btrim(new.info_response), '') = '' then
    raise exception 'This class needs some extra information before you can book.';
  end if;

  new.amount := null;
  new.stripe_payment_intent := null;

  if v_is_manager and new.guest_name is not null then
    if new.payment_status is null or new.payment_status not in ('none', 'paid') then
      new.payment_status := 'none';
    end if;
    if new.status is distinct from 'waitlisted' then
      new.status := 'confirmed';
      new.waitlist_position := null;
    end if;
  else
    new.payment_status := 'none';
    if new.status = 'waitlisted' then
      null;
    else
      new.waitlist_position := null;
      if coalesce(v_price, 0) = 0 then
        new.status := 'confirmed';
      else
        new.status := 'pending';
      end if;
    end if;
  end if;
  return new;
end;
$function$;

-- ---- Row 93: the term roster (00257)
create or replace function public.term_roster(p_term_id uuid)
returns table (
  enrolment_id uuid,
  slot_id uuid,
  child_name text,
  child_dob date,
  parent_name text,
  parent_email text,
  price_cents int,
  sessions int,
  sessions_left int,
  joined_session_no int,
  paid boolean,
  status text,
  enrolled_at timestamptz
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if not exists (select 1 from public.terms t where t.id = p_term_id and t.provider_id in (select public.user_provider_ids())) then
    raise exception 'not authorized';
  end if;
  return query
  select e.id,
         e.slot_id,
         coalesce(c.name, 'Child'),
         c.date_of_birth,
         nullif(btrim(pp.full_name), ''),
         null::text,   -- 00291: the parent's email is not shared with the provider
         e.price_cents,
         e.sessions,
         (count(*) filter (where b.status in ('pending', 'confirmed') and s.starts_at > now()))::int,
         min(s.term_session_no),
         bool_and(b.payment_status = 'paid' or b.status = 'cancelled'),
         case
           when bool_or(b.status = 'confirmed') then 'enrolled'
           when bool_or(b.status = 'pending') then 'unpaid'
           else 'withdrawn'
         end,
         e.created_at
  from public.term_enrolments e
  join public.bookings b on b.term_enrolment_id = e.id
  join public.activity_sessions s on s.id = b.session_id
  left join public.children c on c.id = e.child_id
  left join public.parent_profiles pp on pp.id = e.user_id
  where e.term_id = p_term_id
  group by e.id, c.name, c.date_of_birth, pp.full_name, pp.email
  -- A checkout that was abandoned (every seat cancelled, none ever paid) is not
  -- a family on the term.
  having bool_or(b.status <> 'cancelled') or bool_or(b.payment_status = 'paid')
  order by e.created_at;
end;
$$;

-- ---- Row 93: the term waitlist (00261)
create or replace function public.term_waitlist_roster(p_term_id uuid)
returns table (
  kind              text,
  id                uuid,
  slot_id           uuid,
  session_id        uuid,
  session_starts_at timestamptz,
  child_name        text,
  child_dob         date,
  parent_name       text,
  parent_email      text,
  status            text,
  queue_position    int,
  joined_at         timestamptz
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if not exists (select 1 from public.terms t where t.id = p_term_id and t.provider_id in (select public.user_provider_ids())) then
    raise exception 'not authorized';
  end if;
  return query
  -- Waiting for a term place.
  select 'term'::text, w.id, w.slot_id, null::uuid, null::timestamptz,
         coalesce(c.name, 'Child'), c.date_of_birth, nullif(btrim(pp.full_name), ''), null::text,
         case when w.status = 'holding' then 'holding' when w.vendor_offered then 'offered' else 'waiting' end,
         w.position, w.created_at
  from public.term_waitlist w
  left join public.children c on c.id = w.child_id
  left join public.parent_profiles pp on pp.id = w.user_id
  where w.term_id = p_term_id and w.status in ('waiting', 'holding')
  union all
  -- Waiting for a trial, single or pack session of the term (00259).
  select coalesce(b.term_booking_kind, 'single'), b.id, s.term_slot_id, s.id, s.starts_at,
         coalesce(c.name, b.guest_name, 'Guest'), c.date_of_birth, nullif(btrim(pp.full_name), ''), null::text,
         case when b.waitlist_pay_invited then 'offered' else 'waiting' end,
         b.waitlist_position, b.created_at
  from public.bookings b
  join public.activity_sessions s on s.id = b.session_id
  join public.term_slots ts on ts.id = s.term_slot_id
  left join public.children c on c.id = b.child_id
  left join public.parent_profiles pp on pp.id = b.user_id
  where ts.term_id = p_term_id and b.status = 'waitlisted' and s.starts_at > now()
  order by 3, 5 nulls first, 11, 12;
end;
$$;

notify pgrst, 'reload schema';

commit;
