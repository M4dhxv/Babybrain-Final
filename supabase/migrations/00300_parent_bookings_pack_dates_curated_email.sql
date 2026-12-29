-- 00300_parent_bookings_pack_dates_curated_email.sql
--
-- Issues sheet, rows from November on:
--   1. 3 Dec  "Early Learning" is called "Playgroup" everywhere (the name only; the slug and links stay).
--   2. 17 Dec Curated activities email: only classes at least 24 hours away.
--   3. 7 Dec  Vendor "Add booking" on a single session can book a BabyBrain parent, found by email: paid outside
--             BabyBrain (confirmed now), or a request to pay by card.
--   4. 17 Dec Buying a pack can book several dates at once, not only the first.
--
-- Safe for the app versions already running: nothing they call changes its arguments or result. Idempotent.

begin;

-- 1. ---------------------------------------------------------------------------------------------------------
update public.activity_categories set name = 'Playgroup' where slug = 'early-learning' and name <> 'Playgroup';

-- 2. Same as 00175, except which sessions count: at least 24 hours away and still inside the booking cut-off,
--    not cancelled (00148 had this; 00175 dropped it by mistake), and not paused.
create or replace function public.suggested_activities_for_parent(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with prefs as (
    select coalesce(preferred_regions, '{}') as regions
    from public.user_preferences
    where user_id = p_user_id
  ),
  candidates as (
    select
      a.id as activity_id,
      a.slug,
      s.id as session_id,
      s.starts_at,
      s.capacity,
      max(ur.score) as score
    from public.user_recommendations ur
    join public.children c on c.id = ur.child_id and c.parent_id = p_user_id
    join public.activities a on a.id = ur.activity_id and a.is_published and not coalesce(a.bookings_paused, false)
    left join public.providers p on p.id = a.provider_id
    join public.activity_sessions s on s.activity_id = a.id
      and s.starts_at >= now() + interval '24 hours'
      and s.starts_at <= now() + interval '7 days'
      and s.starts_at - make_interval(mins => coalesce(s.booking_cutoff_minutes, a.booking_cutoff_minutes, 15)) > now()
      and coalesce(s.status, 'scheduled') <> 'cancelled'
      and not coalesce(s.bookings_paused, false)
    cross join prefs
    where (prefs.regions = '{}' or coalesce(a.region, p.region) = any (prefs.regions) or a.is_custom_location)
      and not exists (
        select 1 from public.bookings b
        where b.session_id = s.id and b.user_id = p_user_id and b.status <> 'cancelled'
      )
    group by a.id, a.slug, s.id, s.starts_at, s.capacity
  ),
  open_seats as (
    select c.*
    from candidates c
    where c.capacity is null
      or c.capacity > (
        select count(*) from public.bookings b
        where b.session_id = c.session_id and b.status in ('confirmed', 'pending')
      )
  ),
  best_per_activity as (
    select distinct on (activity_id) activity_id, slug, session_id, starts_at, score
    from open_seats
    order by activity_id, score desc, starts_at asc
  ),
  top5 as (
    select * from best_per_activity
    order by score desc, starts_at asc
    limit 5
  )
  select coalesce(
    jsonb_agg(
      public.session_email_details(session_id) || jsonb_build_object('url', '/activity?slug=' || slug)
      order by score desc, starts_at asc
    ),
    '[]'::jsonb
  )
  from top5;
$$;
revoke all on function public.suggested_activities_for_parent(uuid) from public, anon, authenticated;
grant execute on function public.suggested_activities_for_parent(uuid) to service_role;

-- 3a. A place the vendor added themselves (3b) is not "someone joined your waitlist".
create or replace function public.notify_provider_waitlist_joined()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_waiting int;
  v_name text;
begin
  -- The vendor's own offline record (no parent account) — same rule as 00184.
  if new.user_id is null and new.guest_name is not null then
    return new;
  end if;
  -- 00300: a request to pay the vendor has just sent (only vendor_add_parent_booking inserts a row already invited).
  if new.waitlist_pay_invited then
    return new;
  end if;
  if new.status <> 'waitlisted' or new.provider_id is null
     or public.group_sibling_notified(new.booking_group_id, new.id, 'provider_waitlist_joined') then
    return new;
  end if;

  select count(*) into v_waiting
    from public.bookings b
   where b.session_id = new.session_id and b.status = 'waitlisted';

  select coalesce(c.name, new.guest_name, 'A family') into v_name
    from (select 1) x left join public.children c on c.id = new.child_id;

  insert into public.notifications (user_id, type, title, body, data)
  select m.user_id, 'provider_waitlist_joined', 'Someone joined your waitlist ⏳',
         v_name || ' joined the waitlist for ' || a.title || '. If you can take more, increase the capacity for this session.',
         public.session_email_details(new.session_id) || jsonb_build_object(
           -- The vendor portal uses hash routes (/vendor/#/…); its Bookings page opens this session
           -- with the family highlighted, on the Waitlist tab.
           'url', '/vendor/#/bookings?session=' || new.session_id || '&booking=' || new.id,
           'booking_id', new.id,
           'session_id', new.session_id,
           'child_name', v_name,
           'waiting_count', v_waiting)
    from public.provider_members m
    join public.activity_sessions s on s.id = new.session_id
    join public.activities a on a.id = s.activity_id
   where m.provider_id = new.provider_id and m.status = 'active';
  return new;
end;
$$;
revoke all on function public.notify_provider_waitlist_joined() from public, anon, authenticated;

-- 3b. The vendor books a parent onto one session. Called only by the portal's server
--     (/api/vendor/bookings/parent), which has checked the caller manages p_provider.
--       p_paid = true   paid outside BabyBrain: confirmed now, the family told, the seat counted. A full session
--                       gets one more place first, without offering it to the waitlist (as 00196 does for a typed name).
--       p_paid = false  a request to pay: the same state as a waitlisted family the vendor has promoted (00101), so
--                       "Pay now" on My bookings, holding the seat while they pay and the vendor's "Invited" badge
--                       all work as they do there. No seat is used until they pay.
--     A free session is simply booked either way.
create or replace function public.vendor_add_parent_booking(
  p_provider uuid,
  p_session_id uuid,
  p_parent_id uuid,
  p_child_id uuid,
  p_paid boolean
)
returns table(booking_id uuid, status text, capacity_increased boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_s       record;
  v_offer   record;
  v_price   numeric;
  v_kind    text;
  v_taken   int;
  v_id      uuid;
  v_status  text;
  v_raised  boolean := false;
begin
  select s.id, s.starts_at, s.capacity, s.wix_slot_key, s.term_slot_id, coalesce(s.status, 'scheduled') as status,
         a.id as activity_id, a.title, a.provider_id, a.wix_service_id, a.wix_service_type, a.wix_event_id
    into v_s
  from public.activity_sessions s
  join public.activities a on a.id = s.activity_id
  where s.id = p_session_id
  for update of s;
  if not found or v_s.provider_id is distinct from p_provider then
    raise exception 'That session isn''t one of your classes.';
  end if;
  if v_s.status = 'cancelled' then raise exception 'That session has been cancelled.'; end if;
  if v_s.starts_at <= now() then raise exception 'That session has already started.'; end if;
  if coalesce(v_s.wix_service_type, '') in ('EVENT', 'COURSE', 'APPOINTMENT') or v_s.wix_event_id is not null then
    raise exception 'This one is booked through Wix, so a parent''s account can''t be added here. Type their name instead.';
  end if;

  if not exists (select 1 from public.parent_profiles pp where pp.id = p_parent_id) then
    raise exception 'That parent was not found.';
  end if;
  if p_child_id is not null and not exists (
    select 1 from public.children c where c.id = p_child_id and c.parent_id = p_parent_id
  ) then
    raise exception 'That child is not on this parent''s profile.';
  end if;
  if exists (
    select 1 from public.bookings b
    where b.session_id = p_session_id and b.user_id = p_parent_id
      and b.child_id is not distinct from p_child_id
      and b.status in ('pending', 'confirmed', 'completed')
  ) then
    raise exception 'They already have a place on this session.';
  end if;

  if v_s.term_slot_id is not null then
    -- One date of a term is a single session, at its group's single price (00275).
    select * into v_offer from public.term_slot_offer(v_s.term_slot_id);
    if not p_paid and not v_offer.offer_single then
      raise exception 'Single sessions aren''t offered for this term group, so they can''t be asked to pay for one. Add the family to the whole term instead.';
    end if;
    v_kind := 'single';
    v_price := v_offer.single_price_cents / 100.0;
  else
    v_price := public.session_price(p_session_id);
  end if;
  v_price := coalesce(v_price, 0);

  if not p_paid and v_price > 0 then
    -- Already waiting for this session: invite the place they have rather than adding a second one.
    select b.id into v_id from public.bookings b
    where b.session_id = p_session_id and b.user_id = p_parent_id
      and b.child_id is not distinct from p_child_id and b.status = 'waitlisted'
    order by b.created_at limit 1;
    if v_id is not null then
      update public.bookings b set waitlist_pay_invited = true where b.id = v_id;
    else
      insert into public.bookings (user_id, session_id, child_id, status, payment_status, waitlist_pay_invited, waitlist_position, term_booking_kind)
      select p_parent_id, p_session_id, p_child_id, 'waitlisted', 'none', true,
             coalesce(max(b.waitlist_position), 0) + 1, v_kind
      from public.bookings b where b.session_id = p_session_id and b.status = 'waitlisted'
      returning id into v_id;
    end if;

    insert into public.notifications (user_id, type, title, body, data)
    select p_parent_id, 'booking_payment_request', 'Pay to confirm your place',
           coalesce(p.business_name, 'Your provider') || ' has added you to ' || v_s.title || '. Pay to confirm the place.',
           public.session_email_details(p_session_id) || jsonb_build_object(
             'url', '/profile?tab=bookings',
             'booking_id', v_id,
             'session_id', p_session_id,
             'provider_name', p.business_name,
             'child_name', (select c.name from public.children c where c.id = p_child_id),
             'amount', to_char(v_price, 'FM999990.00'))
    from public.providers p where p.id = p_provider;
    return query select v_id, 'invited'::text, false;
    return;
  end if;

  select count(*) into v_taken from public.bookings b
  where b.session_id = p_session_id and b.status in ('pending', 'confirmed');
  if v_s.capacity is not null and v_taken >= v_s.capacity then
    if v_s.wix_slot_key is not null or v_s.wix_service_id is not null then
      raise exception 'This session is full, and its capacity is managed on Wix. Raise it in Wix first.';
    end if;
    perform set_config('bb.skip_waitlist_offer', 'on', true);
    update public.activity_sessions s set capacity = v_taken + 1 where s.id = p_session_id;
    perform set_config('bb.skip_waitlist_offer', 'off', true);
    v_raised := true;
  end if;

  insert into public.bookings (user_id, session_id, child_id, status, payment_status, amount, term_booking_kind)
  values (p_parent_id, p_session_id, p_child_id, 'confirmed',
          case when v_price > 0 then 'paid' else 'none' end,
          case when v_price > 0 then v_price end, v_kind)
  returning bookings.id, bookings.status into v_id, v_status;
  return query select v_id, v_status, v_raised;
end;
$$;
revoke all on function public.vendor_add_parent_booking(uuid, uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.vendor_add_parent_booking(uuid, uuid, uuid, uuid, boolean) to service_role;

-- 4. The further dates picked while buying a pack. Called by the server straight after purchase_package_and_book has
--    granted the pack and booked the first date. Each date is booked for the whole party, one credit a seat, with
--    the same rules; one that can no longer be booked is skipped and its credits stay on the pack. A date that has
--    filled up goes on the waitlist and uses no credit (00197).
--    The webhook, its retries and the return page can all call this: the pack is locked, and a date this parent
--    already has for that child, or had since buying the pack (so also one they then cancelled), is left alone.
create or replace function public.book_pack_sessions(
  p_purchase_id uuid,
  p_session_ids uuid[],
  p_child_id uuid default null,
  p_quantity int default 1,
  p_policies uuid[] default '{}',
  p_medical text default null,
  p_info text default null,
  p_guest_names text[] default '{}'
)
returns table(session_id uuid, booked int, waitlisted int)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pur     public.package_purchases;
  v_pkg     public.packages;
  v_qty     int := greatest(coalesce(p_quantity, 1), 1);
  v_s       record;
  v_takes   boolean;
  v_group   uuid;
  v_id      uuid;
  v_status  text;
  v_waiting uuid[];
  v_i       int;
begin
  select * into v_pur from public.package_purchases pp where pp.id = p_purchase_id for update;
  if not found then raise exception 'Pack purchase not found'; end if;
  select * into v_pkg from public.packages pk where pk.id = v_pur.package_id;

  for v_s in
    select s.id, s.starts_at, s.activity_id, s.term_slot_id
    from public.activity_sessions s
    join public.activities a on a.id = s.activity_id
    left join public.providers pr on pr.id = a.provider_id
    where s.id = any (coalesce(p_session_ids, '{}'))
      and a.provider_id = v_pur.provider_id
      and coalesce(a.wix_service_type, '') not in ('EVENT', 'COURSE', 'APPOINTMENT')
      and coalesce(pr.status, 'active') = 'active'
      and coalesce(s.status, 'scheduled') <> 'cancelled'
      and not coalesce(a.bookings_paused, false)
      and not coalesce(s.bookings_paused, false)
      and not s.is_trial
      and s.starts_at - make_interval(mins => coalesce(s.booking_cutoff_minutes, a.booking_cutoff_minutes, 15)) > now()
      and (v_pur.expires_at is null or s.starts_at <= v_pur.expires_at)
      and (coalesce(array_length(v_pkg.activity_ids, 1), 0) = 0 or s.activity_id = any (v_pkg.activity_ids))
      and (v_pkg.allowed_weekday is null
           or extract(dow from s.starts_at at time zone 'Asia/Singapore') = v_pkg.allowed_weekday)
      and (v_pkg.allowed_start_time is null
           or (s.starts_at at time zone 'Asia/Singapore')::time = v_pkg.allowed_start_time)
    order by s.starts_at
  loop
    select pp.credits_remaining into v_pur.credits_remaining from public.package_purchases pp where pp.id = p_purchase_id;
    exit when v_pur.credits_remaining < v_qty;

    if v_s.term_slot_id is not null then
      select o.offer_package into v_takes from public.term_slot_offer(v_s.term_slot_id) o;
      continue when not coalesce(v_takes, false);
    end if;
    continue when exists (
      select 1 from public.bookings b
      where b.session_id = v_s.id and b.user_id = v_pur.user_id
        and b.child_id is not distinct from p_child_id
        and (b.status in ('pending', 'confirmed', 'completed') or b.created_at >= v_pur.created_at)
    );

    v_group := case when v_qty > 1 then gen_random_uuid() end;
    v_waiting := '{}';
    begin
      for v_i in 1..v_qty loop
        insert into public.bookings (
          user_id, session_id, child_id, guest_name, package_purchase_id, policies_accepted,
          medical_disclosure, info_response, booking_group_id, term_booking_kind
        ) values (
          v_pur.user_id, v_s.id,
          case when v_i = 1 then p_child_id end,
          case when v_i > 1 then coalesce(nullif(btrim(p_guest_names[v_i - 1]), ''), 'Guest child') end,
          p_purchase_id,
          coalesce(p_policies, '{}'::uuid[]),
          case when v_i = 1 then nullif(btrim(p_medical), '') end,
          case when v_i = 1 then nullif(btrim(p_info), '') end,
          v_group,
          case when v_s.term_slot_id is not null then 'package' end
        )
        returning bookings.id, bookings.status into v_id, v_status;
        if v_status = 'pending' then
          update public.bookings b set status = 'confirmed' where b.id = v_id;
        elsif v_status = 'waitlisted' then
          v_waiting := v_waiting || v_id;
        end if;
      end loop;
      update public.bookings b set package_purchase_id = null where b.id = any (v_waiting);
      update public.package_purchases pp
         set credits_remaining = pp.credits_remaining - (v_qty - cardinality(v_waiting)),
             status = case when pp.credits_remaining - (v_qty - cardinality(v_waiting)) <= 0 then 'used' else pp.status end
       where pp.id = p_purchase_id;
    exception when others then
      -- The parent has paid: one date that can't be booked must not undo the others. Its credits stay on the pack.
      raise warning 'book_pack_sessions: purchase % session % skipped: % (%)', p_purchase_id, v_s.id, sqlerrm, sqlstate;
      continue;
    end;
    session_id := v_s.id;
    booked := v_qty - cardinality(v_waiting);
    waitlisted := cardinality(v_waiting);
    return next;
  end loop;
end;
$$;
revoke all on function public.book_pack_sessions(uuid, uuid[], uuid, int, uuid[], text, text, text[]) from public, anon, authenticated;
grant execute on function public.book_pack_sessions(uuid, uuid[], uuid, int, uuid[], text, text, text[]) to service_role;

commit;
