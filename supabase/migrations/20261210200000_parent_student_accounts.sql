create or replace function public.generate_portal_code(p_prefix text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  generated_code text;
begin
  if p_prefix not in ('STU', 'PAR') then
    raise exception 'Unsupported portal code prefix.';
  end if;

  loop
    generated_code := p_prefix || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 5));
    if p_prefix = 'STU' and not exists (
      select 1 from public.student_profiles where student_code = generated_code
    ) then
      return generated_code;
    elsif p_prefix = 'PAR' and not exists (
      select 1 from public.parent_profiles where parent_code = generated_code
    ) then
      return generated_code;
    end if;
  end loop;
end;
$$;

create table public.parent_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  parent_code text not null unique default public.generate_portal_code('PAR'),
  full_name text not null check (char_length(btrim(full_name)) between 2 and 120),
  email text not null unique check (char_length(email) between 3 and 254),
  created_at timestamptz not null default now()
);

create table public.student_profiles (
  id uuid primary key default gen_random_uuid(),
  student_code text not null unique default public.generate_portal_code('STU'),
  full_name text not null check (char_length(btrim(full_name)) between 2 and 120),
  class_name text not null check (class_name in (
    'Baby Class', 'Middle Class', 'Top Class',
    'Primary 1', 'Primary 2', 'Primary 3', 'Primary 4',
    'Primary 5', 'Primary 6', 'Primary 7'
  )),
  date_of_birth date,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.school_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.parent_student_links (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid not null references public.parent_profiles(user_id) on delete cascade,
  student_id uuid not null references public.student_profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  requested_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  unique (parent_id, student_id)
);

alter table public.invoices
  add column student_id uuid references public.student_profiles(id) on delete set null;

create index parent_student_links_parent_status_idx
  on public.parent_student_links (parent_id, status);
create index parent_student_links_student_status_idx
  on public.parent_student_links (student_id, status);
create index invoices_student_id_idx on public.invoices (student_id);

alter table public.parent_profiles enable row level security;
alter table public.student_profiles enable row level security;
alter table public.school_admins enable row level security;
alter table public.parent_student_links enable row level security;

create function public.is_school_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.school_admins where user_id = auth.uid()
  );
$$;

create function public.create_parent_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_name text;
begin
  parent_name := coalesce(
    nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(btrim(new.email), '')
  );
  if parent_name is null or char_length(parent_name) < 2 then
    parent_name := 'Parent';
  end if;

  insert into public.parent_profiles (user_id, full_name, email)
  values (new.id, left(parent_name, 120), new.email);
  return new;
end;
$$;

create function public.sync_parent_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.parent_profiles
  set email = new.email
  where user_id = new.id;
  return new;
end;
$$;

create trigger create_parent_profile_after_signup
after insert on auth.users
for each row execute function public.create_parent_profile();

create trigger sync_parent_email_after_change
after update of email on auth.users
for each row
when (old.email is distinct from new.email)
execute function public.sync_parent_email();

create function public.public_class_roster()
returns table (class_name text, display_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select
    student.class_name,
    case
      when array_length(name_parts.words, 1) > 1 then
        name_parts.words[1] || ' ' ||
        upper(left(name_parts.words[array_length(name_parts.words, 1)], 1)) || '.'
      else name_parts.words[1]
    end as display_name
  from public.student_profiles as student
  cross join lateral (
    select string_to_array(
      regexp_replace(btrim(student.full_name), '\s+', ' ', 'g'),
      ' '
    ) as words
  ) as name_parts
  where student.active
  order by student.class_name, display_name;
$$;

create function public.request_student_link(p_student_code text)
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

create policy "Parents and admins can read parent profiles"
  on public.parent_profiles for select to authenticated
  using (user_id = auth.uid() or public.is_school_admin());

create policy "Parents and admins can read linked students"
  on public.student_profiles for select to authenticated
  using (
    public.is_school_admin()
    or exists (
      select 1 from public.parent_student_links as link
      where link.student_id = student_profiles.id
        and link.parent_id = auth.uid()
        and link.status = 'approved'
    )
  );

create policy "Admins can create students"
  on public.student_profiles for insert to authenticated
  with check (public.is_school_admin());

create policy "Admins can update students"
  on public.student_profiles for update to authenticated
  using (public.is_school_admin())
  with check (public.is_school_admin());

create policy "Parents and admins can read parent student links"
  on public.parent_student_links for select to authenticated
  using (parent_id = auth.uid() or public.is_school_admin());

create policy "Admins can review parent student links"
  on public.parent_student_links for update to authenticated
  using (public.is_school_admin())
  with check (public.is_school_admin());

create policy "Parents and admins can view linked invoices"
  on public.invoices for select to authenticated
  using (
    public.is_school_admin()
    or exists (
      select 1 from public.parent_student_links as link
      where link.student_id = invoices.student_id
        and link.parent_id = auth.uid()
        and link.status = 'approved'
    )
  );

revoke all on function public.generate_portal_code(text) from public, anon;
grant execute on function public.generate_portal_code(text) to authenticated;
revoke all on function public.create_parent_profile() from public, anon, authenticated;
revoke all on function public.sync_parent_email() from public, anon, authenticated;
revoke all on function public.is_school_admin() from public, anon;
revoke all on function public.public_class_roster() from public;
revoke all on function public.request_student_link(text) from public, anon;

grant execute on function public.is_school_admin() to authenticated;
grant execute on function public.public_class_roster() to anon, authenticated;
grant execute on function public.request_student_link(text) to authenticated;

revoke all on table public.parent_profiles, public.student_profiles, public.school_admins, public.parent_student_links from anon, authenticated;
grant select (user_id, parent_code, full_name, email, created_at) on public.parent_profiles to authenticated;
grant select (id, student_code, full_name, class_name, date_of_birth, active, created_at) on public.student_profiles to authenticated;
grant insert (full_name, class_name, date_of_birth, active) on public.student_profiles to authenticated;
grant update (full_name, class_name, date_of_birth, active) on public.student_profiles to authenticated;
grant select (id, parent_id, student_id, status, requested_at, reviewed_by, reviewed_at) on public.parent_student_links to authenticated;
grant update (status, reviewed_by, reviewed_at) on public.parent_student_links to authenticated;
grant select on table public.school_admins to service_role;

revoke all on table public.invoices from anon, authenticated;
grant select (id, student_id, invoice_number, amount_due, amount_paid, currency, status, due_date, created_at)
  on public.invoices to authenticated;
