-- 00281_term_paused_date_and_one_withdrawal_notice.sql
--
-- Term audit items 10 and 11.
--
-- 10. A vendor who paused one date of a term blocked every whole-term enrolment: the check that runs
--     on each booking refused the paused date, and an enrolment books every date at once. A paused
--     date now stops one-off bookings only (single, trial, pack, ordinary), as before. Pausing the
--     whole activity still stops enrolments.
--
-- 11. A vendor withdrawing a family from a term cancelled each session separately, so the parent got
--     one "class cancelled" email per session, plus a make-up token notice per paid one. They now get
--     one message for the term, with the number of sessions and the total credited.
--
-- enforce_booking_insert_defaults() is 00193's with that one condition changed.
-- vendor_withdraw_from_term() is 00264's, muting the per-session notices and sending the summary.
-- Idempotent.

begin;

-- =============================================================
-- 1. A paused date does not block a whole-term enrolment
-- =============================================================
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
  if coalesce(v_info_enabled, false) and not v_is_manager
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

-- =============================================================
-- 2. One notice for a vendor's term withdrawal
-- =============================================================
create or replace function public.term_bulk_cancel_mute()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  return null;  -- the row is not written, so no email and no push
end;
$$;

revoke all on function public.term_bulk_cancel_mute() from public, anon, authenticated;

-- Only while vendor_withdraw_from_term() is cancelling (a setting it holds for that statement).
drop trigger if exists term_bulk_cancel_mute on public.notifications;
create trigger term_bulk_cancel_mute before insert on public.notifications
  for each row
  when (new.type in ('class_cancelled', 'make_up_token_issued')
        and current_setting('bb.term_bulk_cancel', true) = 'on')
  execute function public.term_bulk_cancel_mute();

create or replace function public.vendor_withdraw_from_term(p_enrolment_id uuid, p_refund_mode text, p_reason text default null)
returns int
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_e        public.term_enrolments;
  v_ids      uuid[];
  v_slots    uuid[];
  v_slot     uuid;
  v_n        int;
  v_seats    uuid[];
  v_sessions int;
  v_credit   int;
  v_term     text;
  v_activity text;
  v_provider text;
  v_child    text;
begin
  select * into v_e from public.term_enrolments where id = p_enrolment_id;
  if not found or v_e.provider_id not in (select public.user_manage_provider_ids()) then
    raise exception 'not authorized';
  end if;
  if p_refund_mode not in ('refund', 'none') then
    raise exception 'Choose refund or no refund.';
  end if;

  select array_agg(e.id), array_agg(e.slot_id) into v_ids, v_slots
  from public.term_enrolments e
  where e.id = p_enrolment_id or (v_e.combo_id is not null and e.combo_id = v_e.combo_id);

  perform set_config('bb.term_bulk_cancel', 'on', true);
  with gone as (
    update public.bookings b
       set status = 'cancelled',
           cancel_refund_mode = p_refund_mode,
           cancel_reason = nullif(btrim(p_reason), ''),
           cancelled_by = auth.uid()
      from public.activity_sessions s
     where s.id = b.session_id
       and b.term_enrolment_id = any (v_ids)
       and b.status in ('pending', 'confirmed', 'waitlisted')
       and s.starts_at > now()
    returning b.id, b.session_id, s.starts_at
  )
  select array_agg(g.id order by g.starts_at), count(distinct g.session_id), count(*)
    into v_seats, v_sessions, v_n
  from gone g;
  perform set_config('bb.term_bulk_cancel', 'off', true);

  if v_n > 0 and v_e.user_id is not null then
    select t.name, a.title, p.business_name into v_term, v_activity, v_provider
    from public.terms t
    join public.activities a on a.id = t.activity_id
    left join public.providers p on p.id = a.provider_id
    where t.id = v_e.term_id;
    select c.name into v_child from public.children c where c.id = v_e.child_id;
    select coalesce(sum(m.amount_cents), 0)::int into v_credit
    from public.make_up_tokens m where m.origin_booking_id = any (v_seats);

    insert into public.notifications (user_id, type, title, body, data)
    values (
      v_e.user_id,
      'class_cancelled',
      'Your place in the term was cancelled',
      coalesce(v_provider, 'The provider') || ' has cancelled ' ||
        coalesce(v_child || '''s place', 'your place') || ' in ' || coalesce(v_term, 'the term') ||
        ' (' || coalesce(v_activity, 'your class') || '): ' ||
        v_sessions || case when v_sessions = 1 then ' session.' else ' sessions.' end ||
        case
          when v_credit > 0 then ' $' || to_char(v_credit / 100.0, 'FM999990.00') || ' of make-up token was added.'
          when p_refund_mode = 'none' then ' No refund or make-up token was issued.'
          else ''
        end,
      jsonb_build_object(
        'activity_name', v_activity,
        'provider_name', v_provider,
        'child_name', v_child,
        'term_name', v_term,
        'sessions', v_sessions,
        'credit_cents', v_credit,
        'refund_mode', p_refund_mode,
        'reason', nullif(btrim(p_reason), ''),
        'url', '/profile?tab=bookings',
        'booking_id', v_seats[1]
      )
    );
  end if;

  -- 00260: a whole place may now be free.
  foreach v_slot in array v_slots loop
    perform public.offer_term_place(v_slot);
  end loop;
  return v_n;
end;
$$;

notify pgrst, 'reload schema';

commit;
