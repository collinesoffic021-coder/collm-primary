alter table public.fee_payments
  alter column provider set default 'pesapal';

alter table public.fee_payments
  drop constraint fee_payments_provider_check,
  add constraint fee_payments_provider_check check (provider in ('flutterwave', 'pesapal'));

alter table public.fee_payments
  drop constraint fee_payments_status_check,
  add constraint fee_payments_status_check check (status in ('pending', 'paid', 'failed', 'cancelled', 'overpaid', 'reversed'));

create function public.reverse_fee_payment(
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

  if payment_row.provider_transaction_id is distinct from p_provider_transaction_id
    or payment_row.amount <> p_amount
    or payment_row.currency <> p_currency then
    raise exception 'Reversed payment does not match the recorded payment';
  end if;

  if payment_row.status = 'reversed' then
    return 'reversed';
  end if;

  if payment_row.status <> 'paid' then
    raise exception 'Only a paid transaction can be reversed';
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

  if not found or payment_row.status <> 'paid' then
    raise exception 'Payment is not reversible';
  end if;

  new_paid_amount := greatest(0, invoice_row.amount_paid - payment_row.amount);

  update public.fee_payments
  set status = 'reversed',
      updated_at = now()
  where id = payment_row.id;

  if invoice_row.status <> 'void' then
    update public.invoices
    set amount_paid = new_paid_amount,
        status = case when new_paid_amount = amount_due then 'paid' else 'open' end
    where id = invoice_row.id;
  end if;

  return 'reversed';
end;
$$;

revoke all on function public.reverse_fee_payment(text, text, bigint, text) from public, anon, authenticated;
grant execute on function public.reverse_fee_payment(text, text, bigint, text) to service_role;
