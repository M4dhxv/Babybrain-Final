-- 00289_term_parent_notices.sql
--
-- Issues sheet 3 Dec (parent rows 82, 85, 86), the database half:
--
--  1. Row 82: ONE "enrolled" email for a whole term, not one per group. A "Multiple per week" term
--     (00264) enrols a child with one enrolment per group, tied by combo_id; notify_booking_confirmed
--     sent 'term_enrolled' once per enrolment, so a two-group term sent two emails. It now sends one per
--     combination, listing every date of every group. (00257's function; the non-term branch is unchanged.)
--
--  2. Row 86: a parent who withdraws under the term's policy (withdraw_from_term, 00274/00286) got a
--     "Booking cancelled ... non-refundable, so no credit or make-up token was issued" notice for EVERY
--     session, as well as the one 'term_withdrawn' notice that says what they actually got back. The
--     per-session notices are now dropped: a 'booking_cancelled' notice for a seat whose enrolment was
--     withdrawn in this same transaction is not written. (No email was sent for them, only in-app/push.)
--
--  3. Row 85: a vendor withdrawing a family with make-up credit (vendor_withdraw_from_term, 00281) gave
--     one make-up token per cancelled session (ten sessions, ten tokens). The tokens issued while that
--     withdrawal runs are now one token per child: each further session's amount is added to the first
--     one. The parent's one summary notice (00281) already states the total.
--
-- None of this changes any function a client calls, so older app code is unaffected. Needs 00257, 00264,
-- 00274, 00276 and 00281. Idempotent.

begin;

-- =============================================================
-- 1. One "enrolled" notice per term enrolment, a pair of groups counting once (row 82)
-- =============================================================
create or replace function public.notify_booking_confirmed()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_e public.term_enrolments;
begin
  if new.user_id is not null
     and new.status = 'confirmed'
     and coalesce(old.status, '') <> 'confirmed' then
    if new.term_enrolment_id is not null then
      select * into v_e from public.term_enrolments where id = new.term_enrolment_id;
      -- One per enrolment (several children can share a checkout group); 00289: and one for all the
      -- enrolments of a combination (one per group of a "Multiple per week" term).
      if found and not exists (
        select 1
        from public.term_enrolments e2
        join public.bookings sib on sib.term_enrolment_id = e2.id
        join public.notifications n on n.type = 'term_enrolled' and n.data ->> 'booking_id' = sib.id::text
        where (e2.id = v_e.id or (v_e.combo_id is not null and e2.combo_id = v_e.combo_id))
          and sib.id <> new.id
      ) then
        insert into public.notifications (user_id, type, title, body, data)
        select new.user_id, 'term_enrolled', 'Enrolled in ' || t.name || ' 🎉',
               coalesce(c.name, 'Your child') || ' is enrolled in ' || t.name || ' (' || a.title || ').',
               public.session_email_details(new.session_id) || jsonb_build_object(
                 'url', '/profile?tab=bookings',
                 'booking_id', new.id,
                 'term_name', t.name,
                 'child_name', c.name,
                 'enrolment_id', v_e.id,
                 'dates', (
                   select jsonb_agg(to_char(s2.starts_at at time zone 'Asia/Singapore', 'Dy DD Mon, HH12:MI AM') order by s2.starts_at)
                   from public.term_enrolments e3
                   join public.bookings b2 on b2.term_enrolment_id = e3.id
                   join public.activity_sessions s2 on s2.id = b2.session_id
                   where (e3.id = v_e.id or (v_e.combo_id is not null and e3.combo_id = v_e.combo_id))
                     and b2.status in ('pending', 'confirmed')),
                 -- For the email's one-tap "Add all to calendar" (/api/public/calendar?d=) and its date range.
                 'sessions', (
                   select jsonb_agg(jsonb_build_object('s', s2.starts_at, 'e', s2.ends_at) order by s2.starts_at)
                   from public.term_enrolments e3
                   join public.bookings b2 on b2.term_enrolment_id = e3.id
                   join public.activity_sessions s2 on s2.id = b2.session_id
                   where (e3.id = v_e.id or (v_e.combo_id is not null and e3.combo_id = v_e.combo_id))
                     and b2.status in ('pending', 'confirmed')))
        from public.terms t
        join public.activities a on a.id = t.activity_id
        left join public.children c on c.id = v_e.child_id
        where t.id = v_e.term_id;
      end if;
    elsif not public.group_sibling_notified(new.booking_group_id, new.id, 'booking_confirmed') then
      insert into public.notifications (user_id, type, title, body, data)
      select new.user_id, 'booking_confirmed', 'Booking confirmed 🎉',
             'Your booking for ' || a.title || ' is confirmed.',
             public.session_email_details(new.session_id) || jsonb_build_object(
               'url', '/profile?tab=bookings',
               'booking_id', new.id)
      from public.activity_sessions s
      join public.activities a on a.id = s.activity_id
      where s.id = new.session_id;
    end if;
  end if;
  return new;
end;
$function$;

-- =============================================================
-- 2. No per-session "cancelled" notice on a term withdrawal (row 86)
-- =============================================================
create or replace function public.term_withdrawal_cancel_mute()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if exists (
    select 1
    from public.bookings b
    join public.term_withdrawals w on w.enrolment_id = b.term_enrolment_id
    where b.id = nullif(new.data ->> 'booking_id', '')::uuid
      and w.created_at = now()   -- recorded by this same transaction, just before the seats were cancelled
  ) then
    return null;  -- not written: the 'term_withdrawn' notice says what happened
  end if;
  return new;
end;
$$;
revoke all on function public.term_withdrawal_cancel_mute() from public, anon, authenticated;

drop trigger if exists term_withdrawal_cancel_mute on public.notifications;
create trigger term_withdrawal_cancel_mute before insert on public.notifications
  for each row
  when (new.type = 'booking_cancelled')
  execute function public.term_withdrawal_cancel_mute();

-- =============================================================
-- 3. One make-up token per child for a vendor's term withdrawal (row 85)
-- =============================================================
-- While vendor_withdraw_from_term() cancels (bb.term_bulk_cancel = 'on', 00281), each paid seat's
-- compensation would make its own token. A token for a seat of a term enrolment is instead added to the
-- token this same withdrawal already made for that child and term, if there is one.
create or replace function public.make_up_tokens_term_merge()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_term  uuid;
  v_lot   uuid;
  v_write text;
begin
  if coalesce(current_setting('bb.term_bulk_cancel', true), '') <> 'on'
     or new.origin_booking_id is null
     or not coalesce(new.auto_issued, false) then
    return new;
  end if;
  select e.term_id into v_term
  from public.bookings b
  join public.term_enrolments e on e.id = b.term_enrolment_id
  where b.id = new.origin_booking_id;
  if v_term is null then
    return new;
  end if;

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
    return new;
  end if;

  v_write := current_setting('bb.credit_write', true);
  perform set_config('bb.credit_write', 'on', true);
  update public.make_up_tokens
     set amount_cents = amount_cents + coalesce(new.amount_cents, 0),
         balance_cents = balance_cents + coalesce(new.balance_cents, 0)
   where id = v_lot;
  perform set_config('bb.credit_write', coalesce(v_write, ''), true);
  return null;  -- folded into the first token
end;
$$;
revoke all on function public.make_up_tokens_term_merge() from public, anon, authenticated;

-- Named to run after make_up_tokens_guard_trg (00276), which settles a new token's amount first.
drop trigger if exists make_up_tokens_zz_term_merge on public.make_up_tokens;
create trigger make_up_tokens_zz_term_merge before insert on public.make_up_tokens
  for each row execute function public.make_up_tokens_term_merge();

notify pgrst, 'reload schema';

commit;
