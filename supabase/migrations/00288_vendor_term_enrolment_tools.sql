-- 00288_vendor_term_enrolment_tools.sql
--
-- Issues sheet 4 Dec (rows 68-77), the database half:
--
--  1. Row 70: ONE "new enrolment" email to the vendor for a term, listing every date, instead of a
--     "You've received a booking" email for the first session. notify_provider_booking_received() sends
--     'provider_term_enrolled' once per enrolment (a Flexible term's pair of slots, 00264 combo_id, counts
--     once) and no "activity is full" nudge for term seats. A family the vendor added themselves (3 below)
--     sends the vendor nothing. Also puts back 00184's rule, lost when 00228 rewrote this function: a manual
--     booking (no parent account) never emails the vendor.
--
--  2. Rows 69, 72, 74: the vendor's Make-up tokens list.
--       * provider_make_up_tokens() also says where a token came from: 'term_withdrawal' (00286: a family
--         left a term under its credit policy), 'term_session' (a cancelled session of a term) or 'payment'
--         (a parent's own card payment that could not get a seat, lib/confirm-paid-booking-seats.ts), with
--         the term's name, and expiry_locked for 'payment'.
--       * A vendor can now set an expiry on any unspent token, automatic ones included (Aman, 4 Dec) EXCEPT
--         one made from the parent's own payment: the trigger make_up_tokens_expiry_guard refuses that.
--         The parent is emailed the new date by 00225's trigger, as before.
--
--  3. Row 76: a vendor adds a family to a whole term by hand (Aman, 4 Dec: the parent must have a
--     BabyBrain account; the vendor either marks it paid outside BabyBrain or sends a link to pay).
--       * vendor_find_parent(provider, email): exact email match only; the parent's name and children.
--       * vendor_enrol_in_term(slots, parent, child, paid):
--           paid  -> the parent's own enrolment functions run (capacity, price, sibling discount, every
--                    rule a parent meets), then the seats are confirmed as paid outside BabyBrain at the
--                    term's price. The parent gets the usual "enrolled" email.
--           link  -> a waitlist entry the vendor offers straight away (vendor_offer_term_place): the parent
--                    is emailed a link to enrol and pay, which may go over capacity. The vendor is not
--                    emailed "someone joined your waitlist" for it.
--
-- Compatibility (00247): provider_make_up_tokens keeps every column it had, in the same order, and only
-- adds three at the end, so an older vendor portal reads it as before. The new notification type needs the
-- app's email template (lib/emails/render.ts provider_term_enrolled) deployed FIRST; until then the
-- webhook would find no template for it.
--
-- Needs 00225, 00264, 00269, 00276, 00286. Idempotent.

begin;

-- =============================================================
-- 1. One vendor email per term enrolment (row 70)
-- =============================================================
create or replace function public.notify_provider_booking_received()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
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
               'url', '/vendor',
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

-- =============================================================
-- 2. Make-up tokens: where they came from, and who may change an expiry (rows 69, 72, 74)
-- =============================================================

-- A token made from the parent's own card payment (a paid seat that could not be given a place). The app
-- that issues it (lib/confirm-paid-booking-seats.ts) records the reason on the parent's notification.
create or replace function public.make_up_token_from_payment(p_token_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
    from public.make_up_tokens t
    join public.notifications n
      on n.user_id = t.user_id
     and n.type = 'make_up_token_issued'
     and n.data ->> 'token_id' = t.id::text
     and n.data ->> 'reason' in ('waitlist_race', 'paid_after_release')
    where t.id = p_token_id
  );
$$;
revoke all on function public.make_up_token_from_payment(uuid) from public, anon, authenticated;
grant execute on function public.make_up_token_from_payment(uuid) to service_role;

create or replace function public.make_up_tokens_expiry_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.expires_at is distinct from old.expires_at
     and coalesce(current_setting('bb.credit_write', true), '') <> 'on'
     and coalesce(auth.role(), '') <> 'service_role'
     and auth.uid() is not null
     and public.make_up_token_from_payment(old.id) then
    raise exception 'This make-up token is the family''s own payment, so it can''t be given an expiry.';
  end if;
  return new;
end;
$$;
revoke all on function public.make_up_tokens_expiry_guard() from public, anon, authenticated;

drop trigger if exists make_up_tokens_expiry_guard_trg on public.make_up_tokens;
create trigger make_up_tokens_expiry_guard_trg
  before update of expires_at on public.make_up_tokens
  for each row execute function public.make_up_tokens_expiry_guard();

-- 00276's list, with three columns added at the end.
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
         coalesce(a.title, wa.title), s.starts_at, t.status, t.created_at, t.expires_at, t.auto_issued,
         t.amount_cents, t.balance_cents, t.user_id,
         (case when w.id is not null then 'term_withdrawal'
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

-- =============================================================
-- 3. A vendor adds a family to a whole term (row 76)
-- =============================================================

-- The parent with exactly this email, and their children, for a vendor who manages p_provider.
create or replace function public.vendor_find_parent(p_provider uuid, p_email text)
returns table (parent_id uuid, parent_name text, children jsonb)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if p_provider is null or p_provider not in (select public.user_manage_provider_ids()) then
    raise exception 'not authorized';
  end if;
  if coalesce(btrim(p_email), '') = '' then
    return;
  end if;
  return query
  select pp.id, nullif(btrim(pp.full_name), ''),
         coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'dob', c.date_of_birth) order by c.date_of_birth)
                   from public.children c where c.parent_id = pp.id), '[]'::jsonb)
  from public.parent_profiles pp
  where lower(pp.email) = lower(btrim(p_email))
  limit 1;
end;
$$;
revoke all on function public.vendor_find_parent(uuid, text) from public, anon;
grant execute on function public.vendor_find_parent(uuid, text) to authenticated;

-- 00264's function: no "someone joined your waitlist" email for an entry the vendor made themselves.
create or replace function public.notify_provider_term_waitlist_joined()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_waiting int;
  v_child   text;
begin
  -- 00288: the vendor is offering this family a place themselves.
  if coalesce(current_setting('bb.vendor_enrolling', true), '') = 'on' then
    return new;
  end if;
  -- A brother or sister joining with them: one message per family per group.
  if exists (select 1 from public.term_waitlist w
             where w.slot_id = new.slot_id and w.user_id = new.user_id and w.id <> new.id
               and w.status in ('waiting', 'holding')) then
    return new;
  end if;
  -- 00264: one message per combination, not one per full slot.
  if new.combo_id is not null and exists (
    select 1 from public.term_waitlist w where w.combo_id = new.combo_id and w.id <> new.id
  ) then
    return new;
  end if;
  select count(*)::int into v_waiting from public.term_waitlist w where w.slot_id = new.slot_id and w.status = 'waiting';
  select coalesce((select c.name from public.children c where c.id = new.child_id), 'A family') into v_child;

  insert into public.notifications (user_id, type, title, body, data)
  select m.user_id, 'provider_term_waitlist_joined', 'Someone joined your term waitlist ' || E'⏳',
         v_child || ' is waiting for a place in ' || t.name || ' (' || a.title || '). '
           || v_waiting || case when v_waiting = 1 then ' child is' else ' children are' end
           || ' waiting for this group. If you can take more, raise its places.',
         jsonb_build_object(
           'url', '/vendor/#/term-enrolments?term=' || new.term_id,
           'term_id', new.term_id,
           'slot_id', new.slot_id,
           'term_name', t.name,
           'activity_name', a.title,
           'child_name', v_child,
           'waiting_count', v_waiting)
  from public.provider_members m
  join public.terms t on t.id = new.term_id
  join public.activities a on a.id = t.activity_id
  where m.provider_id = new.provider_id and m.status = 'active';
  return new;
end;
$$;

-- p_slot_ids: one slot (Single per week) or one slot from each group (Multiple per week).
-- Returns 'enrolled' (paid outside BabyBrain) or 'offered' (the parent was sent a link to pay).
create or replace function public.vendor_enrol_in_term(
  p_slot_ids uuid[],
  p_parent_id uuid,
  p_child_id uuid,
  p_paid boolean
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_vendor   uuid := auth.uid();
  v_slots    uuid[];
  v_term     public.terms;
  v_groups   int;
  v_ids      uuid[];
  v_claims   text;
  v_sub      text;
  v_eid      uuid;
  v_n        int;
  v_cents    int;
  v_base     int;
  v_extra    int;
  v_combo    uuid;
  v_entry    uuid;
  v_first    uuid;
  v_slot     uuid;
  v_pos      int;
begin
  if v_vendor is null then
    raise exception 'Please log in again.';
  end if;
  select array_agg(x order by x) into v_slots from (select distinct unnest(p_slot_ids) x) q;
  if v_slots is null or array_length(v_slots, 1) = 0 then
    raise exception 'Pick a slot.';
  end if;
  if (select count(distinct ts.term_id) from public.term_slots ts where ts.id = any (v_slots)) <> 1
     or (select count(*) from public.term_slots ts where ts.id = any (v_slots)) <> array_length(v_slots, 1) then
    raise exception 'Those slots are not all from one term.';
  end if;
  select t.* into v_term from public.terms t
  where t.id = (select ts.term_id from public.term_slots ts where ts.id = v_slots[1]);
  if v_term.provider_id not in (select public.user_manage_provider_ids()) then
    raise exception 'not authorized';
  end if;
  if v_term.status <> 'published' then
    raise exception 'Publish the term first.';
  end if;
  if not exists (select 1 from public.parent_profiles pp where pp.id = p_parent_id) then
    raise exception 'That parent was not found.';
  end if;
  if p_child_id is not null and not exists (
    select 1 from public.children c where c.id = p_child_id and c.parent_id = p_parent_id
  ) then
    raise exception 'That child is not on this parent''s profile.';
  end if;
  select count(*)::int into v_groups from public.term_slot_groups g where g.term_id = v_term.id;
  if v_groups > 1 and array_length(v_slots, 1) <> v_groups then
    raise exception 'Pick one slot from each group.';
  end if;
  if v_groups <= 1 and array_length(v_slots, 1) <> 1 then
    raise exception 'Pick one slot.';
  end if;

  perform set_config('bb.vendor_enrolling', 'on', true);

  if not p_paid then
    -- A place offered to the family: a waitlist entry the vendor offers at once. Their link lets them
    -- enrol and pay even when the slot is full.
    if array_length(v_slots, 1) > 1 then
      v_combo := gen_random_uuid();
    end if;
    foreach v_slot in array v_slots loop
      select w.id into v_entry from public.term_waitlist w
      where w.slot_id = v_slot and w.user_id = p_parent_id
        and w.child_id is not distinct from p_child_id
        and w.status = 'waiting'
        and (case when v_combo is null then w.combo_id is null else w.combo_slot_ids = v_slots end)
      limit 1;
      if v_entry is null then
        select coalesce(max(w.position), 0) + 1 into v_pos from public.term_waitlist w where w.slot_id = v_slot;
        insert into public.term_waitlist (term_id, slot_id, provider_id, user_id, child_id, status, position, combo_id, combo_slot_ids)
        values (v_term.id, v_slot, v_term.provider_id, p_parent_id, p_child_id, 'waiting', v_pos,
                v_combo, case when v_combo is null then null else v_slots end)
        returning id into v_entry;
      end if;
      v_first := coalesce(v_first, v_entry);
      v_entry := null;
    end loop;
    perform public.vendor_offer_term_place(v_first);
    perform set_config('bb.vendor_enrolling', '', true);
    return 'offered';
  end if;

  -- Paid outside BabyBrain: enrol as the parent would (every rule and price applies), then confirm.
  v_claims := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_parent_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_parent_id::text, true);
  begin
    if v_groups > 1 then
      select r.enrolment_ids into v_ids from public.enrol_in_term_combo(v_slots, p_child_id) r;
    else
      select array[r.enrolment_id] into v_ids from public.enrol_in_term(v_slots[1], p_child_id) r;
    end if;
  exception when others then
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
    perform set_config('bb.vendor_enrolling', '', true);
    raise;
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);

  -- The price split over the seats the way the checkout does (app/api/terms/checkout), paid outside.
  foreach v_eid in array v_ids loop
    select e.price_cents into v_cents from public.term_enrolments e where e.id = v_eid;
    select count(*)::int into v_n from public.bookings b
    where b.term_enrolment_id = v_eid and b.status = 'pending' and b.payment_status = 'none';
    if v_n > 0 then
      v_base := coalesce(v_cents, 0) / v_n;
      v_extra := coalesce(v_cents, 0) - v_base * v_n;
      update public.bookings b
         set amount = (v_base + case when q.rn <= v_extra then 1 else 0 end) / 100.0,
             payment_status = case when coalesce(v_cents, 0) > 0 then 'paid' else b.payment_status end,
             status = 'confirmed'
        from (select b2.id, row_number() over (order by b2.id) rn
              from public.bookings b2
              where b2.term_enrolment_id = v_eid and b2.status = 'pending' and b2.payment_status = 'none') q
       where b.id = q.id;
    end if;
  end loop;

  perform set_config('bb.vendor_enrolling', '', true);
  return 'enrolled';
end;
$$;
revoke all on function public.vendor_enrol_in_term(uuid[], uuid, uuid, boolean) from public, anon;
grant execute on function public.vendor_enrol_in_term(uuid[], uuid, uuid, boolean) to authenticated;

notify pgrst, 'reload schema';

commit;
