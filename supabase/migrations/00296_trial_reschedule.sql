-- 00296_trial_reschedule.sql
--
-- Aman, 26 Dec: a parent can cancel and reschedule a TRIAL under the vendor's own booking rules, the same
-- as any other session. This covers both kinds of trial:
--   * a term trial: a trial seat on a term's date (bookings.term_booking_kind = 'trial', 00256);
--   * a trial session: a session outside a term the vendor marked as a trial (activity_sessions.is_trial,
--     00292), including on an activity that has no term at all.
--
-- Cancelling already followed the rules for both (cancel_booking, 00188), so nothing changes there.
-- Rescheduling was refused for both, by term_booking_move_guard (00263/00293/00294) and by
-- trial_session_move_guard (00292). Now a trial may move to another date the child could have booked as
-- the same trial, so a move is never a way to a different class type or price:
--   * a term trial: another date of the same published term, in a group that offers a trial at the same
--     trial price, with one of the group's single/trial places free when it has a limit on them;
--   * a trial session: another trial session of the same activity at the same price.
-- The trial stays the child's one trial: the booking moves, so trials_used() doesn't change.
--
-- reschedule_booking() (00160) still applies the vendor's rescheduling switch and cut-off (the session's own
-- setting, else the activity's), capacity and pauses. The vendor and trusted server code can still move
-- anything. Whole-term seats still don't move online, and an ordinary booking still can't move onto a trial.
--
-- Safe for older app code: it only allows moves that were refused, and adds functions nothing old calls.
-- term_booking_move_guard is the 00294 definition with only the lines marked 00296 added. Idempotent.

begin;

-- 1. Why a trial on one session can't move to another, in words for the parent; null = it can.
--    The one place the rule lives: both guards and the reschedule picker use it. Internal.
create or replace function public.trial_move_problem(p_from uuid, p_to uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $$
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
$$;
revoke all on function public.trial_move_problem(uuid, uuid) from public, anon, authenticated;

-- 2. Term seats: + trial.
create or replace function public.term_booking_move_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_old_term      uuid;
  v_old_price     int;
  v_new_term      uuid;
  v_new_single    boolean;
  v_new_package   boolean;
  v_new_price     int;
  v_new_status    text;
  v_term_state    text;
  v_problem       text;                                                          -- 00296
begin
  if coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;
  -- The vendor running the class (from the session, not a column the row carries).
  if exists (select 1 from public.activity_sessions s
             join public.activities a on a.id = s.activity_id
             where s.id = old.session_id
               and a.provider_id in (select public.user_manage_provider_ids())) then
    return new;
  end if;

  -- 00296: a trial may move to another trial date of the same term at the same price.
  if old.term_booking_kind = 'trial' then
    v_problem := public.trial_move_problem(old.session_id, new.session_id);
    if v_problem is not null then
      raise exception '%', v_problem;
    end if;
    -- The group's limit on single and trial places, as a new trial booking is held to (00259).
    if public.term_single_places_full(new.session_id) then
      raise exception 'The trial places on that date are taken. Pick another date.';
    end if;
    return new;
  end if;

  -- 00293/00294: one session of a term, however it was paid, may move to another date of the same term.
  if old.term_booking_kind in ('single', 'package', 'makeup') then
    select ts.term_id, o.single_price_cents into v_old_term, v_old_price
    from public.activity_sessions s
    join public.term_slots ts on ts.id = s.term_slot_id
    cross join lateral public.term_slot_offer(ts.id) o
    where s.id = old.session_id;

    select ts.term_id, o.offer_single, o.offer_package, o.single_price_cents, s.status, t.status
      into v_new_term, v_new_single, v_new_package, v_new_price, v_new_status, v_term_state
    from public.activity_sessions s
    join public.term_slots ts on ts.id = s.term_slot_id
    join public.terms t on t.id = ts.term_id
    cross join lateral public.term_slot_offer(ts.id) o
    where s.id = new.session_id;

    if v_old_term is null or v_new_term is null or v_new_term <> v_old_term then
      raise exception 'A single session can only be moved to another date in the same term.';
    end if;
    if v_term_state <> 'published' or v_new_status = 'cancelled' then
      raise exception 'That date is not open for booking. Pick another date.';
    end if;

    if old.term_booking_kind = 'single' then
      if not coalesce(v_new_single, false) then
        raise exception 'That date doesn''t sell single sessions. Pick another date.';
      end if;
      if v_new_price is distinct from v_old_price then
        raise exception 'That date is priced differently, so it can''t be swapped online. Ask the provider if you need it.';
      end if;
    elsif old.term_booking_kind = 'package' then
      if not coalesce(v_new_package, false) then
        raise exception 'That date doesn''t take package credits. Pick another date.';
      end if;
    else -- makeup
      if public.session_price(new.session_id) is distinct from public.session_price(old.session_id) then
        raise exception 'That date is priced differently, so it can''t be swapped online. Ask the provider if you need it.';
      end if;
    end if;
    return new;
  end if;

  raise exception 'Term sessions can''t be moved online. Ask the provider if you need a different date.';
end;
$$;
revoke all on function public.term_booking_move_guard() from public, anon, authenticated;

-- 3. Trial sessions outside a term: a move from one trial session to another is allowed. A term seat's
--    move is term_booking_move_guard's business and never touches a trial session (it stays in its term).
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
  v_problem    text;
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
    v_problem := public.trial_move_problem(old.session_id, new.session_id);
    if v_problem is not null then
      raise exception '%', v_problem;
    end if;
    return new;
  end if;
  raise exception 'That date is a trial session, so a booking can''t be moved onto it. Pick another date.';
end;
$$;
revoke all on function public.trial_session_move_guard() from public, anon, authenticated;

-- 4. For "My bookings": the dates the caller's own trial booking can move to. places_left counts the
--    session's capacity and, in a term, the group's limit on single/trial places; null = no limit.
--    Empty for a booking that isn't theirs, isn't a trial or is no longer live.
create or replace function public.trial_reschedule_dates(p_booking_id uuid)
returns table (
  id           uuid,
  starts_at    timestamptz,
  ends_at      timestamptz,
  teacher_name text,
  studio       text,
  places_left  int
)
language sql
stable
security definer
set search_path to 'public'
as $$
  with mine as (
    select b.session_id, s.activity_id
    from public.bookings b
    join public.activity_sessions s on s.id = b.session_id
    join public.activities a on a.id = s.activity_id
    where b.id = p_booking_id
      and b.user_id = auth.uid()
      and b.status in ('pending', 'confirmed')
      and (b.term_booking_kind = 'trial' or (s.is_trial and b.term_booking_kind is null))
      and not coalesce(a.bookings_paused, false)
  )
  select s.id, s.starts_at, s.ends_at, s.teacher_name, s.studio,
         -- least() skips nulls, so a missing limit doesn't hide the other one.
         greatest(0, least(s.capacity - t.taken, ts.single_cap - t.single_taken))::int
  from mine m
  join public.activity_sessions s on s.activity_id = m.activity_id and s.id <> m.session_id
  left join public.term_slots ts on ts.id = s.term_slot_id
  cross join lateral (
    select count(*) as taken,
           count(*) filter (where b.term_booking_kind in ('single', 'trial')) as single_taken
    from public.bookings b
    where b.session_id = s.id and b.status in ('pending', 'confirmed')
  ) t
  where s.starts_at > now()
    and s.status is distinct from 'cancelled'
    and not coalesce(s.bookings_paused, false)
    and public.trial_move_problem(m.session_id, s.id) is null
  order by s.starts_at;
$$;
revoke all on function public.trial_reschedule_dates(uuid) from public, anon;
grant execute on function public.trial_reschedule_dates(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
