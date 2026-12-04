-- 00290_one_make_up_token_per_term_refund.sql
--
-- A term refunded as make-up credit is ONE token for the term, not one per session (Aman, 4 Dec 2026:
-- "if withdrawal or refund is for whole term it should show as one; if cancellation is at session level,
-- each refund separately"). 00289 did this only for a vendor's withdrawal; a parent withdrawing from a term
-- with no withdrawal policy (the activity's own cancellation rules), or several sessions of a family's
-- place cancelled together any other way, still made one token per session, and one pair of
-- "cancelled" / "make-up token" notices per session.
--
-- Aman, 4 Dec: no notification per session for a term place someone PAID for (whatever the number of
-- sessions left), only one for the term; single and trial sessions keep theirs.
--
-- A whole-term cancellation is a PAID term place's sessions (a "Multiple per week" pair counts as one
-- place; a free term counts as paid) cancelled in one transaction, when either
--   * two or more of them are cancelled, or
--   * the family withdrew themselves (the caller is the parent: a parent can't cancel one term session
--     online, only withdraw), or the provider's term withdrawal runs (bb.term_bulk_cancel, 00281), even
--     with one session left.
-- A provider cancelling ONE session (Bookings, or a whole class for everyone) stays a single-session
-- cancellation with its own notice and token. Trial, single and package bookings of a term session are
-- not term places and are unchanged. Unpaid seats released from an abandoned checkout are unchanged.
--
-- For a whole-term cancellation:
--  1. Its make-up credit goes into ONE token (the first one made), marked with the term place
--     (make_up_tokens.term_enrolment_id). Credit that had paid for the sessions and goes back to its own
--     tokens (00276) is unchanged.
--  2. The per-session notices are not written ('booking_cancelled', 'class_cancelled',
--     'make_up_token_issued', 'make_up_token_returned': these were up to two emails per session). Instead,
--     when the transaction commits, the family gets ONE: 'term_withdrawn' ("You have withdrawn from …",
--     emailed, with the credit) when they withdrew themselves, or 'class_cancelled' ("Your place in the
--     term was cancelled", emailed) when the provider or the system cancelled it. A withdrawal that
--     already sends its own (withdraw_from_term under a policy, 00274; vendor_withdraw_from_term, 00281)
--     gets no second one.
--  3. The vendor's Make-up tokens list says which tokens are for a whole term (origin_kind 'term_whole').
--     Vendors get no per-session notices for these today (enrolments are one per term since 00288).
--
-- This replaces 00289's make_up_tokens_term_merge (which only ran during a vendor withdrawal). Older app
-- code is unaffected: the new column is nullable and provider_make_up_tokens keeps its columns.
--
-- Needs 00276, 00281, 00288, 00289. Idempotent.

begin;

alter table public.make_up_tokens
  add column if not exists term_enrolment_id uuid references public.term_enrolments (id) on delete set null;
comment on column public.make_up_tokens.term_enrolment_id is
  'Set when the token holds the make-up credit for several sessions of one term place cancelled together (00290): a whole-term token.';

-- The PAID sessions of the same child's place (an enrolment, or every enrolment of its 00264 combination)
-- that this transaction cancelled. bookings.updated_at is set to now() on every update (00008), and now()
-- is the transaction's start time, so "updated_at = now()" means "changed by this transaction".
drop function if exists public.term_place_cancelled_now(uuid);
create or replace function public.term_place_cancelled_now(p_booking_id uuid)
returns table (booking_id uuid, enrolment_id uuid, cancelled_by uuid)
language sql
stable
security definer
set search_path to 'public'
as $$
  select b2.id, b2.term_enrolment_id, b2.cancelled_by
  from public.bookings b
  join public.term_enrolments e on e.id = b.term_enrolment_id
  join public.term_enrolments e2 on e2.id = e.id or (e.combo_id is not null and e2.combo_id = e.combo_id)
  join public.bookings b2 on b2.term_enrolment_id = e2.id
  where b.id = p_booking_id
    and b2.status = 'cancelled'
    and b2.updated_at = now()
    and (b2.payment_status = 'paid' or b2.paid_by_credit or e2.price_cents = 0);
$$;
revoke all on function public.term_place_cancelled_now(uuid) from public, anon, authenticated;

-- True when this booking's cancellation is part of a whole-term cancellation (see the header).
create or replace function public.term_place_whole_now(p_booking_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_n    int;
  v_user uuid;
begin
  select count(*)::int into v_n from public.term_place_cancelled_now(p_booking_id);
  if v_n >= 2 then
    return true;
  end if;
  if v_n = 0 then
    return false;
  end if;
  select b.user_id into v_user from public.bookings b where b.id = p_booking_id;
  return (auth.uid() is not null and auth.uid() = v_user)
      or coalesce(current_setting('bb.term_bulk_cancel', true), '') = 'on';
end;
$$;
revoke all on function public.term_place_whole_now(uuid) from public, anon, authenticated;

-- =============================================================
-- 1. One token per whole-term cancellation
-- =============================================================
create or replace function public.make_up_tokens_term_merge()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_enrol uuid;
  v_term  uuid;
  v_lot   uuid;
  v_write text;
begin
  if new.origin_booking_id is null or not coalesce(new.auto_issued, false) then
    return new;
  end if;
  select e.id, e.term_id into v_enrol, v_term
  from public.bookings b
  join public.term_enrolments e on e.id = b.term_enrolment_id
  where b.id = new.origin_booking_id;
  if v_term is null then
    return new;
  end if;

  -- The token this same transaction already made for another session of this child's place in the term.
  select t.id into v_lot
  from public.make_up_tokens t
  join public.bookings b on b.id = t.origin_booking_id
  join public.term_enrolments e on e.id = b.term_enrolment_id
  where t.created_at = now()
    and t.user_id is not distinct from new.user_id
    and t.provider_id = new.provider_id
    and t.child_id is not distinct from new.child_id
    and t.auto_issued
    and t.status = 'issued'
    and e.term_id = v_term
  order by t.id
  limit 1
  for update of t;
  if v_lot is null then
    -- The first (or only) session of the cancellation: a token of its own, marked as the term's when
    -- the whole place is being cancelled.
    if public.term_place_whole_now(new.origin_booking_id) then
      new.term_enrolment_id := v_enrol;
    end if;
    return new;
  end if;

  v_write := current_setting('bb.credit_write', true);
  perform set_config('bb.credit_write', 'on', true);
  update public.make_up_tokens
     set amount_cents = amount_cents + coalesce(new.amount_cents, 0),
         balance_cents = balance_cents + coalesce(new.balance_cents, 0),
         term_enrolment_id = coalesce(term_enrolment_id, v_enrol)
   where id = v_lot;
  perform set_config('bb.credit_write', coalesce(v_write, ''), true);
  return null;  -- folded into the first token
end;
$$;
revoke all on function public.make_up_tokens_term_merge() from public, anon, authenticated;

drop trigger if exists make_up_tokens_zz_term_merge on public.make_up_tokens;
create trigger make_up_tokens_zz_term_merge before insert on public.make_up_tokens
  for each row execute function public.make_up_tokens_term_merge();

-- =============================================================
-- 2. One notice per whole-term cancellation
-- =============================================================
-- Per-session notices for a whole-term cancellation are dropped. A summary (it carries term_name in its
-- data) is never dropped.
create or replace function public.term_place_notice_mute()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.data ? 'term_name' or nullif(new.data ->> 'booking_id', '') is null then
    return new;
  end if;
  if public.term_place_whole_now((new.data ->> 'booking_id')::uuid) then
    return null;
  end if;
  return new;
end;
$$;
revoke all on function public.term_place_notice_mute() from public, anon, authenticated;

drop trigger if exists term_place_notice_mute on public.notifications;
create trigger term_place_notice_mute before insert on public.notifications
  for each row
  when (new.type in ('booking_cancelled', 'class_cancelled', 'make_up_token_issued', 'make_up_token_returned'))
  execute function public.term_place_notice_mute();

-- The summary, sent once per place when the transaction commits (a deferred trigger runs after every
-- session's compensation has been worked out, so the total is known).
create or replace function public.term_place_cancel_summary()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_seats    uuid[];
  v_enrols   uuid[];
  v_vendor   boolean;
  v_credit   int;
  v_e        public.term_enrolments;
  v_term     text;
  v_activity text;
  v_provider text;
  v_child    text;
  v_n        int;
  v_self     boolean;
begin
  select array_agg(x.booking_id order by x.booking_id), array_agg(distinct x.enrolment_id), bool_or(x.cancelled_by is not null)
    into v_seats, v_enrols, v_vendor
  from public.term_place_cancelled_now(new.id) x;
  v_n := coalesce(array_length(v_seats, 1), 0);
  -- One per place: only from its first seat, and only for a whole-term cancellation.
  if v_n = 0 or v_seats[1] <> new.id or new.user_id is null or not public.term_place_whole_now(new.id) then
    return null;
  end if;
  v_self := auth.uid() is not null and auth.uid() = new.user_id and not coalesce(v_vendor, false);
  select * into v_e from public.term_enrolments where id = new.term_enrolment_id;
  -- A withdrawal that sends its own notice: the family's own under the term's policy (term_withdrawals,
  -- 00274), or the provider's (vendor_withdraw_from_term's summary, 00281).
  if exists (select 1 from public.term_withdrawals w where w.enrolment_id = any (v_enrols) and w.created_at = now())
     or exists (select 1 from public.notifications n
                where n.user_id = new.user_id and n.created_at = now() and n.data ? 'term_name'
                  and n.type in ('class_cancelled', 'term_withdrawn')) then
    return null;
  end if;

  select coalesce(sum(t.amount_cents), 0)::int into v_credit
  from public.make_up_tokens t where t.origin_booking_id = any (v_seats);
  v_credit := v_credit + coalesce((
    select sum(s.amount_cents)::int from public.make_up_token_spends s
    where s.booking_id = any (v_seats) and s.status = 'returned' and s.returned_at = now()), 0);

  select t.name, a.title, p.business_name into v_term, v_activity, v_provider
  from public.terms t
  join public.activities a on a.id = t.activity_id
  left join public.providers p on p.id = a.provider_id
  where t.id = v_e.term_id;
  select c.name into v_child from public.children c where c.id = v_e.child_id;

  if v_self then
    -- The family withdrew themselves: the "You have withdrawn from …" email (lib/emails/render.ts
    -- term_withdrawn), with what came back.
    insert into public.notifications (user_id, type, title, body, data)
    values (
      new.user_id, 'term_withdrawn', 'You have withdrawn from ' || coalesce(v_activity, 'the term'),
      coalesce(v_child || ' has', 'You have') || ' withdrawn from ' || coalesce(v_term, 'the term') || ': '
        || v_n || case when v_n = 1 then ' session' else ' sessions' end || ' cancelled.'
        || case when v_credit > 0
                then ' $' || to_char(v_credit / 100.0, 'FM999990.00') || ' credit is in your make-up balance with '
                     || coalesce(v_provider, 'the provider') || ', for any of their activities.'
                else ' Nothing was due back under the provider''s cancellation policy.' end,
      jsonb_build_object(
        'status', case when v_credit > 0 then 'credit_issued' else 'no_refund' end,
        'term_name', v_term,
        'activity_title', v_activity,
        'child_name', v_child,
        'sessions', v_n,
        'credit_cents', v_credit,
        'url', '/profile?tab=past',
        'booking_id', new.id)
    );
  else
    -- The provider (or the system) cancelled the place: one "Your place in the term was cancelled" email,
    -- as vendor_withdraw_from_term sends (00281).
    insert into public.notifications (user_id, type, title, body, data)
    values (
      new.user_id, 'class_cancelled', 'Your place in the term was cancelled',
      coalesce(v_provider, 'The provider') || ' has cancelled '
        || coalesce(v_child || '''s place', 'your place') || ' in ' || coalesce(v_term, 'the term')
        || ' (' || coalesce(v_activity, 'your class') || '): ' || v_n || case when v_n = 1 then ' session.' else ' sessions.' end
        || case when v_credit > 0
                then ' $' || to_char(v_credit / 100.0, 'FM999990.00') || ' of make-up token was added.'
                else ' No refund or make-up token was issued.' end,
      jsonb_build_object(
        'activity_name', v_activity,
        'provider_name', v_provider,
        'child_name', v_child,
        'term_name', v_term,
        'sessions', v_n,
        'credit_cents', v_credit,
        'refund_mode', case when v_credit > 0 then 'refund' else 'none' end,
        'url', '/profile?tab=past',
        'booking_id', new.id)
    );
  end if;
  return null;
end;
$$;
revoke all on function public.term_place_cancel_summary() from public, anon, authenticated;

drop trigger if exists term_place_cancel_summary on public.bookings;
create constraint trigger term_place_cancel_summary
  after update of status on public.bookings
  deferrable initially deferred
  for each row
  when (new.status = 'cancelled' and old.status is distinct from 'cancelled' and new.term_enrolment_id is not null)
  execute function public.term_place_cancel_summary();

-- =============================================================
-- 3. The vendor's list says which tokens are for a whole term
-- =============================================================
-- 00288's function; origin_kind 'term_whole' added, and such a token has no single session date.
drop function if exists public.provider_make_up_tokens(uuid, boolean);
create function public.provider_make_up_tokens(p_provider uuid, p_include_auto boolean default false)
returns table (
  token_id uuid,
  child_name text,
  parent_name text,
  origin_activity_title text,
  origin_session_at timestamptz,
  status text,
  created_at timestamptz,
  expires_at timestamptz,
  auto_issued boolean,
  amount_cents int,
  balance_cents int,
  parent_id uuid,
  origin_kind text,
  origin_term_name text,
  expiry_locked boolean
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if p_provider not in (select public.user_provider_ids()) then
    raise exception 'not authorized';
  end if;

  return query
  select t.id, coalesce(c.name, 'Guest')::text, coalesce(par.full_name, 'Parent')::text,
         coalesce(a.title, wa.title),
         case when t.term_enrolment_id is not null then null else s.starts_at end,
         t.status, t.created_at, t.expires_at, t.auto_issued,
         t.amount_cents, t.balance_cents, t.user_id,
         (case when w.id is not null then 'term_withdrawal'
               when t.term_enrolment_id is not null then 'term_whole'
               when s.term_slot_id is not null then 'term_session'
               when t.auto_issued and public.make_up_token_from_payment(t.id) then 'payment'
               else null end)::text,
         coalesce(wt.name, st.name)::text,
         (t.auto_issued and w.id is null and public.make_up_token_from_payment(t.id))
  from public.make_up_tokens t
  left join public.children c on c.id = t.child_id
  left join public.parent_profiles par on par.id = t.user_id
  left join public.bookings b on b.id = t.origin_booking_id
  left join public.activity_sessions s on s.id = b.session_id
  left join public.activities a on a.id = s.activity_id
  left join public.term_slots ss on ss.id = s.term_slot_id
  left join public.terms st on st.id = ss.term_id
  left join lateral (
    select w0.id, w0.term_id from public.term_withdrawals w0 where w0.make_up_token_id = t.id limit 1
  ) w on true
  left join public.terms wt on wt.id = w.term_id
  left join public.activities wa on wa.id = wt.activity_id
  where t.provider_id = p_provider
    and (p_include_auto or not t.auto_issued)
  order by t.created_at desc;
end;
$$;
revoke all on function public.provider_make_up_tokens(uuid, boolean) from public, anon;
grant execute on function public.provider_make_up_tokens(uuid, boolean) to authenticated;

notify pgrst, 'reload schema';

commit;
