-- 00292_trial_sessions.sql
--
-- A vendor can mark any of their own sessions outside a term as a trial session (Wonder Tots, 11 Dec:
-- free "trial" dates before the term were ordinary $0 sessions with a note in the Studio field, and
-- nothing held a family to one).
--
-- Agreed with Aman, 11 Dec:
--  * One trial per child per vendor, SHARED with term trials: a trial session and a term trial use up
--    the same count, counted across all of the vendor's activities (as term trials already were).
--    The limit is the activity's published term's trial limit when it offers a trial, else 1.
--  * The session's own price is the trial price ($0 for free). Pack credits can't be used on one (here),
--    nor make-up credit (app/api/bookings/checkout).
--  * Anyone under the limit can book one; earlier paid bookings with the vendor don't matter.
--  * A trial is for one child: no guest seats. Parents can't move a booking onto or off a trial
--    session. The vendor (and admin, and trusted server code) can do all of these.
--
-- Safe for older app code: a new column with a default, and upcoming_activity_sessions only gains a
-- column at the end. Functions 6-11 are copied from production as it stood on 11 Dec 2026, with only
-- the lines marked 00292 changed. Idempotent.

begin;

-- 1. The flag. A trial is a BabyBrain session of its own: not a term date (the term has its own
--    trial booking) and not a Wix slot.
alter table public.activity_sessions add column if not exists is_trial boolean not null default false;
alter table public.activity_sessions drop constraint if exists activity_sessions_trial_own_session;
alter table public.activity_sessions add constraint activity_sessions_trial_own_session
  check (not is_trial or (term_slot_id is null and wix_slot_key is null and wix_event_id is null));
comment on column public.activity_sessions.is_trial is
  'Vendor marked this session as a trial (00292): one trial per child per vendor, shared with term trials.';

-- 2. Trials a child (or, with no child, the parent themselves) has used with a vendor: term trials
--    and bookings on trial sessions that hold a place. Internal.
create or replace function public.trials_used(p_provider uuid, p_user uuid, p_child uuid)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::int
  from public.bookings b
  join public.activity_sessions s on s.id = b.session_id
  join public.activities a on a.id = s.activity_id
  where a.provider_id = p_provider
    and (b.term_booking_kind = 'trial' or (s.is_trial and b.term_booking_kind is null))
    and b.status not in ('cancelled', 'waitlisted')
    and (
      (p_child is not null and b.child_id = p_child)
      or (p_child is null and b.child_id is null and b.user_id = p_user)
    );
$$;
revoke all on function public.trials_used(uuid, uuid, uuid) from public, anon, authenticated;

-- 3. How many trials a child may have when booking a trial session of this activity: its published
--    term's trial limit when the term offers a trial, else 1. Internal.
create or replace function public.trial_limit_for_activity(p_activity uuid)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select max(t.trial_limit) from public.terms t
      where t.activity_id = p_activity and t.status = 'published' and t.allow_trial),
    1);
$$;
revoke all on function public.trial_limit_for_activity(uuid) from public, anon, authenticated;

-- 4. For the booking page: has this child still got a trial for this activity's trial sessions?
create or replace function public.session_trial_remaining(p_activity_id uuid, p_child_id uuid default null)
returns table(used int, trial_limit int, remaining int)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_user     uuid := auth.uid();
  v_provider uuid;
  v_limit    int;
  v_used     int;
begin
  if v_user is null then
    raise exception 'Please log in again';
  end if;
  -- Never answer for someone else's child.
  if p_child_id is not null
     and not exists (select 1 from public.children c where c.id = p_child_id and c.parent_id = v_user) then
    raise exception 'That child is no longer on your profile';
  end if;
  select a.provider_id into v_provider from public.activities a where a.id = p_activity_id;
  if v_provider is null then
    return query select 0, 0, 0;
    return;
  end if;
  v_limit := public.trial_limit_for_activity(p_activity_id);
  v_used := public.trials_used(v_provider, v_user, p_child_id);
  return query select v_used, v_limit, greatest(0, v_limit - v_used)::int;
end;
$$;
revoke all on function public.session_trial_remaining(uuid, uuid) from public, anon;
grant execute on function public.session_trial_remaining(uuid, uuid) to authenticated, service_role;

-- 5. The gate on a new booking of a trial session, and on moving a booking onto or off one.
create or replace function public.trial_session_gate()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_s     record;
  v_limit int;
begin
  if coalesce(auth.role(), '') = 'service_role' then
    return new;                       -- trusted server paths
  end if;
  select s.is_trial, s.activity_id, a.provider_id into v_s
  from public.activity_sessions s
  join public.activities a on a.id = s.activity_id
  where s.id = new.session_id;
  if not coalesce(v_s.is_trial, false) then
    return new;
  end if;
  -- The vendor (or admin) adding their own booking.
  if v_s.provider_id in (select public.user_manage_provider_ids()) then
    return new;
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
    raise exception 'This child has already had their trial with this provider, so this trial session can''t be booked.';
  end if;
  return new;
end;
$$;

drop trigger if exists trial_session_gate on public.bookings;
create trigger trial_session_gate
  before insert on public.bookings
  for each row execute function public.trial_session_gate();

create or replace function public.trial_session_move_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from_trial boolean;
  v_to_trial   boolean;
  v_provider   uuid;
begin
  -- The vendor, trusted server code and the database's own jobs may still move it.
  if coalesce(auth.role(), '') = 'service_role' or auth.uid() is null then
    return new;
  end if;
  select s.is_trial, a.provider_id into v_to_trial, v_provider
  from public.activity_sessions s join public.activities a on a.id = s.activity_id
  where s.id = new.session_id;
  select s.is_trial into v_from_trial from public.activity_sessions s where s.id = old.session_id;
  if not (coalesce(v_from_trial, false) or coalesce(v_to_trial, false)) then
    return new;
  end if;
  if v_provider in (select public.user_manage_provider_ids()) then
    return new;
  end if;
  if coalesce(v_from_trial, false) then
    raise exception 'A trial session can''t be moved to another date. Cancel it and book again instead.';
  end if;
  raise exception 'That date is a trial session, so a booking can''t be moved onto it. Pick another date.';
end;
$$;

drop trigger if exists trial_session_move_guard on public.bookings;
create trigger trial_session_move_guard
  before update of session_id on public.bookings
  for each row when (new.session_id is distinct from old.session_id)
  execute function public.trial_session_move_guard();

-- 6. term_session_gate: the term's trial limit counts trial sessions outside the term too.
create or replace function public.term_session_gate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_slot_id uuid;
  v_slot    public.term_slots;
  v_term    public.terms;
  v_kind    text;
  v_enrol   uuid;
  v_used    int;
  v_o       record;
begin
  select s.term_slot_id into v_slot_id from public.activity_sessions s where s.id = new.session_id;
  if v_slot_id is null then
    return new;                       -- an ordinary session: not our business
  end if;
  if coalesce(auth.role(), '') = 'service_role' then
    return new;                       -- trusted server paths
  end if;

  select ts.* into v_slot from public.term_slots ts where ts.id = v_slot_id;
  select t.* into v_term from public.terms t where t.id = v_slot.term_id;
  -- 00275: what THIS group offers (its own setting, else the term's).
  select * into v_o from public.term_slot_offer(v_slot_id);
  -- A vendor adding their own manual booking.
  if v_term.provider_id in (select public.user_manage_provider_ids()) then
    return new;
  end if;
  if v_term.status <> 'published' then
    raise exception 'This session is not open for booking.';
  end if;

  -- The kind comes only from the transaction-local setting our RPCs make, never
  -- from the row: a parent can insert their own bookings under RLS and could
  -- otherwise stamp term_booking_kind themselves and walk through this gate.
  v_kind := nullif(current_setting('bb.term_booking_kind', true), '');

  if v_kind is null then
    if new.package_purchase_id is not null then
      if not v_o.offer_package then
        raise exception 'This group does not accept package credits.';
      end if;
      v_kind := 'package';
    else
      raise exception 'This session is part of a term. Enrol in the term, or book a trial or single session from the term page.';
    end if;
  end if;

  if v_kind = 'term' then
    if not v_o.offer_term then
      raise exception 'Enrolling for the whole term is not offered for this group.';
    end if;
    v_enrol := nullif(current_setting('bb.term_enrolment_id', true), '')::uuid;
  elsif v_kind in ('single', 'trial') then
    if v_kind = 'single' and not v_o.offer_single then
      raise exception 'Single sessions are not offered for this group.';
    end if;
    if v_kind = 'trial' and not v_o.offer_trial then
      raise exception 'There is no trial session for this group.';
    end if;
    -- 00259: the single places are used up, though the session may still have
    -- seats for term families. The parent waits for a single place, the same
    -- as for a full session.
    if new.status is distinct from 'waitlisted' and public.term_single_places_full(new.session_id) then
      new.status := 'waitlisted';
      select coalesce(max(b.waitlist_position), 0) + 1 into new.waitlist_position
      from public.bookings b where b.session_id = new.session_id and b.status = 'waitlisted';
    end if;
    -- One waitlist place per child per session: a second would only send the
    -- same "a spot is available" email twice.
    if new.status = 'waitlisted' and new.child_id is not null and exists (
      select 1 from public.bookings b
      where b.session_id = new.session_id
        and b.status = 'waitlisted'
        and b.child_id = new.child_id
    ) then
      raise exception 'This child is already on the waitlist for this session.';
    end if;
    -- Trials are counted for a trial booking, and for a single booking on a
    -- term that has a trial: for now a single session is only offered once
    -- the child has used their trial (the booking page hides it until then).
    if v_kind = 'trial' or (v_kind = 'single' and v_o.offer_trial) then
      -- 00292: a trial session outside the term counts too (one shared count per vendor).
      v_used := public.trials_used(v_term.provider_id, new.user_id, new.child_id);
      if v_kind = 'trial' and v_used >= v_term.trial_limit then
        raise exception 'The trial session limit for this child has been reached (%).', v_term.trial_limit;
      end if;
      if v_kind = 'single' and v_used < v_term.trial_limit then
        raise exception 'Book the trial session first. Single sessions open once this child has used their trial.';
      end if;
    end if;
  elsif v_kind not in ('package', 'makeup') then
    raise exception 'That booking type is not available for this session.';
  end if;
  -- 00244: re-enrolment priority. While a copied term's priority window is
  -- open, only families enrolled in the term it was copied from can take a
  -- place (enrolment, trial or single). Package and make-up bookings are a
  -- family's own credit, so they are not held back.
  if v_kind in ('term', 'single', 'trial')
     and v_term.priority_until is not null and v_term.priority_until > now()
     and v_term.previous_term_id is not null
     and not public.term_has_returning_family(v_term.previous_term_id, new.user_id) then
    raise exception 'Re-enrolment for current families is open until %. Enrolment opens to everyone after that.',
      to_char(v_term.priority_until at time zone 'Asia/Singapore', 'Dy DD Mon, HH12:MI AM');
  end if;

  new.term_booking_kind := v_kind;
  new.term_enrolment_id := v_enrol;
  return new;
end;
$function$;

-- 7. term_trial_remaining: the same shared count.
create or replace function public.term_trial_remaining(p_activity_id uuid, p_child_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(used integer, trial_limit integer, remaining integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_user     uuid := auth.uid();
  v_provider uuid;
  v_limit    int;
  v_used     int;
begin
  if v_user is null then
    raise exception 'Please log in again';
  end if;
  -- Never answer for someone else's child.
  if p_child_id is not null
     and not exists (select 1 from public.children c where c.id = p_child_id and c.parent_id = v_user) then
    raise exception 'That child is no longer on your profile';
  end if;

  select a.provider_id into v_provider from public.activities a where a.id = p_activity_id;
  select max(t.trial_limit) into v_limit
  from public.terms t
  where t.activity_id = p_activity_id and t.status = 'published' and t.allow_trial;
  if v_provider is null or v_limit is null then
    return query select 0, 0, 0;
    return;
  end if;

  -- 00292: trial sessions outside a term count too.
  v_used := public.trials_used(v_provider, v_user, p_child_id);

  return query select v_used::int, v_limit, greatest(0, v_limit - v_used)::int;
end;
$function$;

-- 8. claim_term_waitlist_seats: the same shared count.
create or replace function public.claim_term_waitlist_seats(p_seat_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_session  uuid;
  v_slot     public.term_slots;
  v_term     public.terms;
  v_taken    int;
  v_needed   int;
  r          record;
  v_used     int;
begin
  select b.session_id into v_session from public.bookings b where b.id = p_seat_ids[1];
  if v_session is null then
    raise exception 'Booking not found';
  end if;
  -- The lock claim_waitlist_seats takes, taken first so the counts below hold.
  perform 1 from public.activity_sessions s where s.id = v_session for update;
  select ts.* into v_slot
  from public.activity_sessions s join public.term_slots ts on ts.id = s.term_slot_id
  where s.id = v_session;
  if not found then
    raise exception 'This session is not part of a term.';
  end if;
  select t.* into v_term from public.terms t where t.id = v_slot.term_id;

  if v_slot.single_cap is not null then
    select count(*) into v_taken from public.bookings b
    where b.session_id = v_session
      and b.term_booking_kind in ('single', 'trial')
      and b.status in ('pending', 'confirmed');
    select count(*) into v_needed from public.bookings b
    where b.id = any(p_seat_ids) and b.status = 'waitlisted'
      and b.term_booking_kind in ('single', 'trial')
      and not b.waitlist_pay_invited;
    if v_needed > 0 and v_taken + v_needed > v_slot.single_cap then
      raise exception 'That spot has been taken — you''re still on the waitlist.';
    end if;
  end if;

  -- A child may have used their trial elsewhere while waiting.
  for r in
    select b.id, b.user_id, b.child_id from public.bookings b
    where b.id = any(p_seat_ids) and b.status = 'waitlisted' and b.term_booking_kind = 'trial'
  loop
    -- 00292: shared with trial sessions outside the term. The seat itself is still waitlisted,
    -- so it is not in the count.
    v_used := public.trials_used(v_term.provider_id, r.user_id, r.child_id);
    if v_used >= v_term.trial_limit then
      -- 00269: only suggest a single session when the term sells them.
      if v_term.allow_singles then
        raise exception 'This child has already used their trial with this provider. Leave this waitlist place and book the session as a single instead.';
      end if;
      raise exception 'This child has already used their trial with this provider, and this term has no single sessions. Leave this waitlist place; you can enrol in the whole term instead.';
    end if;
  end loop;

  perform public.claim_waitlist_seats(p_seat_ids);
end;
$function$;

-- 9. claim_waitlist_seats: taking a waitlist place on a trial session re-checks the limit.
create or replace function public.claim_waitlist_seats(p_seat_ids uuid[])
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
    where b.id = any(p_seat_ids) and b.status = 'waitlisted' and s.is_trial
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

-- 10. Using any trial closes the child's other trial waitlist places with the vendor.
create or replace function public.term_trial_used_close_waits()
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
           a.title, a.slug, b.session_id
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
    continue when v_used < r.trial_limit;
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
    where b.status = 'waitlisted' and s.is_trial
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

drop trigger if exists term_trial_used_close_waits on public.bookings;
create trigger term_trial_used_close_waits
  after insert or update of status on public.bookings
  for each row when (new.status = 'confirmed')
  execute function public.term_trial_used_close_waits();

-- 11. upcoming_activity_sessions: + is_trial, so the parent app can label and check them.
drop function if exists public.upcoming_activity_sessions(uuid, integer);
create or replace function public.upcoming_activity_sessions(p_activity_id uuid, p_limit integer DEFAULT 14)
 RETURNS TABLE(id uuid, activity_id uuid, starts_at timestamp with time zone, ends_at timestamp with time zone, capacity integer, location_id uuid, price numeric, status text, bookings_paused boolean, teacher_name text, studio text, wix_slot_key text, wix_remaining_capacity integer, created_at timestamp with time zone, allow_cancellation boolean, cancellation_cutoff_hours integer, cancellation_refund_mode text, allow_rescheduling boolean, reschedule_cutoff_hours integer, booking_cutoff_minutes integer, wix_event_id uuid, wix_day date, is_trial boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with eligible as (
    select
      s.*,
      a.price as activity_price,
      a.day_prices as activity_day_prices,
      a.location_id as activity_location_id,
      dense_rank() over (order by (s.starts_at at time zone 'Asia/Singapore')::date) as day_rank
    from public.activity_sessions s
    join public.activities a on a.id = s.activity_id
    where s.activity_id = p_activity_id
      and s.wix_slot_key is null
      and s.bookings_paused = false
      and s.status is distinct from 'cancelled'
      and s.starts_at >= now()
  )
  select
    s.id, s.activity_id, s.starts_at, s.ends_at,
    case when s.capacity is null then null
         else greatest(0, s.capacity - coalesce(b.taken, 0))
    end as capacity,
    s.location_id,
    public.effective_session_price(s.price, null::numeric, s.activity_price, s.activity_day_prices, s.starts_at) as price,
    s.status, s.bookings_paused,
    s.teacher_name, s.studio, s.wix_slot_key, s.wix_remaining_capacity,
    s.created_at, s.allow_cancellation, s.cancellation_cutoff_hours,
    s.cancellation_refund_mode, s.allow_rescheduling, s.reschedule_cutoff_hours,
    s.booking_cutoff_minutes, s.wix_event_id, s.wix_day, s.is_trial
  from eligible s
  left join lateral (
    select count(*) as taken
    from public.bookings b
    where b.session_id = s.id
      and b.status in ('pending', 'confirmed', 'completed')
  ) b on true
  where s.day_rank <= greatest(1, coalesce(p_limit, 14))
  order by s.starts_at;
$function$;
revoke all on function public.upcoming_activity_sessions(uuid, integer) from public;
grant execute on function public.upcoming_activity_sessions(uuid, integer) to anon, authenticated, service_role;

notify pgrst, 'reload schema';

commit;
