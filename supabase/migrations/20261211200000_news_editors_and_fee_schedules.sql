create table public.school_classes (
  class_name text primary key check (class_name in (
    'Baby Class', 'Middle Class', 'Top Class',
    'Primary 1', 'Primary 2', 'Primary 3', 'Primary 4',
    'Primary 5', 'Primary 6', 'Primary 7'
  ))
);

insert into public.school_classes (class_name)
values
  ('Baby Class'), ('Middle Class'), ('Top Class'),
  ('Primary 1'), ('Primary 2'), ('Primary 3'), ('Primary 4'),
  ('Primary 5'), ('Primary 6'), ('Primary 7')
on conflict do nothing;

alter table public.student_profiles
  add constraint student_profiles_class_name_fkey
  foreign key (class_name) references public.school_classes(class_name);
alter table public.teacher_profiles
  add constraint teacher_profiles_class_name_fkey
  foreign key (class_name) references public.school_classes(class_name);
alter table public.teacher_subject_assignments
  add constraint teacher_subject_assignments_class_name_fkey
  foreign key (class_name) references public.school_classes(class_name);

create table public.school_bursars (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.school_bursars enable row level security;
revoke all on table public.school_bursars from anon, authenticated;
grant all on table public.school_bursars to service_role;

create function public.is_school_bursar()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.school_bursars where user_id = auth.uid()
  );
$$;

create function public.can_manage_fees()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_school_admin() or public.is_school_bursar();
$$;

create function public.can_manage_school_news()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_school_admin()
    or exists (
      select 1
      from public.teacher_profiles
      where user_id = auth.uid() and active
    );
$$;

create or replace function public.request_student_link(p_student_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested_student_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in is required.';
  end if;

  if public.is_school_admin()
    or public.is_school_bursar()
    or exists (
      select 1 from public.teacher_profiles where user_id = auth.uid()
    )
    or not exists (
      select 1 from public.parent_profiles where user_id = auth.uid()
    ) then
    raise exception 'A parent portal account is required to request a student link.';
  end if;

  select student.id into requested_student_id
  from public.student_profiles as student
  where upper(student.student_code) = upper(btrim(p_student_code))
    and student.active;

  if requested_student_id is not null then
    insert into public.parent_student_links as existing_link (parent_id, student_id)
    values (auth.uid(), requested_student_id)
    on conflict (parent_id, student_id) do update
      set status = 'pending', reviewed_by = null, reviewed_at = null, requested_at = now()
      where existing_link.status = 'rejected';
  end if;
end;
$$;

revoke all on function public.is_school_bursar() from public, anon;
revoke all on function public.can_manage_fees() from public, anon;
revoke all on function public.can_manage_school_news() from public, anon;
revoke all on function public.request_student_link(text) from public, anon;
grant execute on function public.is_school_bursar() to authenticated;
grant execute on function public.can_manage_fees() to authenticated;
grant execute on function public.can_manage_school_news() to authenticated;
grant execute on function public.request_student_link(text) to authenticated;

drop policy if exists "Admins can publish school news" on public.school_news;
drop policy if exists "Admins can update school news" on public.school_news;
drop policy if exists "Admins can delete school news" on public.school_news;

create policy "School staff can publish school news"
  on public.school_news for insert to authenticated
  with check (public.can_manage_school_news() and published_by = auth.uid());

create policy "School staff can update school news"
  on public.school_news for update to authenticated
  using (public.can_manage_school_news())
  with check (public.can_manage_school_news());

create policy "School staff can delete school news"
  on public.school_news for delete to authenticated
  using (public.can_manage_school_news());

drop policy if exists "Admins can upload school news photos" on storage.objects;
create policy "School staff can upload school news photos"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'school-news'
    and public.can_manage_school_news()
  );

create table public.fee_categories (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (char_length(btrim(code)) between 2 and 40),
  name text not null unique check (char_length(btrim(name)) between 2 and 100),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

insert into public.fee_categories (code, name)
values
  ('tuition', 'Tuition'),
  ('meals', 'Meals'),
  ('transport', 'Transport'),
  ('uniform', 'Uniform'),
  ('boarding', 'Boarding'),
  ('other', 'Other')
on conflict (code) do nothing;

create table public.class_fee_schedules (
  id uuid primary key default gen_random_uuid(),
  class_name text not null references public.school_classes(class_name),
  academic_year integer not null check (academic_year between 2000 and 9999),
  term smallint not null check (term between 1 and 3),
  currency text not null default 'UGX' check (currency = 'UGX'),
  created_at timestamptz not null default now(),
  unique (class_name, academic_year, term)
);

create table public.class_fee_items (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid not null references public.class_fee_schedules(id) on delete cascade,
  category_id uuid not null references public.fee_categories(id),
  amount bigint not null check (amount > 0 and amount <= 9007199254740991),
  unique (schedule_id, category_id)
);

create table public.student_fee_structures (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.student_profiles(id) on delete cascade,
  schedule_id uuid not null references public.class_fee_schedules(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (student_id, schedule_id)
);

create table public.student_fee_adjustments (
  id uuid primary key default gen_random_uuid(),
  student_fee_structure_id uuid not null references public.student_fee_structures(id) on delete cascade,
  category_id uuid not null references public.fee_categories(id),
  amount_delta bigint not null check (amount_delta <> 0),
  description text not null check (char_length(btrim(description)) between 2 and 240),
  created_at timestamptz not null default now()
);

create index class_fee_schedules_class_term_idx
  on public.class_fee_schedules (class_name, academic_year, term);
create index student_fee_structures_student_idx
  on public.student_fee_structures (student_id, schedule_id);
create index student_fee_adjustments_structure_idx
  on public.student_fee_adjustments (student_fee_structure_id, category_id);

create function public.provision_student_fee_structures()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.student_fee_structures (student_id, schedule_id)
  select new.id, schedule.id
  from public.class_fee_schedules as schedule
  where schedule.class_name = new.class_name and new.active
  on conflict (student_id, schedule_id) do nothing;
  return new;
end;
$$;

create trigger provision_fee_structures_for_student
after insert or update on public.student_profiles
for each row execute function public.provision_student_fee_structures();

create function public.provision_class_fee_schedule()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.student_fee_structures (student_id, schedule_id)
  select student.id, new.id
  from public.student_profiles as student
  where student.class_name = new.class_name and student.active
  on conflict (student_id, schedule_id) do nothing;
  return new;
end;
$$;

create trigger provision_fee_structures_for_schedule
after insert on public.class_fee_schedules
for each row execute function public.provision_class_fee_schedule();

create function public.validate_student_fee_adjustment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  base_amount bigint;
  other_adjustments bigint;
begin
  select coalesce(item.amount, 0) into base_amount
  from public.student_fee_structures as structure
  join public.class_fee_schedules as schedule on schedule.id = structure.schedule_id
  left join public.class_fee_items as item
    on item.schedule_id = structure.schedule_id and item.category_id = new.category_id
  where structure.id = new.student_fee_structure_id;

  if not found then
    raise exception 'Student fee structure not found.';
  end if;

  select coalesce(sum(adjustment.amount_delta), 0) into other_adjustments
  from public.student_fee_adjustments as adjustment
  where adjustment.student_fee_structure_id = new.student_fee_structure_id
    and adjustment.category_id = new.category_id
    and adjustment.id is distinct from new.id;

  if base_amount + other_adjustments + new.amount_delta < 0 then
    raise exception 'An adjustment cannot reduce a fee category below zero.';
  end if;
  return new;
end;
$$;

create trigger validate_student_fee_adjustment_before_write
before insert or update on public.student_fee_adjustments
for each row execute function public.validate_student_fee_adjustment();

create function public.validate_class_fee_item()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if exists (
      select structure.id
      from public.student_fee_structures as structure
      left join public.student_fee_adjustments as adjustment
        on adjustment.student_fee_structure_id = structure.id
        and adjustment.category_id = old.category_id
      where structure.schedule_id = old.schedule_id
      group by structure.id
      having coalesce(sum(adjustment.amount_delta), 0) < 0
    ) then
      raise exception 'This class fee cannot be removed while it has a student waiver.';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE'
    and (
      old.schedule_id is distinct from new.schedule_id
      or old.category_id is distinct from new.category_id
    ) then
    if exists (
      select structure.id
      from public.student_fee_structures as structure
      left join public.student_fee_adjustments as adjustment
        on adjustment.student_fee_structure_id = structure.id
        and adjustment.category_id = old.category_id
      where structure.schedule_id = old.schedule_id
      group by structure.id
      having coalesce(sum(adjustment.amount_delta), 0) < 0
    ) then
      raise exception 'This class fee cannot be removed while it has a student waiver.';
    end if;
  end if;

  if exists (
    select structure.id
    from public.student_fee_structures as structure
    left join public.student_fee_adjustments as adjustment
      on adjustment.student_fee_structure_id = structure.id
      and adjustment.category_id = new.category_id
    where structure.schedule_id = new.schedule_id
    group by structure.id
    having new.amount + coalesce(sum(adjustment.amount_delta), 0) < 0
  ) then
    raise exception 'This class fee cannot be reduced below an existing student waiver.';
  end if;
  return new;
end;
$$;

create trigger validate_class_fee_item_before_write
before insert or update or delete on public.class_fee_items
for each row execute function public.validate_class_fee_item();

insert into public.student_fee_structures (student_id, schedule_id)
select student.id, schedule.id
from public.student_profiles as student
join public.class_fee_schedules as schedule on schedule.class_name = student.class_name
where student.active
on conflict (student_id, schedule_id) do nothing;

create view public.student_fee_breakdown
with (security_invoker = true)
as
with line_keys as (
  select structure.id as structure_id, item.category_id
  from public.student_fee_structures as structure
  join public.class_fee_items as item on item.schedule_id = structure.schedule_id
  union
  select adjustment.student_fee_structure_id, adjustment.category_id
  from public.student_fee_adjustments as adjustment
)
select
  structure.student_id,
  schedule.class_name,
  schedule.academic_year,
  schedule.term,
  category.id as category_id,
  category.name as category_name,
  coalesce(item.amount, 0)::bigint as class_amount,
  coalesce(adjustment_totals.amount_delta, 0)::bigint as adjustment_amount,
  (coalesce(item.amount, 0) + coalesce(adjustment_totals.amount_delta, 0))::bigint as total_amount
from line_keys
join public.student_fee_structures as structure on structure.id = line_keys.structure_id
join public.class_fee_schedules as schedule on schedule.id = structure.schedule_id
join public.fee_categories as category on category.id = line_keys.category_id
left join public.class_fee_items as item
  on item.schedule_id = structure.schedule_id and item.category_id = category.id
left join (
  select student_fee_structure_id, category_id, sum(amount_delta) as amount_delta
  from public.student_fee_adjustments
  group by student_fee_structure_id, category_id
) as adjustment_totals
  on adjustment_totals.student_fee_structure_id = structure.id
  and adjustment_totals.category_id = category.id;

alter table public.fee_categories enable row level security;
alter table public.class_fee_schedules enable row level security;
alter table public.class_fee_items enable row level security;
alter table public.student_fee_structures enable row level security;
alter table public.student_fee_adjustments enable row level security;

create policy "Authenticated users can read fee categories"
  on public.fee_categories for select to authenticated
  using (true);

create policy "Fee managers can manage fee categories"
  on public.fee_categories for all to authenticated
  using (public.can_manage_fees())
  with check (public.can_manage_fees());

create policy "Fee managers and linked parents can read class fee schedules"
  on public.class_fee_schedules for select to authenticated
  using (
    public.can_manage_fees()
    or exists (
      select 1
      from public.student_profiles as student
      join public.parent_student_links as link on link.student_id = student.id
      where student.class_name = class_fee_schedules.class_name
        and link.parent_id = auth.uid()
        and link.status = 'approved'
    )
  );

create policy "Fee managers can manage class fee schedules"
  on public.class_fee_schedules for all to authenticated
  using (public.can_manage_fees())
  with check (public.can_manage_fees());

create policy "Fee managers and linked parents can read class fee items"
  on public.class_fee_items for select to authenticated
  using (
    public.can_manage_fees()
    or exists (
      select 1
      from public.class_fee_schedules as schedule
      join public.student_profiles as student on student.class_name = schedule.class_name
      join public.parent_student_links as link on link.student_id = student.id
      where schedule.id = class_fee_items.schedule_id
        and link.parent_id = auth.uid()
        and link.status = 'approved'
    )
  );

create policy "Fee managers can manage class fee items"
  on public.class_fee_items for all to authenticated
  using (public.can_manage_fees())
  with check (public.can_manage_fees());

create policy "Fee managers and linked parents can read student fee structures"
  on public.student_fee_structures for select to authenticated
  using (
    public.can_manage_fees()
    or exists (
      select 1 from public.parent_student_links as link
      where link.student_id = student_fee_structures.student_id
        and link.parent_id = auth.uid()
        and link.status = 'approved'
    )
  );

create policy "Fee managers can read student fee adjustments"
  on public.student_fee_adjustments for select to authenticated
  using (
    public.can_manage_fees()
    or exists (
      select 1
      from public.student_fee_structures as structure
      join public.parent_student_links as link on link.student_id = structure.student_id
      where structure.id = student_fee_adjustments.student_fee_structure_id
        and link.parent_id = auth.uid()
        and link.status = 'approved'
    )
  );

create policy "Fee managers can manage student fee adjustments"
  on public.student_fee_adjustments for all to authenticated
  using (public.can_manage_fees())
  with check (public.can_manage_fees());

create policy "Fee managers can view students"
  on public.student_profiles for select to authenticated
  using (public.can_manage_fees());

revoke all on table
  public.school_classes,
  public.fee_categories,
  public.class_fee_schedules,
  public.class_fee_items,
  public.student_fee_structures,
  public.student_fee_adjustments
  from anon, authenticated;
grant all on table
  public.school_classes,
  public.fee_categories,
  public.class_fee_schedules,
  public.class_fee_items,
  public.student_fee_structures,
  public.student_fee_adjustments
  to service_role;
grant select on table
  public.school_classes,
  public.fee_categories,
  public.class_fee_schedules,
  public.class_fee_items,
  public.student_fee_structures,
  public.student_fee_adjustments
  to authenticated;
grant insert, update, delete on table
  public.fee_categories,
  public.class_fee_schedules,
  public.class_fee_items,
  public.student_fee_adjustments
  to authenticated;
grant select on public.student_fee_breakdown to authenticated;

revoke all on function public.provision_student_fee_structures() from public, anon, authenticated;
revoke all on function public.provision_class_fee_schedule() from public, anon, authenticated;
revoke all on function public.validate_student_fee_adjustment() from public, anon, authenticated;
revoke all on function public.validate_class_fee_item() from public, anon, authenticated;
