-- Run this in the dedicated Supabase project for the hostel payment tracker.

create table if not exists public.hostel_staff (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique,
  full_name text,
  created_at timestamptz not null default now()
);

grant usage on schema public to authenticated;
alter table public.hostel_staff enable row level security;
grant select on public.hostel_staff to authenticated;

drop policy if exists "Hostel staff read own membership" on public.hostel_staff;
create policy "Hostel staff read own membership"
on public.hostel_staff for select to authenticated
using (id = (select auth.uid()));

create or replace function public.is_hostel_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.hostel_staff
    where id = (select auth.uid())
  );
$$;

revoke all on function public.is_hostel_staff() from public, anon;
grant execute on function public.is_hostel_staff() to authenticated;

create table if not exists public.hostel_tenants (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (char_length(btrim(full_name)) between 1 and 120),
  phone text check (phone is null or char_length(phone) <= 30),
  room_number text not null check (char_length(btrim(room_number)) between 1 and 30),
  monthly_rent numeric(12, 2) not null check (monthly_rent > 0),
  joined_on date not null default current_date,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.hostel_charges (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.hostel_tenants (id) on delete restrict,
  billing_month date not null check (extract(day from billing_month) = 1),
  amount numeric(12, 2) not null check (amount > 0),
  due_date date not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, billing_month)
);

create table if not exists public.hostel_payments (
  id uuid primary key default gen_random_uuid(),
  charge_id uuid not null references public.hostel_charges (id) on delete restrict,
  amount numeric(12, 2) not null check (amount > 0),
  payment_date date not null default current_date,
  method text not null check (method in ('cash', 'upi', 'bank_transfer', 'card', 'other')),
  reference text check (reference is null or char_length(reference) <= 120),
  notes text check (notes is null or char_length(notes) <= 500),
  recorded_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now()
);

create table if not exists public.hostel_charge_exclusions (
  tenant_id uuid not null references public.hostel_tenants (id) on delete cascade,
  billing_month date not null check (extract(day from billing_month) = 1),
  created_at timestamptz not null default now(),
  primary key (tenant_id, billing_month)
);

create table if not exists public.hostel_payment_deletion_audit (
  id bigint generated always as identity primary key,
  payment_id uuid not null,
  charge_id uuid not null,
  deleted_by uuid not null references auth.users (id) on delete restrict,
  deleted_at timestamptz not null default now(),
  payment_data jsonb not null
);

create index if not exists hostel_tenants_active_name_idx
  on public.hostel_tenants (is_active, full_name);
create index if not exists hostel_charges_month_due_idx
  on public.hostel_charges (billing_month desc, due_date);
create index if not exists hostel_charges_tenant_idx
  on public.hostel_charges (tenant_id);
create index if not exists hostel_payments_charge_date_idx
  on public.hostel_payments (charge_id, payment_date desc);

alter table public.hostel_tenants enable row level security;
alter table public.hostel_charges enable row level security;
alter table public.hostel_payments enable row level security;
alter table public.hostel_charge_exclusions enable row level security;
alter table public.hostel_payment_deletion_audit enable row level security;

grant select, insert, update, delete on public.hostel_tenants to authenticated;
grant select, insert on public.hostel_charges to authenticated;
grant select, insert on public.hostel_payments to authenticated;
grant select on public.hostel_payment_deletion_audit to authenticated;
revoke delete on public.hostel_payments from public, anon, authenticated;
revoke insert, update, delete on public.hostel_payment_deletion_audit from public, anon, authenticated;

drop policy if exists "Hostel staff manage tenants" on public.hostel_tenants;
create policy "Hostel staff manage tenants"
on public.hostel_tenants for all to authenticated
using ((select public.is_hostel_staff()))
with check ((select public.is_hostel_staff()));

drop policy if exists "Hostel staff manage hostel charges" on public.hostel_charges;
drop policy if exists "Hostel staff read charges" on public.hostel_charges;
create policy "Hostel staff read charges"
on public.hostel_charges for select to authenticated
using ((select public.is_hostel_staff()));

drop policy if exists "Hostel staff create charges" on public.hostel_charges;
create policy "Hostel staff create charges"
on public.hostel_charges for insert to authenticated
with check ((select public.is_hostel_staff()));

drop policy if exists "Hostel staff read payments" on public.hostel_payments;
create policy "Hostel staff read payments"
on public.hostel_payments for select to authenticated
using ((select public.is_hostel_staff()));

drop policy if exists "Hostel staff record payments" on public.hostel_payments;
create policy "Hostel staff record payments"
on public.hostel_payments for insert to authenticated
with check (
  (select public.is_hostel_staff())
  and recorded_by = (select auth.uid())
);

drop policy if exists "Hostel staff read payment deletion audit" on public.hostel_payment_deletion_audit;
create policy "Hostel staff read payment deletion audit"
on public.hostel_payment_deletion_audit for select to authenticated
using ((select public.is_hostel_staff()));

create or replace function public.prevent_hostel_overpayment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  charge_amount numeric(12, 2);
  already_paid numeric(12, 2);
begin
  select amount
  into charge_amount
  from public.hostel_charges
  where id = new.charge_id
  for update;

  if not found then
    raise exception 'Hostel charge was not found.';
  end if;

  select coalesce(sum(amount), 0)
  into already_paid
  from public.hostel_payments
  where charge_id = new.charge_id;

  if already_paid + new.amount > charge_amount then
    raise exception 'Payment amount exceeds the remaining charge balance.'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

drop trigger if exists hostel_payments_prevent_overpayment on public.hostel_payments;
create trigger hostel_payments_prevent_overpayment
before insert on public.hostel_payments
for each row execute function public.prevent_hostel_overpayment();

create or replace function public.delete_hostel_charge(target_charge_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  charge_tenant_id uuid;
  charge_billing_month date;
begin
  if not public.is_hostel_staff() then
    raise exception 'Only hostel staff may delete monthly charges.';
  end if;

  select tenant_id, billing_month
  into charge_tenant_id, charge_billing_month
  from public.hostel_charges
  where id = target_charge_id
  for update;

  if not found then
    raise exception 'Monthly charge was not found.';
  end if;

  if exists (
    select 1
    from public.hostel_payments
    where charge_id = target_charge_id
  ) then
    raise exception 'A charge with payment records cannot be deleted.';
  end if;

  insert into public.hostel_charge_exclusions (tenant_id, billing_month)
  values (charge_tenant_id, charge_billing_month)
  on conflict (tenant_id, billing_month) do nothing;

  delete from public.hostel_charges
  where id = target_charge_id;
end;
$$;

revoke all on function public.delete_hostel_charge(uuid) from public, anon;
grant execute on function public.delete_hostel_charge(uuid) to authenticated;

create or replace function public.delete_hostel_payment(target_payment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  payment_record public.hostel_payments%rowtype;
  payment_snapshot jsonb;
begin
  if not public.is_hostel_staff() then
    raise exception 'Only hostel staff may delete payment records.';
  end if;

  select *
  into payment_record
  from public.hostel_payments
  where id = target_payment_id
  for update;

  if not found then
    raise exception 'Payment record was not found.';
  end if;

  select to_jsonb(payment_row) || jsonb_build_object(
    'resident_full_name', tenant.full_name,
    'resident_room_number', tenant.room_number,
    'billing_month', charge.billing_month,
    'charge_amount', charge.amount
  )
  into payment_snapshot
  from public.hostel_payments as payment_row
  join public.hostel_charges as charge on charge.id = payment_row.charge_id
  join public.hostel_tenants as tenant on tenant.id = charge.tenant_id
  where payment_row.id = target_payment_id;

  insert into public.hostel_payment_deletion_audit (
    payment_id,
    charge_id,
    deleted_by,
    payment_data
  )
  values (
    payment_record.id,
    payment_record.charge_id,
    (select auth.uid()),
    payment_snapshot
  );

  delete from public.hostel_payments
  where id = target_payment_id;
end;
$$;

revoke all on function public.delete_hostel_payment(uuid) from public, anon;
grant execute on function public.delete_hostel_payment(uuid) to authenticated;

create or replace function public.generate_hostel_monthly_charges(
  target_month date default date_trunc('month', current_date)::date
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  generated_count integer;
begin
  target_month := date_trunc('month', target_month)::date;

  insert into public.hostel_charges (
    tenant_id,
    billing_month,
    amount,
    due_date
  )
  select
    tenant.id,
    billing_months.billing_month::date,
    tenant.monthly_rent,
    (billing_months.billing_month::date + interval '4 days')::date
  from public.hostel_tenants as tenant
  cross join lateral (
    select case
      when tenant.joined_on > (date_trunc('month', tenant.joined_on)::date + 4)
        then (date_trunc('month', tenant.joined_on)::date + interval '1 month')::date
      else date_trunc('month', tenant.joined_on)::date
    end as first_billing_month
  ) as billing_start
  cross join lateral generate_series(
    billing_start.first_billing_month::timestamp,
    greatest(target_month, billing_start.first_billing_month)::timestamp,
    interval '1 month'
  ) as billing_months(billing_month)
  where tenant.is_active
    and not exists (
      select 1
      from public.hostel_charge_exclusions as exclusion
      where exclusion.tenant_id = tenant.id
        and exclusion.billing_month = billing_months.billing_month::date
    )
  on conflict (tenant_id, billing_month) do nothing;

  get diagnostics generated_count = row_count;
  return generated_count;
end;
$$;

revoke all on function public.generate_hostel_monthly_charges(date) from public, anon;
grant execute on function public.generate_hostel_monthly_charges(date) to authenticated;

create or replace function public.generate_charges_after_resident_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.is_active then
    perform public.generate_hostel_monthly_charges(
      date_trunc('month', current_date)::date
    );
  end if;
  return new;
end;
$$;

revoke all on function public.generate_charges_after_resident_change() from public, anon;

drop trigger if exists hostel_generate_charges_after_resident_insert on public.hostel_tenants;
create trigger hostel_generate_charges_after_resident_insert
after insert or update of is_active, joined_on
on public.hostel_tenants
for each row execute function public.generate_charges_after_resident_change();
