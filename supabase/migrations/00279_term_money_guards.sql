-- 00279_term_money_guards.sql
--
-- Money holes found in the term audit of 29 Nov 2026.
--
--   1  A term (or slot) with a $0 full-term price but a paid trial or single session stamped its sessions $0,
--      so those seats confirmed without payment: whether a booking waits for payment is decided from the
--      session's own price.
--   2  A term published free and later given a price kept its $0 sessions, with the same result.
--   3  A parent could reschedule an ordinary booking onto a term date, skipping the term's price and its
--      limit on single places.
--   5  A term that does not allow withdrawals (or sets what they are worth) could be left one session at a
--      time with the ordinary Cancel, which gave make-up credit on the activity's own rules.
--   (4 is in the app code: /api/terms/checkout now names the seats it charged.)
--
-- With 1 fixed, a free enrolment on a paid-single term is confirmed through checkout at $0 and so reads
-- "paid", which on cancel was worth the session's price in make-up credit. Section 3 stops that.
--
-- Ordinary (non-term) sessions and bookings behave exactly as before, apart from the one new refusal in
-- section 2. session_price() is redefined here: a later change to it must go in a migration above this one.
--
-- Needs 00274, 00275 and 00278. Idempotent.

begin;

-- =============================================================
-- 1. A term session is never free while something about it costs money (holes 1 and 2)
-- =============================================================
-- What to put on a session that would otherwise read as free: the per-session share of the term price,
-- else the single price, else the trial price; 0 only when everything the slot offers is free.
-- What a parent is actually charged is still worked out by /api/terms/checkout, never from this figure.
create or replace function public.term_slot_floor_price(p_slot_id uuid)
returns numeric
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_slot  public.term_slots;
  v_term  public.terms;
  v_o     record;
  v_cents int;
  v_n     int;
begin
  select * into v_slot from public.term_slots where id = p_slot_id;
  if not found then
    return 0;
  end if;
  select * into v_term from public.terms where id = v_slot.term_id;
  select * into v_o from public.term_slot_offer(p_slot_id);

  if v_o.offer_term then
    v_cents := coalesce(v_slot.price_cents, v_term.price_cents);
    -- A Flexible term is priced as a whole, whatever a slot says.
    if v_term.slot_mode = 'flexible' then
      v_cents := greatest(v_cents, v_term.price_cents);
    end if;
    if v_cents > 0 then
      select count(*) into v_n from public.activity_sessions s
      where s.term_slot_id = p_slot_id and s.status is distinct from 'cancelled';
      return greatest(0.01, round(v_cents / 100.0 / greatest(v_n, 1), 2));
    end if;
  end if;
  if v_o.offer_single and v_o.single_price_cents > 0 then
    return round(v_o.single_price_cents / 100.0, 2);
  end if;
  if v_o.offer_trial and v_o.trial_price_cents > 0 then
    return round(v_o.trial_price_cents / 100.0, 2);
  end if;
  return 0;
end;
$$;

create or replace function public.term_session_price_floor()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_floor numeric;
begin
  if coalesce(new.price, 0) <= 0 then
    v_floor := public.term_slot_floor_price(new.term_slot_id);
    if v_floor > 0 then
      new.price := v_floor;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists term_session_price_floor on public.activity_sessions;
create trigger term_session_price_floor before insert or update of price, term_slot_id on public.activity_sessions
  for each row
  when (new.term_slot_id is not null)
  execute function public.term_session_price_floor();

-- A price or offer changed on a published term: touch its free-looking sessions still to come, so the
-- trigger above prices them.
create or replace function public.term_reprice_sessions()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  update public.activity_sessions s
     set price = s.price
    from public.term_slots ts
   where s.term_slot_id = ts.id
     and ((tg_table_name = 'terms' and ts.term_id = new.id)
          or (tg_table_name = 'term_slots' and ts.id = new.id))
     and coalesce(s.price, 0) <= 0
     and s.starts_at > now()
     and s.status is distinct from 'cancelled';
  return new;
end;
$$;

drop trigger if exists term_reprice_on_term on public.terms;
create trigger term_reprice_on_term
  after update of price_cents, single_price_cents, trial_price_cents, allow_singles, allow_trial on public.terms
  for each row execute function public.term_reprice_sessions();

drop trigger if exists term_reprice_on_slot on public.term_slots;
create trigger term_reprice_on_slot
  after update of price_cents, offer_term, offer_single, offer_trial, single_price_cents, trial_price_cents on public.term_slots
  for each row execute function public.term_reprice_sessions();

-- A term session's price is its own: the activity's weekday prices are for ordinary sessions. A $0 weekday
-- price would otherwise read a term session as free (a freed seat confirmed to the waitlist unpaid).
create or replace function public.session_price(p_session uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select case
           when s.term_slot_id is not null then coalesce(s.price, a.price)
           else public.effective_session_price(s.price, null::numeric, a.price, a.day_prices, s.starts_at)
         end
  from public.activity_sessions s
  join public.activities a on a.id = s.activity_id
  where s.id = p_session;
$$;

-- Sessions already published.
update public.activity_sessions s
   set price = s.price
 where s.term_slot_id is not null
   and coalesce(s.price, 0) <= 0
   and s.starts_at > now()
   and s.status is distinct from 'cancelled';

-- =============================================================
-- 2. An ordinary booking can't be moved onto a term date (hole 3)
-- =============================================================
-- term_booking_move_guard (00263) holds a TERM booking where it is; this is the other direction.
create or replace function public.term_session_move_in_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_provider uuid;
begin
  -- The vendor, trusted server code and the database's own jobs may still move it.
  if coalesce(auth.role(), '') = 'service_role' or auth.uid() is null then
    return new;
  end if;
  select a.provider_id into v_provider
  from public.activity_sessions s
  join public.activities a on a.id = s.activity_id
  where s.id = new.session_id and s.term_slot_id is not null;
  if v_provider is null or v_provider in (select public.user_manage_provider_ids()) then
    return new;
  end if;
  raise exception 'That date is part of a term, so a booking can''t be moved onto it. Pick another date.';
end;
$$;

drop trigger if exists term_session_move_in_guard on public.bookings;
create trigger term_session_move_in_guard before update of session_id on public.bookings
  for each row
  when (old.term_booking_kind is null and new.session_id is distinct from old.session_id)
  execute function public.term_session_move_in_guard();

-- =============================================================
-- 3. A term seat that cost nothing earns nothing back
-- =============================================================
-- /api/terms/checkout stamps every seat with what it cost. 0 there means nothing was paid, unless the
-- family paid with term credit (00274), which is money and still comes back.
create or replace function public.term_free_seat_no_compensation()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if not exists (select 1 from public.term_credit_holds h
                 where h.group_id = new.booking_group_id and h.status = 'spent') then
    new.cancel_refund_mode := 'none';
  end if;
  return new;
end;
$$;

drop trigger if exists term_free_seat_no_compensation on public.bookings;
create trigger term_free_seat_no_compensation before update of status on public.bookings
  for each row
  when (new.status = 'cancelled' and old.status is distinct from 'cancelled'
        and old.term_booking_kind is not null and new.amount = 0)
  execute function public.term_free_seat_no_compensation();

-- =============================================================
-- 4. A term with its own withdrawal rules is only left through them (hole 5)
-- =============================================================
-- A parent has no direct write access to bookings, so what a cancel carries tells us which function made
-- it: withdraw_from_term (00274/00277), following the term's policy, cancels with no compensation and the
-- reason below. IF THAT WORDING CHANGES, CHANGE IT HERE TOO, or withdrawals will be refused (the test for
-- this migration fails if they drift apart).
create or replace function public.term_withdraw_policy_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  -- Only the family themselves are held back.
  if coalesce(auth.role(), '') = 'service_role' or auth.uid() is null or auth.uid() is distinct from old.user_id then
    return new;
  end if;
  if exists (select 1 from public.activity_sessions s
             join public.activities a on a.id = s.activity_id
             where s.id = old.session_id
               and a.provider_id in (select public.user_manage_provider_ids())) then
    return new;
  end if;
  if new.cancel_refund_mode = 'none' and new.cancel_reason = 'Withdrew before the term started' then
    return new;
  end if;
  if exists (select 1 from public.term_enrolments e
             join public.terms t on t.id = e.term_id
             where e.id = old.term_enrolment_id and t.withdraw_allowed is not null) then
    raise exception 'This term has its own withdrawal rules, so its sessions can''t be cancelled one at a time. Withdraw from the term, or contact the provider.';
  end if;
  return new;
end;
$$;

drop trigger if exists term_withdraw_policy_guard on public.bookings;
create trigger term_withdraw_policy_guard before update of status on public.bookings
  for each row
  when (old.term_booking_kind = 'term' and old.status = 'confirmed' and new.status = 'cancelled')
  execute function public.term_withdraw_policy_guard();

-- =============================================================
-- Grants
-- =============================================================
revoke all on function public.term_slot_floor_price(uuid) from public, anon, authenticated;
revoke all on function public.term_session_price_floor() from public, anon, authenticated;
revoke all on function public.term_reprice_sessions() from public, anon, authenticated;
revoke all on function public.term_session_move_in_guard() from public, anon, authenticated;
revoke all on function public.term_free_seat_no_compensation() from public, anon, authenticated;
revoke all on function public.term_withdraw_policy_guard() from public, anon, authenticated;

notify pgrst, 'reload schema';

commit;
