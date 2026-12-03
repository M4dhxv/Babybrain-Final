-- 00287_vendor_notifications_one_per_term_enrolment.sql
--
-- A term enrolment shows in the vendor's Notifications as ONE "enrolled" entry, not one "booked" entry per
-- session (client, 3 Dec 2026: a 10-week term filled the feed with ten "Krish booked ..." rows and the
-- sidebar badge with ten unread).
--
--  1. provider_notification_feed(..., p_terms): when asked, seats that belong to a term enrolment
--     (bookings.term_enrolment_id) are left out of the booking / waitlist / cancellation / credit kinds, and
--     two kinds are added:
--       'term_enrolled'  one per enrolment (a pair of slots, 00264 combo_id, counts once) that has a
--                        confirmed seat. detail = the term's name; booking/session = its first session, so
--                        the entry opens that roster with the family highlighted.
--       'term_withdrawn' one per withdrawal the family made themselves (term_withdrawals, 00274), a pair
--                        once. detail = the term's name.
--     The make-up credit a 'credit' withdrawal issues (00286: an automatic lot with no origin booking) is
--     described by 'term_withdrawn', so it is not listed again as 'token_issued'.
--  2. provider_notification_unread_count: the badge counts the same way (term seats out, one per enrolment
--     and per withdrawal in). Same signature and result, so older portals just see a smaller number.
--
-- Compatibility (00247, 00255): the new kinds are OPT-IN through a defaulted parameter, so a vendor portal
-- built before this change calls the same signature and gets exactly the rows it got before. Production has
-- no term bookings yet (terms are dormant there), so there the count is unchanged too.
--
-- Needs 00255 (feed), 00256/00264 (term enrolments, combo_id), 00274 (term_withdrawals). Idempotent.

begin;

-- 1. The feed: 00255's function plus p_terms.
drop function if exists public.provider_notification_feed(uuid, integer, boolean, boolean);
drop function if exists public.provider_notification_feed(uuid, integer, boolean, boolean, boolean);
create function public.provider_notification_feed(
  p_provider uuid,
  p_limit integer default 30,
  p_waitlist_left boolean default false,
  p_compensation boolean default false,
  p_terms boolean default false
)
returns table (
  kind text,
  event_at timestamptz,
  actor_name text,
  activity_title text,
  detail text,
  booking_id uuid,
  session_id uuid,
  activity_id uuid,
  review_id uuid,
  token_id uuid
)
language plpgsql
stable security definer
set search_path = public
as $$
begin
  if p_provider not in (select public.user_provider_ids()) then
    raise exception 'not authorized';
  end if;

  return query
  select * from (
    (
      select 'booking'::text, b.created_at, coalesce(c.name, b.guest_name, 'Guest')::text, a.title, null::text,
             b.id, s.id, a.id, null::uuid, null::uuid
      from public.bookings b
      join public.activity_sessions s on s.id = b.session_id
      join public.activities a on a.id = s.activity_id
      left join public.children c on c.id = b.child_id
      where b.provider_id = p_provider and b.status in ('confirmed', 'completed')
        and not (p_terms and b.term_enrolment_id is not null)
      order by b.created_at desc
      limit p_limit
    )
    union all
    (
      select 'waitlist'::text, b.created_at, coalesce(c.name, b.guest_name, 'Guest')::text, a.title, null::text,
             b.id, s.id, a.id, null::uuid, null::uuid
      from public.bookings b
      join public.activity_sessions s on s.id = b.session_id
      join public.activities a on a.id = s.activity_id
      left join public.children c on c.id = b.child_id
      where b.provider_id = p_provider and b.status = 'waitlisted'
        and not (p_terms and b.term_enrolment_id is not null)
      order by b.created_at desc
      limit p_limit
    )
    union all
    (
      select 'cancellation'::text, coalesce(b.cancelled_at, b.updated_at), coalesce(c.name, b.guest_name, 'Guest')::text, a.title, null::text,
             b.id, s.id, a.id, null::uuid, null::uuid
      from public.bookings b
      join public.activity_sessions s on s.id = b.session_id
      join public.activities a on a.id = s.activity_id
      left join public.children c on c.id = b.child_id
      where b.provider_id = p_provider and b.status = 'cancelled' and b.waitlist_position is null
        and not (p_terms and b.term_enrolment_id is not null)
      order by coalesce(b.cancelled_at, b.updated_at) desc
      limit p_limit
    )
    union all
    (
      select (case when p_waitlist_left then 'waitlist_left' else 'cancellation' end)::text, coalesce(b.cancelled_at, b.updated_at), coalesce(c.name, b.guest_name, 'Guest')::text, a.title, null::text,
             b.id, s.id, a.id, null::uuid, null::uuid
      from public.bookings b
      join public.activity_sessions s on s.id = b.session_id
      join public.activities a on a.id = s.activity_id
      left join public.children c on c.id = b.child_id
      where b.provider_id = p_provider and b.status = 'cancelled' and b.waitlist_position is not null
        and not (p_terms and b.term_enrolment_id is not null)
      order by coalesce(b.cancelled_at, b.updated_at) desc
      limit p_limit
    )
    union all
    (
      select 'review'::text, r.created_at, coalesce(par.full_name, 'A parent')::text, a.title, r.rating::text,
             null::uuid, null::uuid, a.id, r.id, null::uuid
      from public.reviews r
      join public.activities a on a.id = r.activity_id
      left join public.parent_profiles par on par.id = r.user_id
      where a.provider_id = p_provider
      order by r.created_at desc
      limit p_limit
    )
    union all
    (
      -- detail = 'auto' marks a token the platform issued for a cancellation.
      select 'token_issued'::text, t.created_at, coalesce(c.name, 'A family')::text, ta.title,
             (case when t.auto_issued then 'auto' else null end)::text,
             t.origin_booking_id, tb.session_id, ta.id, null::uuid, t.id
      from public.make_up_tokens t
      left join public.children c on c.id = t.child_id
      left join public.bookings tb on tb.id = t.origin_booking_id
      left join public.activity_sessions ts on ts.id = tb.session_id
      left join public.activities ta on ta.id = ts.activity_id
      where t.provider_id = p_provider
        and (p_compensation or not t.auto_issued)
        -- 00287: a term withdrawal's credit (automatic, no origin booking) is told by 'term_withdrawn'.
        and not (p_terms and t.auto_issued and t.origin_booking_id is null)
      order by t.created_at desc
      limit p_limit
    )
    union all
    (
      -- A cancelled package booking whose credit went back on the pack. The
      -- parent's own 'package_credit_returned' notice (00080/00205) is the record.
      select 'credit_returned'::text, coalesce(b.cancelled_at, b.updated_at), coalesce(c.name, b.guest_name, 'A family')::text, a.title, null::text,
             b.id, s.id, a.id, null::uuid, null::uuid
      from public.bookings b
      join public.activity_sessions s on s.id = b.session_id
      join public.activities a on a.id = s.activity_id
      left join public.children c on c.id = b.child_id
      where p_compensation
        and b.provider_id = p_provider and b.status = 'cancelled' and b.package_purchase_id is not null
        and not (p_terms and b.term_enrolment_id is not null)
        and exists (select 1 from public.notifications n
                    where n.user_id = b.user_id and n.type = 'package_credit_returned'
                      and n.data ->> 'booking_id' = b.id::text)
      order by coalesce(b.cancelled_at, b.updated_at) desc
      limit p_limit
    )
    union all
    (
      -- 00287: one entry per term enrolment (a pair of slots once), opening its first session.
      select 'term_enrolled'::text, min(e.created_at), coalesce(min(c.name), 'A family')::text, min(a.title)::text,
             min(tm.name)::text,
             (array_agg(fb.id order by fb.starts_at))[1], (array_agg(fb.session_id order by fb.starts_at))[1],
             min(a.id::text)::uuid, null::uuid, null::uuid
      from public.term_enrolments e
      join public.terms tm on tm.id = e.term_id
      join public.activities a on a.id = tm.activity_id
      left join public.children c on c.id = e.child_id
      join lateral (
        select b.id, b.session_id, s.starts_at
        from public.bookings b
        join public.activity_sessions s on s.id = b.session_id
        where b.term_enrolment_id = e.id and b.status in ('confirmed', 'completed')
        order by s.starts_at
        limit 1
      ) fb on true
      where p_terms and e.provider_id = p_provider
      group by coalesce(e.combo_id, e.id)
      order by min(e.created_at) desc
      limit p_limit
    )
    union all
    (
      -- 00287: a family's own withdrawal from a term (a pair of slots once).
      select 'term_withdrawn'::text, min(w.created_at), coalesce(min(c.name), 'A family')::text, min(a.title)::text,
             min(tm.name)::text,
             null::uuid, null::uuid, min(a.id::text)::uuid, null::uuid, null::uuid
      from public.term_withdrawals w
      join public.term_enrolments e on e.id = w.enrolment_id
      join public.terms tm on tm.id = w.term_id
      join public.activities a on a.id = tm.activity_id
      left join public.children c on c.id = w.child_id
      where p_terms and w.provider_id = p_provider
      group by coalesce(e.combo_id, e.id)
      order by min(w.created_at) desc
      limit p_limit
    )
  ) feed
  order by 2 desc
  limit p_limit;
end;
$$;
revoke all on function public.provider_notification_feed(uuid, integer, boolean, boolean, boolean) from public, anon;
grant execute on function public.provider_notification_feed(uuid, integer, boolean, boolean, boolean) to authenticated;

-- 2. The badge: 00139's count, with term seats counted once per enrolment.
create or replace function public.provider_notification_unread_count(p_provider uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_last_seen timestamptz;
  v_count integer;
begin
  if p_provider not in (select public.user_provider_ids()) then
    raise exception 'not authorized';
  end if;

  insert into public.provider_notification_reads (user_id, provider_id)
  values (auth.uid(), p_provider)
  on conflict (user_id, provider_id) do nothing;

  select last_seen_at into v_last_seen
  from public.provider_notification_reads
  where user_id = auth.uid() and provider_id = p_provider;

  select count(*) into v_count
  from (
    (
      select 1 from public.bookings b
      where b.provider_id = p_provider and b.status in ('confirmed', 'completed')
        and b.term_enrolment_id is null
        and b.created_at > v_last_seen
    )
    union all
    (
      select 1 from public.bookings b
      where b.provider_id = p_provider and b.status = 'waitlisted'
        and b.term_enrolment_id is null
        and b.created_at > v_last_seen
    )
    union all
    (
      select 1 from public.bookings b
      where b.provider_id = p_provider and b.status = 'cancelled'
        and b.term_enrolment_id is null
        and b.updated_at > v_last_seen
    )
    union all
    (
      select 1 from public.reviews r
      join public.activities a on a.id = r.activity_id
      where a.provider_id = p_provider and r.created_at > v_last_seen
    )
    union all
    (
      select 1 from public.make_up_tokens t
      where t.provider_id = p_provider and t.created_at > v_last_seen
        and not (t.auto_issued and t.origin_booking_id is null)
    )
    union all
    (
      -- One per term enrolment (a pair of slots once) with a confirmed seat.
      select 1 from public.term_enrolments e
      where e.provider_id = p_provider and e.created_at > v_last_seen
        and exists (select 1 from public.bookings b
                    where b.term_enrolment_id = e.id and b.status in ('confirmed', 'completed'))
      group by coalesce(e.combo_id, e.id)
    )
    union all
    (
      select 1 from public.term_withdrawals w
      join public.term_enrolments e on e.id = w.enrolment_id
      where w.provider_id = p_provider and w.created_at > v_last_seen
      group by coalesce(e.combo_id, e.id)
    )
  ) unread;

  return v_count;
end;
$$;
grant execute on function public.provider_notification_unread_count(uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
