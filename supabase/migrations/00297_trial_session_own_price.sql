-- 00297_trial_session_own_price.sql
--
-- A session the vendor marked as a trial (activity_sessions.is_trial, 00292) costs the price the vendor gave
-- it: $0 for a free trial. That was the rule agreed for 00292, and what the vendor's form says ("pays the
-- price above"). But an activity's weekday price (activities.day_prices, 00258) wins over a session's own
-- price, so a free trial on a Saturday with a Saturday price was shown and charged at the Saturday price.
--
-- Now a trial session never takes the weekday price, the same as a term's date (00279). It costs its own
-- price; with none, the activity's normal price (the form stores no price when the vendor leaves the box
-- blank or types the activity's own price, and shows "Activity price: N" there).
-- Ordinary sessions are unchanged: the weekday price still wins, then the session's own, then the activity's.
--
-- The two places a session's price is worked out: session_price(), which checkout, the free-or-paid
-- triggers, make-up credit and the 00296 trial move all read, and upcoming_activity_sessions(), which the
-- parent's pages list. They are the newest definitions (00279 and 00292) with only the 00297 lines changed.
-- Same signatures, so older app code is unaffected. Production had no trial sessions on 26 Dec 2026, so no
-- existing booking changes price. Idempotent.

begin;

create or replace function public.session_price(p_session uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select case
           when s.term_slot_id is not null or s.is_trial then coalesce(s.price, a.price)   -- 00297: or s.is_trial
           else public.effective_session_price(s.price, null::numeric, a.price, a.day_prices, s.starts_at)
         end
  from public.activity_sessions s
  join public.activities a on a.id = s.activity_id
  where s.id = p_session;
$$;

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
    case when s.is_trial then coalesce(s.price, s.activity_price)                -- 00297
         else public.effective_session_price(s.price, null::numeric, s.activity_price, s.activity_day_prices, s.starts_at)
    end as price,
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

notify pgrst, 'reload schema';

commit;
