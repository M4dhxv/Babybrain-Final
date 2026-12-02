-- 00283_edit_published_term.sql
--
-- A published term's days, times and venue can be changed (they were fixed, 00256/00264).
-- A vendor may need to move a term to another venue mid-way, or to another day.
--
-- edit_published_term(term, slots) takes each changed slot's new pattern and venue and applies
-- them to that slot's UPCOMING sessions only. Sessions that have already happened stay as they
-- were. Every family keeps the same number of sessions: the k upcoming sessions are moved, in
-- order, onto the first k upcoming dates of the new pattern (a term that would end sooner runs
-- on until all k are placed). Bookings stay on their sessions, so nothing is re-booked or
-- re-charged. A slot whose pattern is unchanged but whose venue changed keeps each session's
-- own time, and only the venue moves.
--
-- Parents hear once per term, not once per session. The per-session "Class details changed"
-- notification (on_session_rescheduled, 00209) is muted while the sessions move, the same way
-- 00281 mutes a withdrawal's per-session notices. Then each family with a live booking on a
-- moved session gets one session_rescheduled notification listing what changed (days and time,
-- length, venue, the dates of the upcoming sessions). That type already sends the "There has
-- been a change" email and a push, so neither the email template nor the push code changes.
--
-- The number of sessions can't be changed this way (a different session count or week count
-- is refused), and nor can slots or groups (still fixed).
--
-- Opt-in: nothing calls this until the vendor portal does. The old portal still refuses
-- these edits in the browser before writing anything. Idempotent.

begin;

-- =============================================================
-- 1. "Mon & Wed, 4:00 PM", or "Mon 4:00 PM, Wed 5:30 PM" when the times differ.
-- =============================================================
create or replace function public.term_pattern_label(p jsonb)
returns text
language sql
immutable
set search_path to 'public'
as $$
  with d as (
    select v::int as dow
    from jsonb_array_elements_text(coalesce(p -> 'days', '[]'::jsonb)) v
  ), t as (
    select
      dow,
      (dow + 6) % 7 as ord,
      (array['Sun','Mon','Tue','Wed','Thu','Fri','Sat'])[dow + 1] as dn,
      coalesce(
        nullif(case when coalesce((p ->> 'perDay')::boolean, false) then p -> 'dayTimes' -> dow::text ->> 'time' end, ''),
        p ->> 'time'
      ) as tm
    from d
  )
  select case
    when count(*) = 0 then null
    when count(distinct tm) <= 1 then
      string_agg(dn, ' & ' order by ord) || ', ' || coalesce(to_char(min(tm)::time, 'FMHH12:MI AM'), '')
    else
      string_agg(dn || ' ' || to_char(tm::time, 'FMHH12:MI AM'), ', ' order by ord)
  end
  from t;
$$;

revoke all on function public.term_pattern_label(jsonb) from public, anon, authenticated;

-- =============================================================
-- 2. Mute the per-session change notice while a term edit moves its sessions
-- =============================================================
create or replace function public.term_edit_mute()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  return null;  -- the row is not written, so no email and no push
end;
$$;

revoke all on function public.term_edit_mute() from public, anon, authenticated;

drop trigger if exists term_edit_mute on public.notifications;
create trigger term_edit_mute before insert on public.notifications
  for each row
  when (new.type = 'session_rescheduled' and current_setting('bb.term_edit', true) = 'on')
  execute function public.term_edit_mute();

-- =============================================================
-- 3. Change a published term's days, times and venue
-- =============================================================
-- p_slots: [{ "id": <slot uuid>, "pattern": { ...as term_slots.pattern }, "location_id": <uuid|null> }]
-- Slots left out are not touched. Returns how many sessions were moved.
create or replace function public.edit_published_term(p_term_id uuid, p_slots jsonb)
returns int
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_term     public.terms;
  v_title    text;
  v_item     jsonb;
  v_slot     public.term_slots;
  v_new      jsonb;
  v_loc      uuid;
  v_pat_chg  boolean;
  v_loc_chg  boolean;
  v_ids      uuid[];
  v_k        int;
  v_start    date;
  v_weeks    int;
  v_days     int[];
  v_skip     text[];
  v_per      boolean;
  v_i        int;
  v_d        date;
  v_dow      int;
  v_time     time;
  v_dur      int;
  v_ts       timestamptz;
  v_n        int;
  v_before   int;
  v_in_weeks int;
  v_store    jsonb;
  v_changes  jsonb;
  v_old_from timestamptz;
  v_old_to   timestamptz;
  v_new_from timestamptz;
  v_new_to   timestamptz;
  v_by_slot  jsonb := '{}'::jsonb;
  v_all      uuid[] := '{}';
  v_moved    int := 0;
  v_rows     int;
begin
  select * into v_term from public.terms where id = p_term_id for update;
  if not found then
    raise exception 'Term not found';
  end if;
  if v_term.provider_id not in (select public.user_provider_ids()) then
    raise exception 'not authorized';
  end if;
  if v_term.status <> 'published' then
    raise exception 'Only a published term is changed this way.';
  end if;
  select a.title into v_title from public.activities a where a.id = v_term.activity_id;

  -- Held for this transaction: lets the slot's pattern and venue change (00264's guard) and
  -- mutes the per-session notices (section 2).
  perform set_config('bb.term_skip', 'on', true);
  perform set_config('bb.term_edit', 'on', true);

  for v_item in select * from jsonb_array_elements(coalesce(p_slots, '[]'::jsonb))
  loop
    select * into v_slot from public.term_slots
     where id = nullif(v_item ->> 'id', '')::uuid and term_id = p_term_id
     for update;
    if not found then
      raise exception 'That slot is not part of this term.';
    end if;
    v_new := v_item -> 'pattern';
    if v_new is null or jsonb_typeof(v_new) <> 'object' then
      raise exception 'Every slot needs its days and times.';
    end if;
    v_loc := nullif(v_item ->> 'location_id', '')::uuid;
    if v_loc is not null and not exists (
      select 1 from public.provider_locations l where l.id = v_loc and l.provider_id = v_term.provider_id
    ) then
      raise exception 'That venue is not one of yours.';
    end if;

    v_pat_chg := v_new is distinct from v_slot.pattern;
    v_loc_chg := v_loc is distinct from v_slot.location_id;
    continue when not v_pat_chg and not v_loc_chg;

    if (v_new ->> 'count') is distinct from (v_slot.pattern ->> 'count')
       or ((v_new ->> 'count') is null and (v_new ->> 'weeks') is distinct from (v_slot.pattern ->> 'weeks')) then
      raise exception 'A published term keeps its number of sessions, since families have paid for them. Start a new term to run longer or shorter.';
    end if;

    -- The upcoming sessions, in order. A session the vendor cancelled stays cancelled.
    select coalesce(array_agg(s.id order by s.starts_at), '{}'), min(s.starts_at), max(s.starts_at)
      into v_ids, v_old_from, v_old_to
    from public.activity_sessions s
    where s.term_slot_id = v_slot.id and s.starts_at > now() and s.status is distinct from 'cancelled';
    v_k := coalesce(array_length(v_ids, 1), 0);
    v_store := v_new;
    v_changes := '[]'::jsonb;

    if v_pat_chg then
      v_start := (v_new ->> 'start')::date;
      v_weeks := greatest(1, least(104, coalesce((v_new ->> 'weeks')::int, 1)));
      v_days := array(select (jsonb_array_elements_text(coalesce(v_new -> 'days', '[]'::jsonb)))::int);
      v_skip := array(select jsonb_array_elements_text(coalesce(v_new -> 'skip', '[]'::jsonb)));
      v_per := coalesce((v_new ->> 'perDay')::boolean, false);
      if v_start is null then
        raise exception 'Every slot needs a first session date.';
      end if;
      if coalesce(array_length(v_days, 1), 0) = 0 then
        raise exception 'Every slot needs at least one day of the week.';
      end if;

      -- Walk the new pattern as publish_term does. Dates already past only count towards
      -- v_before; the upcoming ones take the k sessions in order.
      v_n := 0;
      v_before := 0;
      v_in_weeks := 0;
      v_new_from := null;
      v_new_to := null;
      for v_i in 0 .. (7 * 210 - 1) loop
        exit when v_n >= v_k and v_i >= v_weeks * 7;
        v_d := v_start + v_i;
        v_dow := extract(dow from v_d)::int;
        continue when not (v_dow = any (v_days));
        continue when to_char(v_d, 'YYYY-MM-DD') = any (v_skip);
        v_time := coalesce(
          nullif(case when v_per then v_new -> 'dayTimes' -> v_dow::text ->> 'time' end, ''),
          v_new ->> 'time'
        )::time;
        v_dur := coalesce(
          nullif(case when v_per then v_new -> 'dayTimes' -> v_dow::text ->> 'duration' end, '')::int,
          (v_new ->> 'duration')::int
        );
        if v_time is null or v_dur is null or v_dur < 1 then
          raise exception 'Every slot needs a start time and a length.';
        end if;
        if v_i < v_weeks * 7 then
          v_in_weeks := v_in_weeks + 1;
        end if;
        v_ts := (v_d + v_time) at time zone 'Asia/Singapore';
        if v_ts <= now() then
          v_before := v_before + 1;
          continue;
        end if;
        continue when v_n >= v_k;

        v_n := v_n + 1;
        v_new_from := coalesce(v_new_from, v_ts);
        v_new_to := v_ts;
        update public.activity_sessions
           set starts_at = v_ts,
               ends_at = v_ts + make_interval(mins => v_dur),
               location_id = case when v_loc_chg then v_loc else location_id end
         where id = v_ids[v_n]
           and (starts_at is distinct from v_ts
                or ends_at is distinct from v_ts + make_interval(mins => v_dur)
                or (v_loc_chg and location_id is distinct from v_loc));
        get diagnostics v_rows = row_count;
        v_moved := v_moved + v_rows;
      end loop;
      if v_n < v_k then
        raise exception 'The new days leave no room for every upcoming session.';
      end if;

      -- Keep the stored pattern describing the real upcoming dates, so the term's date list in
      -- the portal matches what parents see: a term whose new days would give a different number
      -- of sessions over its weeks is stored by session count instead.
      if v_k > 0 and (v_new ->> 'count') is null and v_in_weeks <> v_before + v_k then
        v_store := v_new || jsonb_build_object('count', v_before + v_k);
      elsif v_k > 0 and (v_new ->> 'count') is not null then
        v_store := v_new || jsonb_build_object('count', v_before + v_k);
      end if;

      if public.term_pattern_label(v_new) is distinct from public.term_pattern_label(v_slot.pattern) then
        v_changes := v_changes || jsonb_build_array(jsonb_build_object(
          'label', 'Days and time',
          'old', public.term_pattern_label(v_slot.pattern),
          'new', public.term_pattern_label(v_new)));
      end if;
      if not v_per and not coalesce((v_slot.pattern ->> 'perDay')::boolean, false)
         and (v_new ->> 'duration') is distinct from (v_slot.pattern ->> 'duration') then
        v_changes := v_changes || jsonb_build_array(jsonb_build_object(
          'label', 'Length',
          'old', (v_slot.pattern ->> 'duration') || ' min',
          'new', (v_new ->> 'duration') || ' min'));
      end if;
      if v_k > 0 and (v_new_from is distinct from v_old_from or v_new_to is distinct from v_old_to) then
        v_changes := v_changes || jsonb_build_array(jsonb_build_object(
          'label', 'Upcoming sessions',
          'old', to_char(v_old_from at time zone 'Asia/Singapore', 'Dy FMDD Mon') || ' – ' || to_char(v_old_to at time zone 'Asia/Singapore', 'Dy FMDD Mon'),
          'new', to_char(v_new_from at time zone 'Asia/Singapore', 'Dy FMDD Mon') || ' – ' || to_char(v_new_to at time zone 'Asia/Singapore', 'Dy FMDD Mon')));
      end if;
    elsif v_k > 0 then
      -- Venue only: each session keeps its own time.
      update public.activity_sessions
         set location_id = v_loc
       where id = any (v_ids) and location_id is distinct from v_loc;
      get diagnostics v_rows = row_count;
      v_moved := v_moved + v_rows;
    end if;

    if v_loc_chg and public.change_venue(v_loc, v_term.activity_id) is distinct from public.change_venue(v_slot.location_id, v_term.activity_id) then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'label', 'Venue',
        'old', public.change_venue(v_slot.location_id, v_term.activity_id),
        'new', public.change_venue(v_loc, v_term.activity_id)));
    end if;

    update public.term_slots set pattern = v_store, location_id = v_loc where id = v_slot.id;

    if v_k > 0 and jsonb_array_length(v_changes) > 0 then
      v_by_slot := v_by_slot || jsonb_build_object(v_slot.id::text, v_changes);
      v_all := v_all || v_ids;
    end if;
  end loop;

  perform set_config('bb.term_skip', '', true);
  perform set_config('bb.term_edit', '', true);

  -- One notice per family for the whole term, pointing at their next session.
  insert into public.notifications (user_id, type, title, body, data)
  select
    nb.user_id,
    'session_rescheduled',
    'Term details changed',
    coalesce(v_title, 'A class') || ' (' || v_term.name || ') has been updated by the provider — please review the new details.',
    jsonb_build_object(
      'url', '/profile?tab=bookings',
      'booking_id', nb.booking_id,
      'activity_name', coalesce(v_title, 'Your class') || ' · ' || v_term.name,
      'term_id', v_term.id,
      'changes', ch.changes,
      'date_time', public.change_when(nb.starts_at),
      'address', public.change_venue(nb.location_id, v_term.activity_id)
    )
  from (
    select distinct on (b.user_id) b.user_id, b.id as booking_id, s.starts_at, s.location_id
    from public.bookings b
    join public.activity_sessions s on s.id = b.session_id
    where s.id = any (v_all)
      and b.user_id is not null
      and b.status in ('pending', 'confirmed', 'waitlisted')
    order by b.user_id, s.starts_at
  ) nb
  join lateral (
    -- In the order they were listed, each change once (a family in two slots that moved alike).
    select jsonb_agg(x.c order by x.o) as changes
    from (
      select e.c, min(e.o) as o
      from (
        select distinct s.term_slot_id
        from public.bookings b
        join public.activity_sessions s on s.id = b.session_id
        where s.id = any (v_all)
          and b.user_id = nb.user_id
          and b.status in ('pending', 'confirmed', 'waitlisted')
      ) us
      cross join lateral jsonb_array_elements(v_by_slot -> us.term_slot_id::text) with ordinality as e(c, o)
      group by e.c
    ) x
  ) ch on ch.changes is not null;

  return v_moved;
end;
$$;

revoke all on function public.edit_published_term(uuid, jsonb) from public, anon;
grant execute on function public.edit_published_term(uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';

commit;
