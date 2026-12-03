-- 00284_term_refund_original_payment_method.sql
--
-- Wording only. The "refund processed" notice a family gets when a vendor records a term refund said the money
-- had gone back "to the card you paid with". A family may not have paid by card, so it now says "to your
-- original payment method". vendor_mark_term_refund() is otherwise exactly as in 00274: same arguments, same
-- checks, same result, so the current vendor portal keeps working before and after this is applied.
-- CREATE OR REPLACE keeps the function's existing grants.
--
-- Idempotent.

begin;

create or replace function public.vendor_mark_term_refund(p_withdrawal_id uuid, p_fee_cents int, p_note text default null)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_w     public.term_withdrawals;
  v_title text;
begin
  select * into v_w from public.term_withdrawals where id = p_withdrawal_id for update;
  if not found or v_w.provider_id not in (select public.user_manage_provider_ids()) then
    raise exception 'not authorized';
  end if;
  if v_w.status <> 'refund_due' then
    raise exception 'This withdrawal has no refund waiting to be processed.';
  end if;
  if p_fee_cents is null or p_fee_cents < 0 or p_fee_cents > v_w.paid_cents then
    raise exception 'The processing fee must be between 0 and what was paid.';
  end if;

  update public.term_withdrawals
     set fee_cents = p_fee_cents,
         refund_cents = v_w.paid_cents - p_fee_cents,
         status = 'refund_done',
         note = nullif(btrim(p_note), ''),
         processed_at = now(),
         processed_by = auth.uid()
   where id = p_withdrawal_id;

  select a.title into v_title
  from public.terms t join public.activities a on a.id = t.activity_id where t.id = v_w.term_id;
  insert into public.notifications (user_id, type, title, body, data)
  values (
    v_w.user_id, 'term_refund_processed', 'Your refund has been processed',
    'Your refund for ' || coalesce(v_title, 'the term') || ' has gone back to your original payment method.',
    jsonb_build_object('withdrawal_id', p_withdrawal_id, 'activity_title', v_title,
                       'refund_cents', v_w.paid_cents - p_fee_cents, 'fee_cents', p_fee_cents)
  );
end;
$$;

commit;
