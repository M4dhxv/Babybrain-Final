-- 00293_term_single_session_reschedule.sql
--
-- Issues sheet 11 Dec, row 104. A parent who bought a SINGLE session of a term (not the whole term)
-- could not move it: 00263 (decision 6, 29 Oct) held every term booking where it was. Aman, 15 Dec:
-- a single session behaves like a single session and can be rescheduled under the activity's own
-- rescheduling rules, but only to another date in the SAME term.
--
-- reschedule_booking() already applies the activity's (or the session's) rescheduling switch and
-- cut-off, capacity and pauses. This only widens term_booking_move_guard: a 'single' seat may move
-- to another session when
--   * that session belongs to the same term, which is published, and is not cancelled;
--   * its group sells single sessions (term_slot_offer, 00275);
--   * at the same single price, so nothing is owed or refunded by the move.
-- Everything else stays as 00263 left it: whole-term, trial, pack and make-up seats on a term date
-- don't move online; the vendor and trusted server paths still can.
--
-- 00279's term_session_move_in_guard only runs for bookings with no term_booking_kind, so it does not
-- stop this move; 00292's trial_session_move_guard is unaffected (term dates are never trials).
--
-- Opt-in for the apps: an older parent app still shows "Term sessions can't be moved online" and
-- never asks. Idempotent.

begin;

create or replace function public.term_booking_move_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_old_term   uuid;
  v_old_price  int;
  v_new_term   uuid;
  v_new_single boolean;
  v_new_price  int;
  v_new_status text;
  v_term_state text;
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

  -- 00293: a single session may move to another date of the same term, at the same single price.
  if old.term_booking_kind = 'single' then
    select ts.term_id, o.single_price_cents into v_old_term, v_old_price
    from public.activity_sessions s
    join public.term_slots ts on ts.id = s.term_slot_id
    cross join lateral public.term_slot_offer(ts.id) o
    where s.id = old.session_id;

    select ts.term_id, o.offer_single, o.single_price_cents, s.status, t.status
      into v_new_term, v_new_single, v_new_price, v_new_status, v_term_state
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
    if not coalesce(v_new_single, false) then
      raise exception 'That date doesn''t sell single sessions. Pick another date.';
    end if;
    if v_new_price is distinct from v_old_price then
      raise exception 'That date is priced differently, so it can''t be swapped online. Ask the provider if you need it.';
    end if;
    return new;
  end if;

  raise exception 'Term sessions can''t be moved online. Ask the provider if you need a different date.';
end;
$$;

-- The trigger itself (00263) is unchanged: it still fires only when a term booking changes session.

commit;
