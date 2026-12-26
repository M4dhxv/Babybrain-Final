-- 00298_activity_trials_and_capacity_link.sql
--
-- Issues sheet, two items that were only partly done.
--
-- A. "Vendors can't currently offer trials for single sessions & packages": an option under an activity's price
--    to offer trials at a different price, with how many a child may have, the same as in terms.
--    Until now only a date the vendor marked as a trial (activity_sessions.is_trial, 00292) could be one. Now
--    the activity itself can offer trials: a parent may book any of its ordinary dates as a trial, at the trial
--    price, before paying for single sessions or a pack.
--      * activities.offer_trial / trial_price_cents / trial_limit.
--      * Such a seat is stored as bookings.term_booking_kind = 'trial' on a session outside a term, so the shared
--        count (trials_used), cancelling and "My bookings" already treat it as a trial.
--      * Same rules as the other trials outside a term (agreed 11 Dec): counted per child per vendor together
--        with term trials and trial sessions, one child per trial, no pack credit and no make-up credit.
--      * Only book_activity_trial() can make one. Not on a term's dates (the term has its own trial), a session
--        already marked as a trial, or a Wix-linked activity (Wix sets its price).
--      * It can be moved to another ordinary date of the same activity, still at the trial price.
--
-- B. "Could you extend your capacity?": its link opened the vendor home page. It now opens that session in
--    Manage schedule, as the "Someone joined your waitlist" email already does.
--
-- Safe for older app code: new columns with defaults (nothing is offered until a vendor switches it on), new
-- functions nothing old calls, and unchanged signatures. Every replaced function is production's own definition
-- of 26 Dec 2026 with only the lines marked 00298 changed. Idempotent.

begin;

-- 1. What the vendor sets on the activity.
alter table public.activities add column if not exists offer_trial boolean not null default false;
alter table public.activities add column if not exists trial_price_cents integer not null default 0;
alter table public.activities add column if not exists trial_limit integer not null default 1;
alter table public.activities drop constraint if exists activities_trial_price_cents_check;
alter table public.activities add constraint activities_trial_price_cents_check check (trial_price_cents >= 0);
alter table public.activities drop constraint if exists activities_trial_limit_check;
alter table public.activities add constraint activities_trial_limit_check check (trial_limit between 1 and 10);
comment on column public.activities.offer_trial is
  'Parents may book an ordinary date of this activity as a trial at trial_price_cents (00298).';

-- 2. How many trials a child may have here: the activity's own number when it offers trials, else its published
--    term's, else 1.
create or replace function public.trial_limit_for_activity(p_activity uuid)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select a.trial_limit from public.activities a where a.id = p_activity and a.offer_trial),   -- 00298
    (select max(t.trial_limit) from public.terms t
      where t.activity_id = p_activity and t.status = 'published' and t.allow_trial),
    1);
$$;
revoke all on function public.trial_limit_for_activity(uuid) from public, anon, authenticated;

-- 3. What one booked seat costs. The session's price, except a trial the activity offers, which costs the
--    activity's trial price. (A term's seats are priced by /api/terms/checkout, not here.) Internal.
create or replace function public.booking_seat_price(p_booking uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select case
           when b.term_booking_kind = 'trial' and s.term_slot_id is null and not s.is_trial
             then round(a.trial_price_cents / 100.0, 2)
           else public.session_price(s.id)
         end
  from public.bookings b
  join public.activity_sessions s on s.id = b.session_id
  join public.activities a on a.id = s.activity_id
  where b.id = p_booking;
$$;
revoke all on function public.booking_seat_price(uuid) from public, anon, authenticated;
grant execute on function public.booking_seat_price(uuid) to service_role;

-- 4. The gate on a new booking: a date marked as a trial (00292), and now a trial the activity offers.
create or replace function public.trial_session_gate()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_s     record;
  v_limit int;
  v_offer boolean := coalesce(current_setting('bb.activity_trial', true), '') = 'on';          -- 00298
begin
  if coalesce(auth.role(), '') = 'service_role' then
    return new;                       -- trusted server paths
  end if;
  select s.is_trial, s.activity_id, s.term_slot_id, s.wix_slot_key, a.provider_id,
         a.offer_trial, a.trial_price_cents, a.wix_service_id, a.wix_service_type, a.wix_event_id
    into v_s
  from public.activity_sessions s
  join public.activities a on a.id = s.activity_id
  where s.id = new.session_id;
  if v_s.term_slot_id is not null then
    return new;                       -- a term's date: term_session_gate's business
  end if;
  -- 00298: outside a term the kind is only ever what book_activity_trial() asked for, never what a caller sent.
  new.term_booking_kind := null;
  if not coalesce(v_s.is_trial, false) and not v_offer then
    return new;
  end if;
  if v_offer then
    if coalesce(v_s.is_trial, false) or not coalesce(v_s.offer_trial, false)
       or v_s.wix_slot_key is not null or v_s.wix_service_id is not null
       or v_s.wix_service_type is not null or v_s.wix_event_id is not null then
      raise exception 'This class doesn''t offer a trial on that date. Refresh the page and try again.';
    end if;
    if new.monthly_enrolment_id is not null then
      raise exception 'You are on monthly billing for this class, so a trial can''t be booked.';
    end if;
  elsif v_s.provider_id in (select public.user_manage_provider_ids()) then
    return new;                       -- the vendor (or admin) adding their own booking
  end if;
  if new.package_purchase_id is not null then
    raise exception 'A trial session can''t be booked with a pack credit.';
  end if;
  if new.child_id is null and coalesce(btrim(new.guest_name), '') <> '' then
    raise exception 'A trial session is for one child. Book each of your children separately.';
  end if;
  -- One family's two tabs can't both take the last trial.
  perform pg_advisory_xact_lock(hashtext('trial:' || v_s.provider_id::text || ':' || coalesce(new.child_id, new.user_id)::text));
  v_limit := public.trial_limit_for_activity(v_s.activity_id);
  -- A waitlist place is checked too: there is no point waiting for a trial the child can't take.
  if public.trials_used(v_s.provider_id, new.user_id, new.child_id) >= v_limit then
    if v_offer then
      raise exception 'This child has already had their trial with this provider. Book this as a single session instead.';
    end if;
    raise exception 'This child has already had their trial with this provider, so this trial session can''t be booked.';
  end if;
  if v_offer then
    new.term_booking_kind := 'trial';
    -- booking_insert_defaults decided free or paid from the ordinary price; a trial goes by its own.
    if new.status is distinct from 'waitlisted' then
      new.status := case when v_s.trial_price_cents = 0 then 'confirmed' else 'pending' end;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.trial_session_gate() from public, anon, authenticated;

-- 5. A parent books a trial the activity offers: one place for one child.
create or replace function public.book_activity_trial(
  p_session_id uuid,
  p_child_id   uuid,
  p_policies   uuid[] default '{}'::uuid[],
  p_medical    text default null,
  p_info       text default null
)
returns table(group_id uuid, status text, waitlisted_count integer)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Please log in again to book';
  end if;
  if p_child_id is null then
    raise exception 'Choose which child the trial is for.';
  end if;
  if exists (select 1 from public.activity_sessions s where s.id = p_session_id and s.term_slot_id is not null) then
    raise exception 'That date is part of a term. Book its trial from the term instead.';
  end if;
  perform set_config('bb.activity_trial', 'on', true);
  return query select * from public.book_party(p_session_id, p_child_id, '{}'::text[], p_policies, p_medical, p_info);
  perform set_config('bb.activity_trial', '', true);
end;
$$;
revoke all on function public.book_activity_trial(uuid, uuid, uuid[], text, text) from public, anon;
grant execute on function public.book_activity_trial(uuid, uuid, uuid[], text, text) to authenticated, service_role;

-- 6. book_party hands back an unfinished attempt on the same session. A trial attempt and an ordinary one are
--    priced differently, so each only picks up its own kind (and a trial, its own child).
CREATE OR REPLACE FUNCTION public.book_party(p_session_id uuid, p_child_id uuid DEFAULT NULL::uuid, p_guest_names text[] DEFAULT '{}'::text[], p_policies uuid[] DEFAULT '{}'::uuid[], p_medical text DEFAULT NULL::text, p_info text DEFAULT NULL::text)
 RETURNS TABLE(group_id uuid, status text, waitlisted_count integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_user          uuid := auth.uid();
  v_seats         int  := 1 + coalesce(array_length(p_guest_names, 1), 0);
  v_group         uuid := gen_random_uuid();
  v_existing_group uuid;
  v_session       record;
  v_child         uuid;
  v_status        text;
  v_id            uuid;
  v_i             int;
  v_any_pending   boolean := false;
  v_any_confirmed boolean := false;
  v_waitlisted_count int := 0;
  v_ret           text;
  v_trial         boolean := coalesce(current_setting('bb.activity_trial', true), '') = 'on';  -- 00298
begin
  if v_user is null then
    raise exception 'Please log in again to book';
  end if;
  if v_seats < 1 or v_seats > 6 then
    raise exception 'You can book between 1 and 6 places at a time';
  end if;

  select s.id, s.activity_id, s.capacity, a.provider_id, a.bookings_paused
    into v_session
  from public.activity_sessions s
  join public.activities a on a.id = s.activity_id
  where s.id = p_session_id;
  if not found then
    raise exception 'That class time is no longer available — please pick another';
  end if;
  if coalesce(v_session.bookings_paused, false) then
    raise exception 'Bookings for this class are currently paused.';
  end if;

  if p_child_id is not null then
    select c.id into v_child
    from public.children c
    where c.id = p_child_id and c.parent_id = v_user;
    if v_child is null then
      raise exception 'That child is no longer on your profile — pick another';
    end if;
  end if;

  -- Already have an unpaid attempt on this exact session (a failed card, an
  -- abandoned Stripe tab, or just retrying)? Hand it back instead of
  -- inserting another one — /api/bookings/checkout resumes payment on an
  -- existing group the same way it always could. Deliberately scoped to
  -- 'pending' only, not 'waitlisted': a waitlisted attempt has nothing to
  -- dedupe against (no payment pending), and a parent retrying it is
  -- legitimately checking whether a seat has opened up.
  select b.booking_group_id into v_existing_group
  from public.bookings b
  where b.user_id = v_user
    and b.session_id = p_session_id
    and b.status = 'pending'
    and b.payment_status = 'none'
    -- 00298
    and v_trial = (coalesce(b.term_booking_kind, '') = 'trial'
                   and exists (select 1 from public.activity_sessions x where x.id = b.session_id and x.term_slot_id is null))
    and (not v_trial or b.child_id = v_child)
  limit 1;

  if v_existing_group is not null then
    v_group := v_existing_group;
    select
      bool_or(status = 'pending'),
      bool_or(status = 'confirmed'),
      count(*) filter (where status = 'waitlisted')
    into v_any_pending, v_any_confirmed, v_waitlisted_count
    from public.bookings
    where booking_group_id = v_group;
  else
    -- No capacity gate here. handle_booking_insert waitlists each row that
    -- doesn't fit, in order, so the party is taken as far as the session allows.
    for v_i in 1..v_seats loop
      insert into public.bookings (user_id, session_id, child_id, guest_name, policies_accepted,
                                   medical_disclosure, info_response, booking_group_id)
      values (
        v_user,
        p_session_id,
        case when v_i = 1 then v_child else null end,
        case when v_i = 1 then null
             else coalesce(nullif(btrim(p_guest_names[v_i - 1]), ''), 'Guest child') end,
        coalesce(p_policies, '{}'::uuid[]),
        case when v_i = 1 then nullif(btrim(p_medical), '') else null end,
        case when v_i = 1 then nullif(btrim(p_info), '') else null end,
        v_group
      )
      returning bookings.id, bookings.status into v_id, v_status;

      if v_status = 'waitlisted' then
        v_waitlisted_count := v_waitlisted_count + 1;
      elsif v_status = 'pending' then
        v_any_pending := true;
      elsif v_status = 'confirmed' then
        v_any_confirmed := true;
      end if;
    end loop;
  end if;

  -- Return contract read by the parent app (see file header): prefer
  -- 'pending' (something needs paying, send the party to Stripe), else
  -- 'confirmed' as soon as any seat is genuinely in, only 'waitlisted' when
  -- nothing fit at all. waitlisted_count is the leftover for the caller to
  -- show alongside a non-'waitlisted' status.
  if v_any_pending then
    v_ret := 'pending';
  elsif v_any_confirmed then
    v_ret := 'confirmed';
  else
    v_ret := 'waitlisted';
  end if;

  return query select v_group, v_ret, v_waitlisted_count;
end;
$function$;

-- 7. Moving one: to another ordinary date of the same activity. (term_booking_move_guard and
--    trial_reschedule_dates already ask this function.)
CREATE OR REPLACE FUNCTION public.trial_move_problem(p_from uuid, p_to uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_from record;
  v_to   record;
begin
  select s.activity_id, s.is_trial, s.term_slot_id, ts.term_id, o.trial_price_cents
    into v_from
  from public.activity_sessions s
  left join public.term_slots ts on ts.id = s.term_slot_id
  left join lateral public.term_slot_offer(ts.id) o on true
  where s.id = p_from;

  select s.activity_id, s.is_trial, s.term_slot_id, s.status, ts.term_id, t.status as term_status,
         o.offer_trial, o.trial_price_cents
    into v_to
  from public.activity_sessions s
  left join public.term_slots ts on ts.id = s.term_slot_id
  left join public.terms t on t.id = ts.term_id
  left join lateral public.term_slot_offer(ts.id) o on true
  where s.id = p_to;

  if v_from.term_slot_id is not null then
    if v_to.term_id is distinct from v_from.term_id then
      return 'A trial can only be moved to another trial date in the same term.';
    end if;
    if v_to.term_status is distinct from 'published' or v_to.status = 'cancelled' then
      return 'That date is not open for booking. Pick another date.';
    end if;
    if not coalesce(v_to.offer_trial, false) then
      return 'That date doesn''t offer a trial. Pick another date.';
    end if;
    if v_to.trial_price_cents is distinct from v_from.trial_price_cents then
      return 'That date is priced differently, so it can''t be swapped online. Ask the provider if you need it.';
    end if;
    return null;
  end if;

  -- 00298: a trial on an ordinary date. The trial price is the activity's, so it is the same on every date.
  if not coalesce(v_from.is_trial, false) then
    if v_to.activity_id is distinct from v_from.activity_id or coalesce(v_to.is_trial, false) or v_to.term_slot_id is not null then
      return 'This trial can only be moved to another ordinary date of the same class.';
    end if;
    if v_to.status = 'cancelled' then
      return 'That date is not open for booking. Pick another date.';
    end if;
    return null;
  end if;

  if v_to.activity_id is distinct from v_from.activity_id or not coalesce(v_to.is_trial, false) then
    return 'A trial can only be moved to another trial session of the same class.';
  end if;
  if v_to.status = 'cancelled' then
    return 'That date is not open for booking. Pick another date.';
  end if;
  if public.session_price(p_to) is distinct from public.session_price(p_from) then
    return 'That date is priced differently, so it can''t be swapped online. Ask the provider if you need it.';
  end if;
  return null;
end;
$function$;

-- 8. Taking a waitlist place re-checks the limit, as for a trial session.
CREATE OR REPLACE FUNCTION public.claim_waitlist_seats(p_seat_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_session uuid;
  v_cap     int;
  v_taken   int;
  r         record;
begin
  select b.session_id into v_session from public.bookings b where b.id = p_seat_ids[1];
  if v_session is null then
    raise exception 'Booking not found';
  end if;
  -- Same session-row lock every booking path takes, so two claims (or a
  -- claim and a fresh booking) can't both see the same free seat.
  perform 1 from public.activity_sessions s where s.id = v_session for update;
  select s.capacity into v_cap from public.activity_sessions s where s.id = v_session;
  -- 00292: a trial session. The child may have had their trial elsewhere while waiting.
  -- (The seat itself is still waitlisted, so it is not in the count.)
  for r in
    select b.user_id, b.child_id, a.provider_id, s.activity_id
    from public.bookings b
    join public.activity_sessions s on s.id = b.session_id
    join public.activities a on a.id = s.activity_id
    where b.id = any(p_seat_ids) and b.status = 'waitlisted'
      and (s.is_trial or (b.term_booking_kind = 'trial' and s.term_slot_id is null))   -- 00298
  loop
    if public.trials_used(r.provider_id, r.user_id, r.child_id) >= public.trial_limit_for_activity(r.activity_id) then
      raise exception 'This child has already had their trial with this provider, so this waitlist place can''t be taken. Leave the waitlist and pick another date.';
    end if;
  end loop;
  select count(*) into v_taken from public.bookings b
   where b.session_id = v_session and b.status in ('pending', 'confirmed');
  for r in
    select b.id, b.waitlist_pay_invited
      from public.bookings b
     where b.id = any(p_seat_ids) and b.status = 'waitlisted'
     order by b.waitlist_position nulls last, b.created_at
  loop
    if v_cap is null or v_taken < v_cap or r.waitlist_pay_invited then
      update public.bookings set status = 'pending', pending_since = now() where id = r.id;
      v_taken := v_taken + 1;
    else
      raise exception 'That spot has been taken — you''re still on the waitlist.';
    end if;
  end loop;
end;
$function$;

-- 9. A used trial closes the child's other trial waitlist places, these included.
CREATE OR REPLACE FUNCTION public.term_trial_used_close_waits()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_provider uuid;
  v_used     int;
  r          record;
begin
  -- 00292: a term trial, or a session the vendor marked as a trial. The trigger now fires on
  -- every confirmed booking, so anything else leaves here.
  select a.provider_id into v_provider
  from public.activity_sessions s
  join public.activities a on a.id = s.activity_id
  where s.id = new.session_id
    and (new.term_booking_kind = 'trial' or s.is_trial);
  if v_provider is null then
    return null;
  end if;

  -- The trials this child has taken with the vendor (as term_session_gate counts them).
  v_used := public.trials_used(v_provider, new.user_id, new.child_id);

  for r in
    select b.id, b.user_id, b.child_id, s.starts_at, t.name as term_name, t.trial_limit, t.allow_singles,
           a.title, a.slug, b.session_id, t.id as term_id
    from public.bookings b
    join public.activity_sessions s on s.id = b.session_id
    join public.term_slots ts on ts.id = s.term_slot_id
    join public.terms t on t.id = ts.term_id
    join public.activities a on a.id = t.activity_id
    where b.status = 'waitlisted' and b.term_booking_kind = 'trial'
      and t.provider_id = v_provider
      and b.id <> new.id
      and ((new.child_id is not null and b.child_id = new.child_id)
           or (new.child_id is null and b.child_id is null and b.user_id = new.user_id))
  loop
    -- 00295: each term counts by its own rule (terms.trial_scope).
    continue when public.term_trials_used(r.term_id, r.user_id, r.child_id) < r.trial_limit;
    -- Left the way a parent leaves a waitlist place: nothing was paid.
    update public.bookings
       set status = 'cancelled', cancel_refund_mode = 'refund', cancel_reason = 'Trial already used'
     where id = r.id and status = 'waitlisted';
    insert into public.notifications (user_id, type, title, body, data)
    values (
      r.user_id,
      'term_trial_waitlist_closed',
      'Your trial waitlist place has closed',
      coalesce((select c.name from public.children c where c.id = r.child_id), 'Your child')
        || ' has now used their trial with this provider, so the waitlist place for a trial on '
        || to_char(r.starts_at at time zone 'Asia/Singapore', 'Dy FMDD Mon') || ' (' || coalesce(r.title, 'the class') || ') has closed. '
        || case when r.allow_singles
                then 'You can book that session as a single session instead.'
                else r.term_name || ' doesn''t offer single sessions, but you can enrol in the whole term.' end
        || ' You haven''t been charged anything.',
      jsonb_build_object(
        'url', case when r.allow_singles
                    then '/book?slug=' || coalesce(r.slug, '') || '&session=' || r.session_id || '&mode=single'
                    else '/book?slug=' || coalesce(r.slug, '') || '&mode=term' end,
        'term_name', r.term_name,
        'activity_name', r.title,
        'singles_offered', r.allow_singles
      )
    );
  end loop;

  -- 00292: waitlist places on the vendor's trial sessions outside a term.
  for r in
    select b.id, b.user_id, b.child_id, s.starts_at, a.id as activity_id, a.title, a.slug
    from public.bookings b
    join public.activity_sessions s on s.id = b.session_id
    join public.activities a on a.id = s.activity_id
    where b.status = 'waitlisted'
      and (s.is_trial or (b.term_booking_kind = 'trial' and s.term_slot_id is null))   -- 00298
      and a.provider_id = v_provider
      and b.id <> new.id
      and ((new.child_id is not null and b.child_id = new.child_id)
           or (new.child_id is null and b.child_id is null and b.user_id = new.user_id))
  loop
    continue when v_used < public.trial_limit_for_activity(r.activity_id);
    update public.bookings
       set status = 'cancelled', cancel_refund_mode = 'refund', cancel_reason = 'Trial already used'
     where id = r.id and status = 'waitlisted';
    insert into public.notifications (user_id, type, title, body, data)
    values (
      r.user_id,
      'trial_waitlist_closed',
      'Your trial waitlist place has closed',
      coalesce((select c.name from public.children c where c.id = r.child_id), 'Your child')
        || ' has now had their trial with this provider, so the waitlist place for the trial session on '
        || to_char(r.starts_at at time zone 'Asia/Singapore', 'Dy FMDD Mon') || ' (' || coalesce(r.title, 'the class') || ') has closed.'
        || ' You haven''t been charged anything.',
      jsonb_build_object(
        'url', '/book?slug=' || coalesce(r.slug, ''),
        'activity_name', r.title
      )
    );
  end loop;
  return null;
end;
$function$;

-- 10. A vendor's "Promote": a free trial on a paid class has nothing to pay.
CREATE OR REPLACE FUNCTION public.promote_waitlist_entry(p_booking_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_bk       public.bookings;
  v_settled  boolean;
begin
  select * into v_bk from public.bookings where id = p_booking_id;
  if v_bk.id is null then
    raise exception 'Booking not found';
  end if;
  if v_bk.provider_id is null or v_bk.provider_id not in (select public.user_manage_provider_ids()) then
    raise exception 'not authorized';
  end if;
  if v_bk.status <> 'waitlisted' then
    return;
  end if;

  v_settled :=
       v_bk.payment_status = 'paid'
    or v_bk.package_purchase_id is not null
    or exists (
         select 1 from public.make_up_tokens t
         where t.redeemed_booking_id = v_bk.id and t.status = 'redeemed')
    or coalesce(public.booking_seat_price(v_bk.id), 0) = 0;

  if v_settled then
    update public.bookings
    set status = 'confirmed', waitlist_position = null, waitlist_pay_invited = false
    where id = p_booking_id;

    insert into public.notifications (user_id, type, title, body, data)
    select user_id, 'waitlist_promoted', 'You''re off the waitlist! 🎉',
           'A spot opened up and your place is now confirmed.',
           public.session_email_details(v_bk.session_id) || jsonb_build_object(
             'url', '/profile?tab=bookings',
             'booking_id', p_booking_id)
    from public.bookings where id = p_booking_id and user_id is not null;
  else
    update public.bookings set waitlist_pay_invited = true where id = p_booking_id;
    perform public.notify_waitlist_spot_open(p_booking_id);
  end if;
end;
$function$;

-- 11. A cancelled seat paid with no amount on record is made good at what that seat costs.
CREATE OR REPLACE FUNCTION public.compensate_cancelled_booking()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_pur            public.package_purchases;
  v_pack_usable    boolean := false;
  v_allowed        uuid[];
  v_activity_title text;
  v_activity_slug  text;
  v_activity_live  boolean;
  v_provider_name  text;
  v_mode           text;
  v_token_id       uuid;
  v_returned       int := 0;
  v_cash_cents     int := 0;
  v_value_cents    int := 0;
  v_gain           int := 0;
  v_url            text;
begin
  -- Only the transition INTO cancelled, once.
  if new.status <> 'cancelled' or old.status is not distinct from 'cancelled' then
    return new;
  end if;

  if new.user_id is null or new.provider_id is null then
    return new;
  end if;

  -- 0. Reserved but never settled.
  v_returned := public.return_make_up_credit(new.id, null, array['held']);
  if v_returned > 0 and new.payment_status <> 'paid' then
    return new;
  end if;

  select a.title, a.slug, p.business_name,
         coalesce(nullif(new.cancel_refund_mode, ''), a.cancellation_refund_mode, 'refund'),
         (a.is_published and a.archived_at is null
            and a.wix_missing_since is null and a.wix_removed_at is null)
    into v_activity_title, v_activity_slug, v_provider_name, v_mode, v_activity_live
  from public.activity_sessions s
  join public.activities a on a.id = s.activity_id
  join public.providers   p on p.id = new.provider_id
  where s.id = new.session_id;

  if not coalesce(v_activity_live, false) then
    v_activity_slug := null;
  end if;
  v_url := case when v_activity_slug is not null then '/book?slug=' || v_activity_slug else '/profile?tab=makeup' end;

  -- 1. The cash already went back on this same update.
  if new.payment_status = 'refunded' then
    v_gain := public.return_make_up_credit(new.id, null, array['applied']);
    if v_gain > 0 then
      insert into public.notifications (user_id, type, title, body, data)
      values (new.user_id, 'make_up_token_returned', 'Make-up token balance updated',
        'The make-up token you used for ' || coalesce(v_activity_title, 'a class') || ' is back in your '
          || coalesce(v_provider_name, 'provider') || ' balance.',
        jsonb_build_object('activity_name', v_activity_title, 'provider_name', v_provider_name,
          'url', v_url, 'amount_cents', v_gain, 'booking_id', new.id));
    end if;
    return new;
  end if;

  -- 2. The provider withholds compensation for this class.
  if v_mode = 'none' then
    return new;
  end if;

  -- 3. Paid (all or part) with make-up credit.
  if exists (select 1 from public.make_up_token_spends s where s.booking_id = new.id and s.status = 'applied') then
    v_gain := public.return_make_up_credit(new.id, null, array['applied']);
    if new.payment_status = 'paid' then
      v_cash_cents := greatest(round(coalesce(new.amount, 0) * 100)::int - v_gain, 0);
      if v_cash_cents > 0 and not exists (select 1 from public.make_up_tokens where origin_booking_id = new.id) then
        insert into public.make_up_tokens
          (provider_id, user_id, child_id, origin_booking_id, status, issued_by, expires_at, auto_issued,
           amount_cents, balance_cents)
        values
          (new.provider_id, new.user_id, new.child_id, new.id, 'issued', null, null, true,
           v_cash_cents, v_cash_cents)
        returning id into v_token_id;
        v_gain := v_gain + v_cash_cents;
      end if;
    end if;
    insert into public.notifications (user_id, type, title, body, data)
    values (new.user_id, 'make_up_token_returned', 'Make-up token balance updated',
      'Your cancelled booking for ' || coalesce(v_activity_title, 'a class') || ' has gone back into your '
        || coalesce(v_provider_name, 'provider') || ' make-up token balance.',
      jsonb_build_object('activity_name', v_activity_title, 'provider_name', v_provider_name,
        'url', v_url, 'amount_cents', v_gain, 'token_id', v_token_id, 'booking_id', new.id));
    return new;
  end if;

  -- 4. Booked against a package credit.
  if new.package_purchase_id is not null then
    select * into v_pur
    from public.package_purchases
    where id = new.package_purchase_id
    for update;
    if not found then
      return new;
    end if;

    v_pack_usable := v_pur.status <> 'expired'
                     and (v_pur.expires_at is null or v_pur.expires_at > now());

    if v_pack_usable then
      select pk.activity_ids into v_allowed
      from public.packages pk where pk.id = v_pur.package_id;
      if v_allowed is not null and array_length(v_allowed, 1) > 0 then
        v_pack_usable := exists (
          select 1 from public.activities x
          where x.id = any (v_allowed)
            and x.is_published and x.archived_at is null
            and x.wix_missing_since is null and x.wix_removed_at is null
        );
      end if;
    end if;

    if v_pack_usable then
      update public.package_purchases
      set credits_remaining = credits_remaining + 1,
          status = case when status = 'used' then 'active' else status end
      where id = v_pur.id;

      insert into public.notifications (user_id, type, title, body, data)
      values (
        new.user_id,
        'package_credit_returned',
        'Package credit returned',
        'Your credit for ' || coalesce(v_activity_title, 'a class') ||
          ' is back on your ' || coalesce(v_provider_name, 'provider') || ' package.',
        jsonb_build_object(
          'activity_name', v_activity_title,
          'provider_name', v_provider_name,
          'url', case when v_activity_slug is not null then '/book?slug=' || v_activity_slug else '/profile?tab=packages' end,
          'booking_id', new.id,
          'package_purchase_id', v_pur.id
        )
      );
      return new;
    end if;
    -- pack expired, or limited to activities that are all gone: fall through to a new lot
    v_value_cents := round(coalesce(public.session_price(new.session_id), 0) * 100)::int;
  else
    -- No credit was spent, so only a paid booking earns compensation.
    if new.payment_status <> 'paid' then
      return new;
    end if;
    v_value_cents := coalesce(
      nullif(round(coalesce(new.amount, 0) * 100)::int, 0),
      round(coalesce(public.booking_seat_price(new.id), 0) * 100)::int, 0);   -- 00298
  end if;

  -- 5. A new automatic lot worth what the booking cost.
  if v_value_cents <= 0 then
    return new;
  end if;
  if exists (select 1 from public.make_up_tokens where origin_booking_id = new.id) then
    return new;  -- already compensated for this booking
  end if;

  insert into public.make_up_tokens
    (provider_id, user_id, child_id, origin_booking_id, status, issued_by, expires_at, auto_issued,
     amount_cents, balance_cents)
  values
    (new.provider_id, new.user_id, new.child_id, new.id, 'issued', null, null, true,
     v_value_cents, v_value_cents)
  returning id into v_token_id;

  insert into public.notifications (user_id, type, title, body, data)
  values (
    new.user_id,
    'make_up_token_issued',
    'Make-up token issued',
    'Your cancelled booking for ' || coalesce(v_activity_title, 'a class') ||
      ' is now $' || to_char(v_value_cents / 100.0, 'FM999990.00') || ' of make-up token with ' ||
      coalesce(v_provider_name, 'the provider') || '. Use it on anything they offer. It doesn''t expire.',
    jsonb_build_object(
      'activity_name', v_activity_title,
      'provider_name', v_provider_name,
      'url', v_url,
      'token_id', v_token_id,
      'booking_id', new.id,
      'amount_cents', v_value_cents
    )
  );

  return new;
end;
$function$;

-- 11b. A make-up token a vendor gives for a booking is worth what that seat cost, a trial included.
CREATE OR REPLACE FUNCTION public.make_up_tokens_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_privileged boolean :=
    coalesce(current_setting('bb.credit_write', true), '') = 'on'
    or coalesce(auth.role(), '') = 'service_role'
    or auth.uid() is null;
  v_cents int;
begin
  if tg_op = 'INSERT' then
    if not v_privileged then
      if new.origin_booking_id is null then
        raise exception 'A make-up token is issued for a booking.';
      end if;
      select coalesce(
               nullif(round(coalesce(b.amount, 0) * 100)::int, 0),
               nullif(round(coalesce(public.booking_seat_price(b.id), 0) * 100)::int, 0),
               0)
        into v_cents
      from public.bookings b
      where b.id = new.origin_booking_id and b.provider_id = new.provider_id;
      if v_cents is null then
        raise exception 'That booking is not one of yours.';
      end if;
      if v_cents <= 0 then
        raise exception 'This booking was free, so there is nothing to credit.';
      end if;
      new.amount_cents := v_cents;
      new.balance_cents := v_cents;
      new.status := 'issued';
      new.redeemed_booking_id := null;
    elsif new.balance_cents = 0 and new.amount_cents > 0 and new.status = 'issued' then
      new.balance_cents := new.amount_cents;
    end if;
    return new;
  end if;

  -- UPDATE
  if not v_privileged and (
       new.amount_cents is distinct from old.amount_cents
       or new.balance_cents is distinct from old.balance_cents
       or new.user_id is distinct from old.user_id
       or new.provider_id is distinct from old.provider_id) then
    raise exception 'The amount of a make-up token cannot be edited.';
  end if;
  return new;
end;
$function$;

-- 12. "A spot is available" opens the booking page with the trial still chosen.
CREATE OR REPLACE FUNCTION public.notify_waitlist_spot_open(p_booking uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_bk   public.bookings;
  v_slug text;
begin
  select * into v_bk from public.bookings where id = p_booking;
  if not found or v_bk.user_id is null then return; end if;
  select a.slug into v_slug
    from public.activity_sessions s join public.activities a on a.id = s.activity_id
   where s.id = v_bk.session_id;
  insert into public.notifications (user_id, type, title, body, data)
  values (
    v_bk.user_id,
    'waitlist_available',
    'A spot is available — book now',
    'A place has come free on a class you''re on the waitlist for. Book now to '
      || 'take it; the first to book gets the spot. You haven''t been charged anything.',
    public.session_email_details(v_bk.session_id) || jsonb_build_object(
      -- A vendor "Promote" is a personal offer that can go over capacity, so
      -- it keeps the Pay now link on the parent's bookings; everyone else
      -- books the freed seat like any other booking.
      'url', case when v_bk.waitlist_pay_invited or v_slug is null
                  then '/profile?tab=bookings'
                  else '/book?slug=' || v_slug || '&session=' || v_bk.session_id
                       -- 00259: a term session opens in the way it was booked.
                       || case when v_bk.term_booking_kind = 'trial'                      -- 00298
                                    and exists (select 1 from public.activity_sessions x
                                                where x.id = v_bk.session_id and x.term_slot_id is null)
                               then '&trial=1'
                               when v_bk.term_booking_kind in ('single', 'trial', 'package')
                               then '&mode=' || v_bk.term_booking_kind
                               else '' end
             end,
      'booking_id', v_bk.id,
      'session_id', v_bk.session_id
    )
  );
end;
$function$;

-- 13. "Could you extend your capacity?" opens that session in Manage schedule.
CREATE OR REPLACE FUNCTION public.notify_provider_booking_received()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_capacity int;
  v_taken int;
  v_spaces_left int;
  v_e public.term_enrolments;
  v_key text;
begin
  if new.status = 'confirmed'
     and coalesce(old.status, '') <> 'confirmed'
     and new.provider_id is not null then

    -- 00184 (lost in 00228): a manual booking is the vendor's own offline record. No email to them.
    if new.user_id is null and new.guest_name is not null then
      return new;
    end if;

    -- 00288: the seats of a term enrolment send ONE 'provider_term_enrolled' for the enrolment (a pair of
    -- slots counts once), listing every date. None when the vendor enrolled the family themselves.
    if new.term_enrolment_id is not null then
      if coalesce(current_setting('bb.vendor_enrolling', true), '') = 'on' then
        return new;
      end if;
      select * into v_e from public.term_enrolments where id = new.term_enrolment_id;
      if not found then
        return new;
      end if;
      v_key := coalesce(v_e.combo_id, v_e.id)::text;
      if exists (
        select 1 from public.notifications n
        where n.type = 'provider_term_enrolled' and n.data ->> 'enrolment_key' = v_key
      ) then
        return new;
      end if;

      insert into public.notifications (user_id, type, title, body, data)
      select m.user_id, 'provider_term_enrolled', 'New term enrolment 🎉',
             coalesce(c.name, 'A child') || ' is enrolled in ' || t.name || ' (' || a.title || ').',
             public.session_email_details(new.session_id) || jsonb_build_object(
               'url', '/vendor/#/term-enrolments?term=' || t.id,
               'booking_id', new.id,
               'term_id', t.id,
               'term_name', t.name,
               'child_name', c.name,
               'parent_name', nullif(btrim(pp.full_name), ''),
               'enrolment_id', v_e.id,
               'enrolment_key', v_key,
               'dates', (
                 select jsonb_agg(to_char(s2.starts_at at time zone 'Asia/Singapore', 'Dy DD Mon, HH12:MI AM') order by s2.starts_at)
                 from public.term_enrolments e2
                 join public.bookings b2 on b2.term_enrolment_id = e2.id
                 join public.activity_sessions s2 on s2.id = b2.session_id
                 where (e2.id = v_e.id or (v_e.combo_id is not null and e2.combo_id = v_e.combo_id))
                   and b2.status in ('pending', 'confirmed')))
      from public.provider_members m
      join public.terms t on t.id = v_e.term_id
      join public.activities a on a.id = t.activity_id
      left join public.children c on c.id = v_e.child_id
      left join public.parent_profiles pp on pp.id = v_e.user_id
      where m.provider_id = new.provider_id and m.status = 'active';
      return new;
    end if;

    if public.group_sibling_notified(new.booking_group_id, new.id, 'provider_booking_received') then
      return new;
    end if;

    select s.capacity into v_capacity
    from public.activity_sessions s
    where s.id = new.session_id;

    select count(*) into v_taken
    from public.bookings b
    where b.session_id = new.session_id and b.status in ('pending', 'confirmed');

    v_spaces_left := case when v_capacity is null then null else greatest(v_capacity - v_taken, 0) end;

    insert into public.notifications (user_id, type, title, body, data)
    select m.user_id, 'provider_booking_received', 'You’ve received a booking 🎉',
           'You have received a booking for ' || a.title || '.',
           public.session_email_details(new.session_id) || jsonb_build_object(
             'url', '/vendor',
             'booking_id', new.id,
             'spaces_left', v_spaces_left)
    from public.provider_members m
    join public.activity_sessions s on s.id = new.session_id
    join public.activities a on a.id = s.activity_id
    where m.provider_id = new.provider_id and m.status = 'active';

    if v_capacity is not null and v_spaces_left <= 0 then
      insert into public.notifications (user_id, type, title, body, data)
      select m.user_id, 'provider_activity_full', 'Your activity is fully booked 🎉',
             a.title || ' is fully booked.',
             public.session_email_details(new.session_id) || jsonb_build_object(
               'url', '/vendor/#/activities?session=' || new.session_id,   -- 00298
               'session_id', new.session_id,
               'activity_id', a.id)
      from public.provider_members m
      join public.activity_sessions s on s.id = new.session_id
      join public.activities a on a.id = s.activity_id
      where m.provider_id = new.provider_id and m.status = 'active';
    end if;
  end if;
  return new;
end;
$function$;

notify pgrst, 'reload schema';

commit;
