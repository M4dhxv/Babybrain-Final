-- 00294_term_session_reschedule_any_payment.sql
--
-- Follow-up to 00293 (issues sheet 11 Dec, row 104). 00293 let a parent move a single session of a
-- term to another date of the same term, but only when the seat was stored as term_booking_kind
-- 'single' (paid by card, or by card topped up with make-up balance). A session bought with a pack
-- credit is stored as 'package', and one paid wholly from make-up balance as 'makeup', so both were
-- still refused with "Term sessions can't be moved online". Aman, 17 Dec: a single session on a term
-- can be rescheduled whichever way it was paid for.
--
-- A seat that is one session of a term ('single', 'package' or 'makeup') may move when the new date
--   * belongs to the same term, which is published, and is not cancelled;
--   * accepts that kind of seat:
--       single  - its group sells single sessions, at the same single price (as 00293);
--       package - its group accepts pack credits (term_slot_offer.offer_package); one credit is one
--                 session whatever the date, so no price check;
--       makeup  - the same session price (session_price, 00279), since that is what came off the
--                 make-up balance, so nothing is owed or refunded by the move.
-- Whole-term and trial seats still don't move online; the vendor and trusted server paths still can.
-- reschedule_booking() still applies the activity's rescheduling switch, cut-off, capacity and pauses.
--
-- The parent app's reschedule button and date list are widened to match. An older parent app still
-- shows "Term sessions can't be moved online" for pack and make-up seats and never asks. Idempotent.

begin;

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

-- The trigger itself (00263) is unchanged: it still fires only when a term booking changes session.

commit;
