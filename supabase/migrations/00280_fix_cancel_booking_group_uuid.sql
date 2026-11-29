-- 00280_fix_cancel_booking_group_uuid.sql
--
-- Cancelling a whole multi-ticket booking always failed with
-- "function min(uuid) does not exist": cancel_booking_group picked the party's
-- session with min(b.session_id), and PostgreSQL has no min() for uuid. plpgsql
-- only checks a query when it first runs, so creating the function succeeded.
-- The line has been there since 00084.
--
-- The function is 00188's verbatim except for that one expression, which now
-- takes the lowest session_id from an ordered array_agg. Grants are kept by
-- create or replace. Idempotent.

begin;

create or replace function public.cancel_booking_group(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_user   uuid := auth.uid();
  v_allow  boolean;
  v_cutoff integer;
  v_starts timestamptz;
  v_session uuid;
  v_live   int;
  v_mode   text;
  v_type   text;
begin
  if v_user is null then raise exception 'Not authenticated'; end if;

  select count(*), (array_agg(b.session_id order by b.session_id))[1]
    into v_live, v_session
  from public.bookings b
  where b.booking_group_id = p_group_id
    and b.user_id = v_user
    and b.status in ('pending', 'confirmed', 'waitlisted');
  if coalesce(v_live, 0) = 0 then
    raise exception 'This booking can no longer be cancelled.';
  end if;

  select coalesce(s.allow_cancellation, a.allow_cancellation),
         coalesce(s.cancellation_cutoff_hours, a.cancellation_cutoff_hours),
         s.starts_at,
         coalesce(s.cancellation_refund_mode, a.cancellation_refund_mode),
         a.wix_service_type
    into v_allow, v_cutoff, v_starts, v_mode, v_type
  from public.activity_sessions s
  join public.activities a on a.id = s.activity_id
  where s.id = v_session;

  if v_type = 'EVENT' then
    raise exception 'This is a ticketed event — it can''t be cancelled once booked. Contact the provider if you need help.';
  end if;
  if v_type = 'COURSE' then
    raise exception 'This is a course — it can''t be cancelled once booked. Contact the provider if you need help.';
  end if;
  if not v_allow then
    raise exception 'The provider does not allow cancellations for this class.';
  end if;
  if v_starts - make_interval(hours => v_cutoff) < now() then
    raise exception 'The cancellation window for this class has closed (% hours before the session).', v_cutoff;
  end if;

  update public.bookings
  set status = 'cancelled',
      cancel_refund_mode = coalesce(v_mode, 'refund')
  where booking_group_id = p_group_id
    and user_id = v_user
    and status in ('pending', 'confirmed', 'waitlisted');
end;
$function$;

notify pgrst, 'reload schema';

commit;
