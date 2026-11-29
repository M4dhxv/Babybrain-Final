-- 00282_term_sibling_discount_earned.sql
--
-- Term audit item 17. The sibling discount (00244) is given when another child of the family has
-- an enrolment in the term that is paid OR merely started. A parent could start one child's
-- enrolment, enrol a second at the discount, and pay only the second.
--
-- Each discounted enrolment is now marked, and /api/terms/checkout asks before charging whether
-- the discount is still earned: another child of the family has a confirmed place in the term, or
-- is being paid for at full price in the same payment.
--
-- The enrolment functions are not touched: a trigger records the discount by the same condition
-- they apply. Enrolments made before this migration are left unmarked, so nothing about them
-- changes. Idempotent.

begin;

alter table public.term_enrolments
  add column if not exists sibling_discounted boolean not null default false;

create or replace function public.term_mark_sibling_discount()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  new.sibling_discounted :=
    exists (select 1 from public.terms t where t.id = new.term_id and t.sibling_discount_pct > 0)
    and exists (
      select 1 from public.term_enrolments e
      join public.bookings b on b.term_enrolment_id = e.id
      where e.term_id = new.term_id and e.user_id = new.user_id
        and e.child_id is distinct from new.child_id
        and b.status in ('pending', 'confirmed')
    );
  return new;
end;
$$;

revoke all on function public.term_mark_sibling_discount() from public, anon, authenticated;

drop trigger if exists term_mark_sibling_discount on public.term_enrolments;
create trigger term_mark_sibling_discount before insert on public.term_enrolments
  for each row execute function public.term_mark_sibling_discount();

-- True when this payment would take a sibling discount that has not been earned. Called by the
-- server only, with the seats it is about to charge.
create or replace function public.term_sibling_discount_unearned(p_user uuid, p_seat_ids uuid[])
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
    from public.bookings b
    join public.term_enrolments e on e.id = b.term_enrolment_id
    where b.id = any (p_seat_ids) and e.user_id = p_user and e.sibling_discounted
      and not exists (
        select 1
        from public.term_enrolments o
        join public.bookings ob on ob.term_enrolment_id = o.id
        where o.term_id = e.term_id and o.user_id = e.user_id
          and o.child_id is distinct from e.child_id
          and (ob.status in ('confirmed', 'completed')
               or (not o.sibling_discounted and ob.id = any (p_seat_ids)))
      )
  );
$$;

revoke all on function public.term_sibling_discount_unearned(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.term_sibling_discount_unearned(uuid, uuid[]) to service_role;

notify pgrst, 'reload schema';

commit;
