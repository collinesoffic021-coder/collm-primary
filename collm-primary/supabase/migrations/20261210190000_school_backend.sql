create table public.admissions (
  id uuid primary key default gen_random_uuid(),
  learner_name text not null check (char_length(btrim(learner_name)) between 2 and 120),
  date_of_birth date not null,
  class_applied text not null check (class_applied in (
    'Baby Class', 'Middle Class', 'Top Class',
    'Primary 1', 'Primary 2', 'Primary 3', 'Primary 4',
    'Primary 5', 'Primary 6', 'Primary 7'
  )),
  guardian_name text not null check (char_length(btrim(guardian_name)) between 2 and 120),
  phone text not null check (char_length(btrim(phone)) between 5 and 30),
  guardian_email text check (guardian_email is null or char_length(guardian_email) <= 254),
  additional_information text not null default '' check (char_length(additional_information) <= 2000),
  consented_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending', 'reviewing', 'accepted', 'declined')),
  created_at timestamptz not null default now()
);

create table public.contact_messages (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 120),
  email text not null check (char_length(email) between 3 and 254),
  message text not null check (char_length(btrim(message)) between 2 and 4000),
  created_at timestamptz not null default now()
);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  invoice_number text not null unique check (char_length(btrim(invoice_number)) between 3 and 40),
  learner_name text not null check (char_length(btrim(learner_name)) between 2 and 120),
  parent_email text not null check (char_length(parent_email) between 3 and 254),
  amount_due bigint not null check (amount_due > 0 and amount_due <= 9007199254740991),
  amount_paid bigint not null default 0 check (amount_paid >= 0 and amount_paid <= amount_due),
  currency text not null default 'UGX' check (currency = 'UGX'),
  status text not null default 'open' check (status in ('open', 'paid', 'void')),
  due_date date,
  created_at timestamptz not null default now(),
  check ((status = 'paid') = (amount_paid = amount_due))
);

create table public.fee_payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id),
  amount bigint not null check (amount > 0),
  currency text not null default 'UGX' check (currency = 'UGX'),
  provider text not null default 'flutterwave' check (provider = 'flutterwave'),
  tx_ref text not null unique,
  provider_transaction_id text unique,
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'cancelled', 'overpaid')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  paid_at timestamptz
);

create index fee_payments_invoice_status_idx on public.fee_payments (invoice_id, status);

alter table public.admissions enable row level security;
alter table public.contact_messages enable row level security;
alter table public.invoices enable row level security;
alter table public.fee_payments enable row level security;

revoke all on table public.admissions, public.contact_messages, public.invoices, public.fee_payments from anon, authenticated;
grant all on table public.admissions, public.contact_messages, public.invoices, public.fee_payments to service_role;

create function public.begin_fee_payment(p_invoice_number text, p_email text)
returns table (payment_id uuid, tx_ref text, amount bigint, currency text, learner_name text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  invoice_row public.invoices%rowtype;
  new_payment_id uuid;
  new_tx_ref text;
  outstanding_amount bigint;
begin
  select i.* into invoice_row
  from public.invoices as i
  where i.invoice_number = btrim(p_invoice_number)
    and lower(i.parent_email) = lower(btrim(p_email))
  for update;

  if not found or invoice_row.status = 'void' or invoice_row.amount_paid >= invoice_row.amount_due then
    raise exception 'Invoice not found or unavailable';
  end if;

  update public.fee_payments
  set status = 'cancelled', updated_at = now()
  where invoice_id = invoice_row.id
    and status = 'pending'
    and created_at < now() - interval '30 minutes';

  if exists (
    select 1 from public.fee_payments as fp
    where fp.invoice_id = invoice_row.id and fp.status = 'pending'
  ) then
    raise exception 'A payment for this invoice is already being processed';
  end if;

  outstanding_amount := invoice_row.amount_due - invoice_row.amount_paid;
  new_payment_id := gen_random_uuid();
  new_tx_ref := 'COLLM-' || upper(substr(replace(new_payment_id::text, '-', ''), 1, 24));

  insert into public.fee_payments (id, invoice_id, amount, currency, tx_ref)
  values (new_payment_id, invoice_row.id, outstanding_amount, invoice_row.currency, new_tx_ref);

  return query select new_payment_id, new_tx_ref, outstanding_amount, invoice_row.currency, invoice_row.learner_name;
end;
$$;

create function public.fail_fee_payment(p_tx_ref text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.fee_payments
  set status = 'failed', updated_at = now()
  where tx_ref = p_tx_ref and status = 'pending';
$$;

create function public.confirm_fee_payment(
  p_tx_ref text,
  p_provider_transaction_id text,
  p_amount bigint,
  p_currency text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  payment_row public.fee_payments%rowtype;
  invoice_row public.invoices%rowtype;
  new_paid_amount bigint;
begin
  select fp.* into payment_row
  from public.fee_payments as fp
  where fp.tx_ref = p_tx_ref
  limit 1;

  if not found then
    raise exception 'Payment reference not found';
  end if;

  select i.* into invoice_row
  from public.invoices as i
  where i.id = payment_row.invoice_id
  for update;

  if invoice_row.id is null then
    raise exception 'Invoice not found';
  end if;

  select fp.* into payment_row
  from public.fee_payments as fp
  where fp.tx_ref = p_tx_ref
  for update;

  if not found then
    raise exception 'Payment reference not found';
  end if;

  if payment_row.amount <> p_amount or payment_row.currency <> p_currency then
    raise exception 'Verified payment does not match the recorded payment';
  end if;

  if payment_row.status in ('paid', 'overpaid') then
    if payment_row.provider_transaction_id = p_provider_transaction_id then
      return payment_row.status;
    end if;
    raise exception 'Payment reference already confirmed with a different transaction';
  end if;

  if payment_row.status not in ('pending', 'failed', 'cancelled') then
    raise exception 'Payment is not confirmable';
  end if;

  new_paid_amount := invoice_row.amount_paid + payment_row.amount;

  if invoice_row.status = 'void' or new_paid_amount > invoice_row.amount_due then
    update public.fee_payments
    set status = 'overpaid',
        provider_transaction_id = p_provider_transaction_id,
        updated_at = now(),
        paid_at = now()
    where id = payment_row.id;
    return 'overpaid';
  end if;

  update public.fee_payments
  set status = 'paid',
      provider_transaction_id = p_provider_transaction_id,
      updated_at = now(),
      paid_at = now()
  where id = payment_row.id;

  update public.invoices
  set amount_paid = new_paid_amount,
      status = case when new_paid_amount = amount_due then 'paid' else 'open' end
  where id = invoice_row.id;

  return 'paid';
end;
$$;

revoke all on function public.begin_fee_payment(text, text) from public, anon, authenticated;
revoke all on function public.fail_fee_payment(text) from public, anon, authenticated;
revoke all on function public.confirm_fee_payment(text, text, bigint, text) from public, anon, authenticated;
grant execute on function public.begin_fee_payment(text, text) to service_role;
grant execute on function public.fail_fee_payment(text) to service_role;
grant execute on function public.confirm_fee_payment(text, text, bigint, text) to service_role;
