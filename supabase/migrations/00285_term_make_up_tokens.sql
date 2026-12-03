-- 00285_term_make_up_tokens.sql
--
-- Make-up tokens can pay for a whole term (the app's /api/terms/checkout, use_make_up). Until now they paid
-- only a term's trial or single sessions, so a family withdrawing from a term never had tokens on its seats.
--
-- A seat records the part make-up tokens paid in bookings.credit_cents (00276). A family's own withdrawal
-- (withdraw_from_term, under the term's policy) read the seat's whole price as cash, so:
--   * 'money'  would have refunded the token part in cash, and
--   * a term paid wholly with tokens (payment_status 'none') read as "nothing was paid" and lost the tokens.
-- Now the cash refunded or credited is only what the card paid, and the token part goes back to the family's
-- make-up balance with the vendor under 'money' and 'credit'. Under 'none' (non-refundable) nothing comes back,
-- as for the cash. term_withdrawals.make_up_cents records what went back, for the vendor's Withdrawals list.
--
-- A vendor withdrawing a family (vendor_withdraw_from_term) and a cancelled session already return token
-- parts through compensate_cancelled_booking (00276): unchanged.
--
-- withdraw_from_term() is 00277's (= 00274's) with only the 00285 lines changed. 00277 explains why the newest
-- definition must sit in the newest migration: a later change to this function goes in a migration above this.
-- Old app code keeps working: the function's arguments and result are unchanged, and the new column has a default.
--
-- Needs 00274, 00276 and 00277. Idempotent.

begin;

alter table public.term_withdrawals
  add column if not exists make_up_cents int not null default 0 check (make_up_cents >= 0);
comment on column public.term_withdrawals.make_up_cents is
  'Make-up tokens the family had spent on the term, given back to their make-up balance on withdrawal (00285).';

create or replace function public.withdraw_from_term(p_enrolment_id uuid)
returns int
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_user    uuid := auth.uid();
  v_e       public.term_enrolments;
  v_term    public.terms;
  v_ids     uuid[];
  v_slots   uuid[];
  v_allow   boolean;
  v_cut     int;
  v_mode    text;
  v_started boolean;
  v_n       int;
  v_slot    uuid;
  v_eid     uuid;
  v_grp     uuid;
  v_paid    int;
  v_spent   int;
  v_share   int;
  v_credit  int;
  v_cid     uuid;
  v_wid     uuid;
  v_status  text;
  v_title   text;
  v_mu_paid int;   -- 00285: what make-up tokens paid on this enrolment's seats
  v_mu_back int;   -- 00285: what of it went back to the family's make-up balance
begin
  if v_user is null then raise exception 'Not authenticated'; end if;
  select * into v_e from public.term_enrolments where id = p_enrolment_id and user_id = v_user;
  if not found then raise exception 'That enrolment was not found.'; end if;

  -- 00264: a combination is withdrawn whole (a parent cannot drop one slot).
  select array_agg(e.id), array_agg(e.slot_id) into v_ids, v_slots
  from public.term_enrolments e
  where e.user_id = v_user
    and (e.id = p_enrolment_id or (v_e.combo_id is not null and e.combo_id = v_e.combo_id));

  select t.* into v_term from public.terms t where t.id = v_e.term_id;

  -- Started = a session of the group has passed its booking window (the
  -- moment term_quote counts it as run).
  select coalesce(bool_or((select q.sessions_passed > 0 from public.term_quote(x) q)), false)
    into v_started from unnest(v_slots) x;

  if v_term.withdraw_allowed is not null then
    -- ---- 00274: the vendor's policy for this term
    if not v_term.withdraw_allowed then
      raise exception 'The provider does not allow withdrawals from this term. Contact them to withdraw.';
    end if;
    if v_started then
      raise exception 'This term has started, so it can no longer be withdrawn online. Contact the provider.';
    end if;

    select a.title into v_title from public.activities a where a.id = v_term.activity_id;

    foreach v_eid in array v_ids loop
      -- What this enrolment paid in cash, and its share of any credit spent on the checkout.
      -- 00285: cash only. A seat paid partly (or wholly) with make-up tokens records that part in
      -- credit_cents; it is never refunded as cash.
      select coalesce(sum(greatest(round(b.amount * 100)::int - b.credit_cents, 0))
                        filter (where b.payment_status = 'paid'), 0)::int,
             coalesce(sum(b.credit_cents), 0)::int
        into v_paid, v_mu_paid
      from public.bookings b
      where b.term_enrolment_id = v_eid and b.user_id = v_user
        and b.status in ('pending', 'confirmed');

      -- 00285: make-up tokens spent on this enrolment go back to the family's balance with this
      -- vendor, unless the term is non-refundable. (Tokens still only held by an unfinished checkout
      -- are returned by the cancel below, whatever the policy.)
      v_mu_back := 0;
      if v_term.withdraw_refund_mode in ('money', 'credit') and v_mu_paid > 0 then
        select coalesce(sum(public.return_make_up_credit(b.id, null, array['applied'])), 0)::int into v_mu_back
        from public.bookings b
        where b.term_enrolment_id = v_eid and b.user_id = v_user
          and b.status in ('pending', 'confirmed') and b.credit_cents > 0;
      end if;

      select e.booking_group_id into v_grp from public.term_enrolments e where e.id = v_eid;
      select coalesce(sum(h.amount_cents), 0)::int into v_spent
      from public.term_credit_holds h where h.group_id = v_grp and h.status = 'spent';
      select case when sum(e.price_cents) > 0
                  then round(v_spent * (select e2.price_cents from public.term_enrolments e2 where e2.id = v_eid)::numeric / sum(e.price_cents))::int
                  else 0 end
        into v_share
      from public.term_enrolments e where e.booking_group_id = v_grp;

      v_credit := case v_term.withdraw_refund_mode
                    when 'credit' then v_paid + coalesce(v_share, 0)
                    when 'money'  then coalesce(v_share, 0)   -- credit already spent comes back as credit, never as cash
                    else 0 end;
      v_cid := null;
      if v_credit > 0 then
        insert into public.term_credits (provider_id, user_id, amount_cents, remaining_cents, expires_at)
        values (v_term.provider_id, v_user, v_credit, v_credit,
                now() + make_interval(days => coalesce(v_term.credit_valid_days, 365)))
        returning id into v_cid;
      end if;

      v_status := case
                    when v_paid = 0 and coalesce(v_share, 0) = 0 and v_mu_paid = 0 then 'nothing_paid'
                    when v_term.withdraw_refund_mode = 'money' and v_paid > 0 then 'refund_due'
                    when v_credit > 0 or v_mu_back > 0 then 'credit_issued'
                    else 'no_refund' end;

      insert into public.term_withdrawals
        (enrolment_id, term_id, provider_id, user_id, child_id, outcome, paid_cents, credit_cents, credit_id, status,
         make_up_cents)
      values
        (v_eid, v_term.id, v_term.provider_id, v_user, (select e.child_id from public.term_enrolments e where e.id = v_eid),
         v_term.withdraw_refund_mode, v_paid, v_credit, v_cid, v_status, v_mu_back)
      returning id into v_wid;
      if v_cid is not null then
        update public.term_credits set source_withdrawal_id = v_wid where id = v_cid;
      end if;

      insert into public.notifications (user_id, type, title, body, data)
      values (
        v_user, 'term_withdrawn', 'You have withdrawn from ' || coalesce(v_title, 'the term'),
        case v_status
          when 'refund_due' then 'Your refund (what you paid less the payment processing fee) will be processed by hand.'
          when 'credit_issued' then
            case when v_credit > 0 then 'You have a credit with the provider for another term.' else '' end
          when 'no_refund' then 'This term is non-refundable, so there is nothing to refund.'
          else 'Nothing had been paid, so there is nothing to refund.' end
        || case when v_mu_back > 0
             then case when v_status = 'credit_issued' and v_credit = 0 then '' else ' ' end
                  || '$' || to_char(v_mu_back / 100.0, 'FM999990.00') || ' you paid with make-up tokens is back in your balance with the provider.'
             else '' end,
        jsonb_build_object('withdrawal_id', v_wid, 'status', v_status, 'term_name', v_term.name,
                           'activity_title', v_title, 'paid_cents', v_paid, 'credit_cents', v_credit,
                           'credit_days', v_term.credit_valid_days, 'make_up_cents', v_mu_back)
      );
    end loop;

    -- No cancellation window here: the policy is "before the term starts", so every
    -- session still to come goes. No make-up token either (cancel_refund_mode 'none'):
    -- the outcome above is the whole remedy.
    update public.bookings b
       set status = 'cancelled',
           cancel_refund_mode = 'none',
           cancel_reason = 'Withdrew before the term started'
      from public.activity_sessions s
     where s.id = b.session_id
       and b.term_enrolment_id = any (v_ids)
       and b.user_id = v_user
       and b.status in ('pending', 'confirmed', 'waitlisted')
       and s.starts_at > now();
    get diagnostics v_n = row_count;
    if v_n = 0 then
      raise exception 'There are no sessions left that can still be cancelled.';
    end if;
    foreach v_slot in array v_slots loop
      perform public.offer_term_place(v_slot);
    end loop;
    return v_n;
  end if;

  -- ---- No policy set: the activity's rules, exactly as 00264.
  select a.allow_cancellation, a.cancellation_cutoff_hours, a.cancellation_refund_mode
    into v_allow, v_cut, v_mode
  from public.terms t join public.activities a on a.id = t.activity_id
  where t.id = v_e.term_id;
  if not coalesce(v_allow, true) then
    raise exception 'The provider does not allow cancellations for this class. Contact them to withdraw.';
  end if;

  update public.bookings b
     set status = 'cancelled',
         cancel_refund_mode = case when v_started then 'none' else coalesce(v_mode, 'refund') end,
         cancel_reason = case when v_started then 'Withdrew after the term started' else b.cancel_reason end
    from public.activity_sessions s
   where s.id = b.session_id
     and b.term_enrolment_id = any (v_ids)
     and b.user_id = v_user
     and b.status in ('pending', 'confirmed', 'waitlisted')
     and s.starts_at - make_interval(hours => coalesce(s.cancellation_cutoff_hours, v_cut, 0)) > now();
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'There are no sessions left that can still be cancelled.';
  end if;
  foreach v_slot in array v_slots loop
    perform public.offer_term_place(v_slot);
  end loop;
  return v_n;
end;
$$;

revoke all on function public.withdraw_from_term(uuid) from public, anon;
grant execute on function public.withdraw_from_term(uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
