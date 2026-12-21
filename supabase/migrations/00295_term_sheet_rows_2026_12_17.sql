-- 00295_term_sheet_rows_2026_12_17.sql
--
-- Issues sheet rows 111, 112, 115 and 117 (7, 11 and 15 Dec). Functions 3-9 are copied from production
-- as it stood on 17 Dec 2026 (00292 applied), with only the lines marked 00295 changed.
--
--  * Row 111: a family that withdrew from a term after a session had run could not enrol again ("This
--    child is already enrolled in this slot"), and the vendor's Term enrolments tab still showed them as
--    enrolled. The sessions they went to stay confirmed, and "any confirmed seat" was read as "enrolled".
--    A place is now enrolled while it holds a seat on a session still to come, or, once its sessions are
--    over, when its last session was not cancelled for them (term_enrolment_state).
--  * Row 112: changing a published term's time on the day of a session that had already run put a second
--    session on that day (edit_published_term, 00283), so parents saw one session more than the vendor and
--    the mid-term reduction was taken for two. A date whose session has run is now used.
--  * Row 115 (Aman, 17 Dec): each term chooses how its trial limit counts. terms.trial_scope:
--      'ever' (default, today's rule, 00292) - once per child with the vendor, shared with every term and
--              the vendor's own trial sessions;
--      'term' - afresh each term: only this term's trial bookings count.
--    The vendor's trial sessions outside a term keep counting every trial (00292).
--  * Row 117: deleting a published term only archived it, so its sessions stayed on the vendor's schedule
--    and its bookings on parents' profiles. vendor_delete_term() cancels every session still to come, the
--    same way as cancelling a class (vendor_cancel_session, 00154): each family is told and gets make-up
--    credit, one token for a whole-term place (00290). Then the term is archived. Sessions that already ran
--    stay as records.
--
-- Safe for older app code: a new column with a default, new functions nothing old calls, and the
-- functions below keep their signatures. Idempotent.

begin;

-- =============================================================
-- 1. Row 115: how a term's trial limit counts
-- =============================================================
alter table public.terms add column if not exists trial_scope text not null default 'ever';
alter table public.terms drop constraint if exists terms_trial_scope_check;
alter table public.terms add constraint terms_trial_scope_check check (trial_scope in ('ever', 'term'));
comment on column public.terms.trial_scope is
  'How the trial limit counts (00295): ''ever'' = once per child with the vendor, shared with every term and trial session; ''term'' = afresh in this term.';

-- Trials a child (or, with no child, the parent) has used that count against this term's limit. Internal.
create or replace function public.term_trials_used(p_term uuid, p_user uuid, p_child uuid)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select case
    when t.trial_scope = 'term' then (
      select count(*)::int
      from public.bookings b
      join public.activity_sessions s on s.id = b.session_id
      join public.term_slots ts on ts.id = s.term_slot_id
      where ts.term_id = t.id
        and b.term_booking_kind = 'trial'
        and b.status not in ('cancelled', 'waitlisted')
        and (
          (p_child is not null and b.child_id = p_child)
          or (p_child is null and b.child_id is null and b.user_id = p_user)
        ))
    else public.trials_used(t.provider_id, p_user, p_child)
  end
  from public.terms t
  where t.id = p_term;
$$;
revoke all on function public.term_trials_used(uuid, uuid, uuid) from public, anon, authenticated;

-- =============================================================
-- 2. Row 111: is a term place still held?
-- =============================================================
-- 'enrolled'  - a confirmed seat on a session still to come, or (its sessions over) its last session was
--               not cancelled for them;
-- 'unpaid'    - a checkout not paid yet;
-- 'withdrawn' - otherwise: the family withdrew, or was withdrawn, and the sessions left were cancelled.
-- A session the vendor cancelled for everyone is left out: it says nothing about the family. Internal.
create or replace function public.term_enrolment_state(p_enrolment uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when bool_or(b.status in ('confirmed', 'completed') and s.starts_at > now() and s.status is distinct from 'cancelled') then 'enrolled'
    when bool_or(b.status = 'pending' and s.starts_at > now()) then 'unpaid'
    when (array_agg(b.status order by s.starts_at desc, b.created_at desc)
            filter (where s.status is distinct from 'cancelled'))[1] in ('confirmed', 'completed') then 'enrolled'
    when bool_or(b.status = 'pending') then 'unpaid'
    else 'withdrawn'
  end
  from public.bookings b
  join public.activity_sessions s on s.id = b.session_id
  where b.term_enrolment_id = p_enrolment;
$$;
revoke all on function public.term_enrolment_state(uuid) from public, anon, authenticated;

-- =============================================================
-- 3. Row 111: enrolling again after withdrawing (enrol_in_term_core, 00269)
-- =============================================================
CREATE OR REPLACE FUNCTION public.enrol_in_term_core(p_slot_id uuid, p_child_id uuid, p_policies uuid[], p_medical text, p_info text, p_group_id uuid, p_price_cents integer, p_combo_id uuid, p_combo_slots uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(enrolment_id uuid, group_id uuid, status text, price_cents integer, sessions integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_user     uuid := auth.uid();
  v_slot     public.term_slots;
  v_term     public.terms;
  v_act      record;
  v_child    uuid;
  v_quote    record;
  v_cutoff   int;
  v_ids      uuid[];
  v_left     int;
  v_sid      uuid;
  v_cap      int;
  v_taken    int;
  v_enrol    uuid;
  v_group    uuid;
  v_status   text;
  v_prev     record;
  v_price    int;
  v_wait     uuid;
  v_offered  boolean := false;
begin
  if v_user is null then
    raise exception 'Please log in again to enrol';
  end if;

  select ts.* into v_slot from public.term_slots ts where ts.id = p_slot_id for update;
  if not found then
    raise exception 'That slot is no longer available';
  end if;
  select t.* into v_term from public.terms t where t.id = v_slot.term_id and t.status = 'published';
  if not found then
    raise exception 'This term is not open for enrolment';
  end if;
  select a.bookings_paused, a.booking_cutoff_minutes into v_act
  from public.activities a where a.id = v_term.activity_id;
  if coalesce(v_act.bookings_paused, false) then
    raise exception 'Bookings for this session are currently paused.';
  end if;
  v_cutoff := coalesce(v_act.booking_cutoff_minutes, 15);

  if p_child_id is not null then
    select c.id into v_child from public.children c where c.id = p_child_id and c.parent_id = v_user;
    if v_child is null then
      raise exception 'That child is no longer on your profile — pick another';
    end if;
  end if;

  select * into v_quote from public.term_quote(p_slot_id);
  if not v_quote.joinable then
    raise exception '%', coalesce(v_quote.reason, 'This term is not open for enrolment');
  end if;

  -- An unpaid attempt for this child and slot: hand it back, as book_party does.
  select e.id, e.booking_group_id, e.price_cents, e.sessions into v_prev
  from public.term_enrolments e
  where e.user_id = v_user and e.slot_id = p_slot_id
    and e.child_id is not distinct from v_child
    and exists (select 1 from public.bookings b
                where b.term_enrolment_id = e.id and b.status = 'pending' and b.payment_status = 'none')
  order by e.created_at desc
  limit 1;
  if found then
    if p_group_id is null or v_prev.booking_group_id = p_group_id then
      return query select v_prev.id, v_prev.booking_group_id, 'pending'::text, v_prev.price_cents, v_prev.sessions;
      return;
    end if;
    -- 00244: the child is being added to a sibling's checkout, but still holds
    -- an abandoned checkout of their own. Release it (unpaid, so nothing is
    -- owed back) and enrol them afresh into the shared group.
    update public.bookings
       set status = 'cancelled'
     where term_enrolment_id = v_prev.id and status = 'pending' and payment_status = 'none';
  end if;

  -- Already enrolled (paid or free): refuse rather than double up.
  -- 00295 (sheet 7 Dec, row 111): a place the family withdrew from is not "enrolled", even though the
  -- sessions they went to before withdrawing stay confirmed. Only a place still held counts.
  if exists (
    select 1 from public.term_enrolments e
    where e.user_id = v_user and e.slot_id = p_slot_id
      and e.child_id is not distinct from v_child
      and public.term_enrolment_state(e.id) in ('enrolled', 'unpaid')
  ) then
    raise exception 'This child is already enrolled in this slot.';
  end if;

  -- 00260: this child's place on the waitlist, if they have one.
  -- 00261: and whether the vendor offered it to them.
  -- 00269: a family may wait on this slot for several pairs; only the entry
  -- for the pair being enrolled (or a one-slot entry) is taken.
  select w.id, w.vendor_offered into v_wait, v_offered from public.term_waitlist w
  where w.slot_id = p_slot_id and w.user_id = v_user
    and w.child_id is not distinct from v_child
    and w.status = 'waiting'
    and (case when p_combo_slots is null then w.combo_id is null else w.combo_slot_ids = p_combo_slots end)
  limit 1
  for update;
  v_offered := coalesce(v_offered, false);

  -- Lock every session still to come, in a fixed order, and check each has a seat.
  -- 00260: count them all (v_left), but leave out any the child already holds
  -- as a single, trial or pack booking: they keep that seat, it isn't taken
  -- twice, and it isn't charged for (checkout charges price x seats / v_left).
  select array_agg(q.id order by q.starts_at, q.id) filter (where not q.held), count(*)
    into v_ids, v_left
  from (
    select s.id, s.starts_at,
           exists (select 1 from public.bookings b
                   where b.session_id = s.id
                     and b.status in ('pending', 'confirmed')
                     and ((v_child is not null and b.child_id = v_child)
                          or (v_child is null and b.child_id is null and b.user_id = v_user))) as held
    from public.activity_sessions s
    where s.term_slot_id = p_slot_id
      and s.status is distinct from 'cancelled'
      and s.starts_at - make_interval(mins => coalesce(s.booking_cutoff_minutes, v_cutoff)) > now()
    order by s.starts_at, s.id
    for update of s
  ) q;
  if coalesce(v_left, 0) = 0 then
    raise exception 'There are no sessions left to enrol in.';
  end if;
  if v_ids is null or array_length(v_ids, 1) = 0 then
    raise exception 'This child already has a place on every session left.';
  end if;

  foreach v_sid in array v_ids loop
    select s.capacity into v_cap from public.activity_sessions s where s.id = v_sid;
    if v_cap is not null then
      select count(*) into v_taken from public.bookings b
      where b.session_id = v_sid and b.status in ('pending', 'confirmed');
      if v_taken >= v_cap then
        if v_wait is not null and v_offered then
          -- 00261: the vendor offered this family the place, which may go over
          -- capacity, as "Promote" does on a class. The session grows by one;
          -- the capacity trigger doesn't offer that seat to anyone else.
          perform set_config('bb.skip_waitlist_offer', 'on', true);
          update public.activity_sessions set capacity = v_taken + 1 where id = v_sid;
          perform set_config('bb.skip_waitlist_offer', 'off', true);
        elsif v_wait is not null then
          raise exception 'That place has just been taken — you''re still on the waitlist.';
        else
          raise exception 'This slot is full: at least one session has no place left.';
        end if;
      end if;
    end if;
  end loop;

  if p_price_cents is not null then
    -- 00264: this slot's share of a combination's price, already worked out
    -- (sibling discount included) by enrol_in_term_combo.
    v_price := p_price_cents;
  else
    -- 00244: sibling discount. The second and later child this parent enrols in
    -- the same term (any group) gets the vendor's sibling discount.
    v_price := v_quote.price_cents;
    if v_term.sibling_discount_pct > 0 and exists (
      select 1 from public.term_enrolments e
      join public.bookings b on b.term_enrolment_id = e.id
      where e.term_id = v_term.id and e.user_id = v_user
        and e.child_id is distinct from v_child
        and b.status in ('pending', 'confirmed')
    ) then
      v_price := round(v_price * (100 - v_term.sibling_discount_pct) / 100.0)::int;
    end if;
  end if;

  v_group := gen_random_uuid();
  if p_group_id is not null then
    -- 00264: a combination's own checkout group was just made (or checked) by
    -- enrol_in_term_combo; this check is for a sibling joining a checkout.
    if p_combo_id is null and not exists (
      select 1 from public.term_enrolments e
      join public.bookings b on b.term_enrolment_id = e.id
      where e.booking_group_id = p_group_id and e.user_id = v_user and e.term_id = v_term.id
        and b.status = 'pending' and b.payment_status = 'none'
    ) then
      raise exception 'That checkout has expired. Start the enrolment again.';
    end if;
    v_group := p_group_id;
  end if;
  insert into public.term_enrolments (term_id, slot_id, provider_id, user_id, child_id, price_cents, sessions, booking_group_id, combo_id)
  values (v_term.id, p_slot_id, v_term.provider_id, v_user, v_child, v_price, v_left, v_group, p_combo_id)
  returning id into v_enrol;

  perform set_config('bb.term_booking_kind', 'term', true);
  perform set_config('bb.term_enrolment_id', v_enrol::text, true);
  foreach v_sid in array v_ids loop
    insert into public.bookings (user_id, session_id, child_id, policies_accepted,
                                 medical_disclosure, info_response, booking_group_id)
    values (
      v_user, v_sid, v_child, coalesce(p_policies, '{}'::uuid[]),
      nullif(btrim(p_medical), ''), nullif(btrim(p_info), ''), v_group
    );
  end loop;
  perform set_config('bb.term_booking_kind', '', true);
  perform set_config('bb.term_enrolment_id', '', true);

  select case when bool_or(b.status = 'pending') then 'pending' else 'confirmed' end
    into v_status
  from public.bookings b where b.term_enrolment_id = v_enrol;

  -- 00260: the waiting family has the place: held while they pay, or theirs
  -- outright for a free term.
  if v_wait is not null then
    update public.term_waitlist
       set status = case when v_status = 'confirmed' then 'enrolled' else 'holding' end,
           hold_enrolment_id = v_enrol,
           ended_at = case when v_status = 'confirmed' then now() end
     where id = v_wait;
  end if;

  return query select v_enrol, v_group, v_status, v_price, v_left;
end;
$function$;

-- =============================================================
-- 4. Row 111: the vendor's roster shows a withdrawn family as withdrawn (term_roster, 00291)
-- =============================================================
CREATE OR REPLACE FUNCTION public.term_roster(p_term_id uuid)
 RETURNS TABLE(enrolment_id uuid, slot_id uuid, child_name text, child_dob date, parent_name text, parent_email text, price_cents integer, sessions integer, sessions_left integer, joined_session_no integer, paid boolean, status text, enrolled_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not exists (select 1 from public.terms t where t.id = p_term_id and t.provider_id in (select public.user_provider_ids())) then
    raise exception 'not authorized';
  end if;
  return query
  select e.id,
         e.slot_id,
         coalesce(c.name, 'Child'),
         c.date_of_birth,
         nullif(btrim(pp.full_name), ''),
         null::text,   -- 00291: the parent's email is not shared with the provider
         e.price_cents,
         e.sessions,
         (count(*) filter (where b.status in ('pending', 'confirmed') and s.starts_at > now()))::int,
         min(s.term_session_no),
         bool_and(b.payment_status = 'paid' or b.status = 'cancelled'),
         -- 00295: a family that withdrew after a session ran is 'withdrawn', not 'enrolled'.
         public.term_enrolment_state(e.id),
         e.created_at
  from public.term_enrolments e
  join public.bookings b on b.term_enrolment_id = e.id
  join public.activity_sessions s on s.id = b.session_id
  left join public.children c on c.id = e.child_id
  left join public.parent_profiles pp on pp.id = e.user_id
  where e.term_id = p_term_id
  group by e.id, c.name, c.date_of_birth, pp.full_name, pp.email
  -- A checkout that was abandoned (every seat cancelled, none ever paid) is not
  -- a family on the term.
  having bool_or(b.status <> 'cancelled') or bool_or(b.payment_status = 'paid')
  order by e.created_at;
end;
$function$;

-- =============================================================
-- 5. Row 111: the term's numbers count places still held (term_slot_stats, 00257)
-- =============================================================
CREATE OR REPLACE FUNCTION public.term_slot_stats(p_term_id uuid)
 RETURNS TABLE(slot_id uuid, enrolled integer, unpaid integer, places_left integer, one_off_bookings integer, revenue_cents integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not exists (select 1 from public.terms t where t.id = p_term_id and t.provider_id in (select public.user_provider_ids())) then
    raise exception 'not authorized';
  end if;
  return query
  select ts.id,
         -- 00295: places still held (a withdrawn family is not counted).
         (select count(*)::int from public.term_enrolments e
           where e.slot_id = ts.id and public.term_enrolment_state(e.id) = 'enrolled'),
         (select count(*)::int from public.term_enrolments e
           where e.slot_id = ts.id and public.term_enrolment_state(e.id) = 'unpaid'),
         -- The tightest upcoming session decides how many can still enrol.
         (select min(greatest(0, s.capacity - (select count(*) from public.bookings b
                                               where b.session_id = s.id and b.status in ('pending', 'confirmed'))))::int
            from public.activity_sessions s
           where s.term_slot_id = ts.id and s.starts_at > now() and s.status is distinct from 'cancelled'),
         (select count(*)::int from public.bookings b
            join public.activity_sessions s on s.id = b.session_id
           where s.term_slot_id = ts.id and b.term_booking_kind in ('single', 'trial', 'package', 'makeup')
             and b.status in ('pending', 'confirmed', 'completed')),
         (select coalesce(sum(e.price_cents), 0)::int from public.term_enrolments e
           where e.slot_id = ts.id
             and exists (select 1 from public.bookings b where b.term_enrolment_id = e.id and b.payment_status = 'paid'))
  from public.term_slots ts
  where ts.term_id = p_term_id
  order by ts.position;
end;
$function$;

-- =============================================================
-- 6. Row 112: a date whose session has run is used (edit_published_term, 00283)
-- =============================================================
CREATE OR REPLACE FUNCTION public.edit_published_term(p_term_id uuid, p_slots jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
        -- 00295 (sheet 7 Dec, row 112): a date whose session has already run is used, even when the new
        -- time on that day is still to come. Without this, a time changed on the day of a session that
        -- had run put a second session on that day, and the term had one session more than it should.
        if v_ts > now() and exists (
          select 1 from public.activity_sessions x
          where x.term_slot_id = v_slot.id
            and x.starts_at <= now()
            and x.status is distinct from 'cancelled'
            and (x.starts_at at time zone 'Asia/Singapore')::date = v_d
        ) then
          v_before := v_before + 1;
          continue;
        end if;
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
$function$;

-- =============================================================
-- 7. Row 115: the booking gate counts trials by the term's rule (term_session_gate, 00292)
-- =============================================================
CREATE OR REPLACE FUNCTION public.term_session_gate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_slot_id uuid;
  v_slot    public.term_slots;
  v_term    public.terms;
  v_kind    text;
  v_enrol   uuid;
  v_used    int;
  v_o       record;
begin
  select s.term_slot_id into v_slot_id from public.activity_sessions s where s.id = new.session_id;
  if v_slot_id is null then
    return new;                       -- an ordinary session: not our business
  end if;
  if coalesce(auth.role(), '') = 'service_role' then
    return new;                       -- trusted server paths
  end if;

  select ts.* into v_slot from public.term_slots ts where ts.id = v_slot_id;
  select t.* into v_term from public.terms t where t.id = v_slot.term_id;
  -- 00275: what THIS group offers (its own setting, else the term's).
  select * into v_o from public.term_slot_offer(v_slot_id);
  -- A vendor adding their own manual booking.
  if v_term.provider_id in (select public.user_manage_provider_ids()) then
    return new;
  end if;
  if v_term.status <> 'published' then
    raise exception 'This session is not open for booking.';
  end if;

  -- The kind comes only from the transaction-local setting our RPCs make, never
  -- from the row: a parent can insert their own bookings under RLS and could
  -- otherwise stamp term_booking_kind themselves and walk through this gate.
  v_kind := nullif(current_setting('bb.term_booking_kind', true), '');

  if v_kind is null then
    if new.package_purchase_id is not null then
      if not v_o.offer_package then
        raise exception 'This group does not accept package credits.';
      end if;
      v_kind := 'package';
    else
      raise exception 'This session is part of a term. Enrol in the term, or book a trial or single session from the term page.';
    end if;
  end if;

  if v_kind = 'term' then
    if not v_o.offer_term then
      raise exception 'Enrolling for the whole term is not offered for this group.';
    end if;
    v_enrol := nullif(current_setting('bb.term_enrolment_id', true), '')::uuid;
  elsif v_kind in ('single', 'trial') then
    if v_kind = 'single' and not v_o.offer_single then
      raise exception 'Single sessions are not offered for this group.';
    end if;
    if v_kind = 'trial' and not v_o.offer_trial then
      raise exception 'There is no trial session for this group.';
    end if;
    -- 00259: the single places are used up, though the session may still have
    -- seats for term families. The parent waits for a single place, the same
    -- as for a full session.
    if new.status is distinct from 'waitlisted' and public.term_single_places_full(new.session_id) then
      new.status := 'waitlisted';
      select coalesce(max(b.waitlist_position), 0) + 1 into new.waitlist_position
      from public.bookings b where b.session_id = new.session_id and b.status = 'waitlisted';
    end if;
    -- One waitlist place per child per session: a second would only send the
    -- same "a spot is available" email twice.
    if new.status = 'waitlisted' and new.child_id is not null and exists (
      select 1 from public.bookings b
      where b.session_id = new.session_id
        and b.status = 'waitlisted'
        and b.child_id = new.child_id
    ) then
      raise exception 'This child is already on the waitlist for this session.';
    end if;
    -- Trials are counted for a trial booking, and for a single booking on a
    -- term that has a trial: for now a single session is only offered once
    -- the child has used their trial (the booking page hides it until then).
    if v_kind = 'trial' or (v_kind = 'single' and v_o.offer_trial) then
      -- 00292: a trial session outside the term counts too (one shared count per vendor).
      -- 00295: unless the term counts trials afresh each term (terms.trial_scope = 'term').
      v_used := public.term_trials_used(v_term.id, new.user_id, new.child_id);
      if v_kind = 'trial' and v_used >= v_term.trial_limit then
        raise exception 'The trial session limit for this child has been reached (%).', v_term.trial_limit;
      end if;
      if v_kind = 'single' and v_used < v_term.trial_limit then
        raise exception 'Book the trial session first. Single sessions open once this child has used their trial.';
      end if;
    end if;
  elsif v_kind not in ('package', 'makeup') then
    raise exception 'That booking type is not available for this session.';
  end if;
  -- 00244: re-enrolment priority. While a copied term's priority window is
  -- open, only families enrolled in the term it was copied from can take a
  -- place (enrolment, trial or single). Package and make-up bookings are a
  -- family's own credit, so they are not held back.
  if v_kind in ('term', 'single', 'trial')
     and v_term.priority_until is not null and v_term.priority_until > now()
     and v_term.previous_term_id is not null
     and not public.term_has_returning_family(v_term.previous_term_id, new.user_id) then
    raise exception 'Re-enrolment for current families is open until %. Enrolment opens to everyone after that.',
      to_char(v_term.priority_until at time zone 'Asia/Singapore', 'Dy DD Mon, HH12:MI AM');
  end if;

  new.term_booking_kind := v_kind;
  new.term_enrolment_id := v_enrol;
  return new;
end;
$function$;

-- =============================================================
-- 8. Row 115: trials left, by each term's rule (term_trial_remaining, 00292)
-- =============================================================
CREATE OR REPLACE FUNCTION public.term_trial_remaining(p_activity_id uuid, p_child_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(used integer, trial_limit integer, remaining integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_user     uuid := auth.uid();
  v_provider uuid;
  v_limit    int;
  v_used     int;
  v_t        record;
begin
  if v_user is null then
    raise exception 'Please log in again';
  end if;
  -- Never answer for someone else's child.
  if p_child_id is not null
     and not exists (select 1 from public.children c where c.id = p_child_id and c.parent_id = v_user) then
    raise exception 'That child is no longer on your profile';
  end if;

  select a.provider_id into v_provider from public.activities a where a.id = p_activity_id;
  -- 00295: each term counts by its own rule (terms.trial_scope); the term with the most trials left
  -- answers, as the booking page offers that one.
  select t.trial_limit as lim, public.term_trials_used(t.id, v_user, p_child_id) as used into v_t
  from public.terms t
  where t.activity_id = p_activity_id and t.status = 'published' and t.allow_trial
  order by t.trial_limit - public.term_trials_used(t.id, v_user, p_child_id) desc, t.trial_limit desc
  limit 1;
  if v_provider is null or v_t.lim is null then
    return query select 0, 0, 0;
    return;
  end if;
  v_limit := v_t.lim;
  v_used := v_t.used;

  return query select v_used::int, v_limit, greatest(0, v_limit - v_used)::int;
end;
$function$;

-- =============================================================
-- 9. Row 115: claiming a trial waitlist place (claim_term_waitlist_seats, 00292)
-- =============================================================
CREATE OR REPLACE FUNCTION public.claim_term_waitlist_seats(p_seat_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_session  uuid;
  v_slot     public.term_slots;
  v_term     public.terms;
  v_taken    int;
  v_needed   int;
  r          record;
  v_used     int;
begin
  select b.session_id into v_session from public.bookings b where b.id = p_seat_ids[1];
  if v_session is null then
    raise exception 'Booking not found';
  end if;
  -- The lock claim_waitlist_seats takes, taken first so the counts below hold.
  perform 1 from public.activity_sessions s where s.id = v_session for update;
  select ts.* into v_slot
  from public.activity_sessions s join public.term_slots ts on ts.id = s.term_slot_id
  where s.id = v_session;
  if not found then
    raise exception 'This session is not part of a term.';
  end if;
  select t.* into v_term from public.terms t where t.id = v_slot.term_id;

  if v_slot.single_cap is not null then
    select count(*) into v_taken from public.bookings b
    where b.session_id = v_session
      and b.term_booking_kind in ('single', 'trial')
      and b.status in ('pending', 'confirmed');
    select count(*) into v_needed from public.bookings b
    where b.id = any(p_seat_ids) and b.status = 'waitlisted'
      and b.term_booking_kind in ('single', 'trial')
      and not b.waitlist_pay_invited;
    if v_needed > 0 and v_taken + v_needed > v_slot.single_cap then
      raise exception 'That spot has been taken — you''re still on the waitlist.';
    end if;
  end if;

  -- A child may have used their trial elsewhere while waiting.
  for r in
    select b.id, b.user_id, b.child_id from public.bookings b
    where b.id = any(p_seat_ids) and b.status = 'waitlisted' and b.term_booking_kind = 'trial'
  loop
    -- 00292: shared with trial sessions outside the term. The seat itself is still waitlisted,
    -- so it is not in the count.
    v_used := public.term_trials_used(v_term.id, r.user_id, r.child_id);  -- 00295: the term's own rule
    if v_used >= v_term.trial_limit then
      -- 00269: only suggest a single session when the term sells them.
      if v_term.allow_singles then
        raise exception 'This child has already used their trial with this provider. Leave this waitlist place and book the session as a single instead.';
      end if;
      raise exception 'This child has already used their trial with this provider, and this term has no single sessions. Leave this waitlist place; you can enrol in the whole term instead.';
    end if;
  end loop;

  perform public.claim_waitlist_seats(p_seat_ids);
end;
$function$;

-- =============================================================
-- 10. Row 115: using a trial closes trial waitlist places by each term's rule (term_trial_used_close_waits, 00292)
-- =============================================================
CREATE OR REPLACE FUNCTION public.term_trial_used_close_waits()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_provider uuid;
  v_used     int;
  r          record;
begin
  -- 00292: a term trial, or a session the vendor marked as a trial. The trigger now fires on
  -- every confirmed booking, so anything else leaves here.
  select a.provider_id into v_provider
  from public.activity_sessions s
  join public.activities a on a.id = s.activity_id
  where s.id = new.session_id
    and (new.term_booking_kind = 'trial' or s.is_trial);
  if v_provider is null then
    return null;
  end if;

  -- The trials this child has taken with the vendor (as term_session_gate counts them).
  v_used := public.trials_used(v_provider, new.user_id, new.child_id);

  for r in
    select b.id, b.user_id, b.child_id, s.starts_at, t.name as term_name, t.trial_limit, t.allow_singles,
           a.title, a.slug, b.session_id, t.id as term_id
    from public.bookings b
    join public.activity_sessions s on s.id = b.session_id
    join public.term_slots ts on ts.id = s.term_slot_id
    join public.terms t on t.id = ts.term_id
    join public.activities a on a.id = t.activity_id
    where b.status = 'waitlisted' and b.term_booking_kind = 'trial'
      and t.provider_id = v_provider
      and b.id <> new.id
      and ((new.child_id is not null and b.child_id = new.child_id)
           or (new.child_id is null and b.child_id is null and b.user_id = new.user_id))
  loop
    -- 00295: each term counts by its own rule (terms.trial_scope).
    continue when public.term_trials_used(r.term_id, r.user_id, r.child_id) < r.trial_limit;
    -- Left the way a parent leaves a waitlist place: nothing was paid.
    update public.bookings
       set status = 'cancelled', cancel_refund_mode = 'refund', cancel_reason = 'Trial already used'
     where id = r.id and status = 'waitlisted';
    insert into public.notifications (user_id, type, title, body, data)
    values (
      r.user_id,
      'term_trial_waitlist_closed',
      'Your trial waitlist place has closed',
      coalesce((select c.name from public.children c where c.id = r.child_id), 'Your child')
        || ' has now used their trial with this provider, so the waitlist place for a trial on '
        || to_char(r.starts_at at time zone 'Asia/Singapore', 'Dy FMDD Mon') || ' (' || coalesce(r.title, 'the class') || ') has closed. '
        || case when r.allow_singles
                then 'You can book that session as a single session instead.'
                else r.term_name || ' doesn''t offer single sessions, but you can enrol in the whole term.' end
        || ' You haven''t been charged anything.',
      jsonb_build_object(
        'url', case when r.allow_singles
                    then '/book?slug=' || coalesce(r.slug, '') || '&session=' || r.session_id || '&mode=single'
                    else '/book?slug=' || coalesce(r.slug, '') || '&mode=term' end,
        'term_name', r.term_name,
        'activity_name', r.title,
        'singles_offered', r.allow_singles
      )
    );
  end loop;

  -- 00292: waitlist places on the vendor's trial sessions outside a term.
  for r in
    select b.id, b.user_id, b.child_id, s.starts_at, a.id as activity_id, a.title, a.slug
    from public.bookings b
    join public.activity_sessions s on s.id = b.session_id
    join public.activities a on a.id = s.activity_id
    where b.status = 'waitlisted' and s.is_trial
      and a.provider_id = v_provider
      and b.id <> new.id
      and ((new.child_id is not null and b.child_id = new.child_id)
           or (new.child_id is null and b.child_id is null and b.user_id = new.user_id))
  loop
    continue when v_used < public.trial_limit_for_activity(r.activity_id);
    update public.bookings
       set status = 'cancelled', cancel_refund_mode = 'refund', cancel_reason = 'Trial already used'
     where id = r.id and status = 'waitlisted';
    insert into public.notifications (user_id, type, title, body, data)
    values (
      r.user_id,
      'trial_waitlist_closed',
      'Your trial waitlist place has closed',
      coalesce((select c.name from public.children c where c.id = r.child_id), 'Your child')
        || ' has now had their trial with this provider, so the waitlist place for the trial session on '
        || to_char(r.starts_at at time zone 'Asia/Singapore', 'Dy FMDD Mon') || ' (' || coalesce(r.title, 'the class') || ') has closed.'
        || ' You haven''t been charged anything.',
      jsonb_build_object(
        'url', '/book?slug=' || coalesce(r.slug, ''),
        'activity_name', r.title
      )
    );
  end loop;
  return null;
end;
$function$;

-- =============================================================
-- 11. Row 117: delete a published term
-- =============================================================
-- Cancels every session of the term still to come, as the vendor cancelling each class would
-- (vendor_cancel_session, 00154): bookings and waitlist places on them are cancelled with a refund, so
-- paid places get make-up credit (00276) and families are told. Then the term is archived (its waitlists
-- close and families waiting are told, close_term_waitlists, 00262). Returns how many sessions and
-- bookings were cancelled.
--  1. The whole-term places' seats first, all in one statement, so each place is one whole-term
--     cancellation (00290): one make-up token and one "Your place in the term was cancelled" notice,
--     not one per session. (Cancelling session by session made the first seat look like a single class.)
--  2. Then each session: single, trial, pack and make-up bookings and waitlist places are handled as a
--     cancelled class, each with its own notice.
-- A draft has no sessions: the portal deletes it outright, as before.
create or replace function public.vendor_delete_term(p_term_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_term     public.terms;
  v_session  uuid;
  v_sessions int := 0;
  v_bookings int := 0;
begin
  select * into v_term from public.terms where id = p_term_id for update;
  if not found or v_term.provider_id not in (select public.user_manage_provider_ids()) then
    raise exception 'not authorized';
  end if;
  if v_term.status = 'archived' then
    raise exception 'This term has already been deleted.';
  end if;
  if v_term.status <> 'published' then
    raise exception 'Only a published term is deleted this way.';
  end if;

  -- 1. Whole-term places.
  with gone as (
    update public.bookings b
       set status = 'cancelled',
           cancel_refund_mode = 'refund',
           cancel_reason = 'Class cancelled by the provider',
           cancelled_by = auth.uid()
      from public.activity_sessions s
      join public.term_slots ts on ts.id = s.term_slot_id
     where s.id = b.session_id
       and ts.term_id = p_term_id
       and s.starts_at > now()
       and s.status is distinct from 'cancelled'
       and b.term_enrolment_id is not null
       and b.status in ('pending', 'confirmed', 'waitlisted')
    returning b.id
  )
  select count(*)::int into v_bookings from gone;

  -- 2. Every session, and what is left on it.
  for v_session in
    select s.id
    from public.activity_sessions s
    join public.term_slots ts on ts.id = s.term_slot_id
    where ts.term_id = p_term_id
      and s.starts_at > now()
      and s.status is distinct from 'cancelled'
    order by s.starts_at, s.id
  loop
    v_bookings := v_bookings + public.vendor_cancel_session(v_session);
    v_sessions := v_sessions + 1;
  end loop;

  update public.terms set status = 'archived' where id = p_term_id;

  return jsonb_build_object('sessions', v_sessions, 'bookings', v_bookings);
end;
$$;

revoke all on function public.vendor_delete_term(uuid) from public, anon;
grant execute on function public.vendor_delete_term(uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
