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
  if p_prefix is null or p_prefix not in ('STU', 'PAR', 'CLA', 'TAR') then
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
    elsif p_prefix in ('CLA', 'TAR') and not exists (
      select 1 from public.teacher_profiles where teacher_code = generated_code
    ) then
      return generated_code;
    end if;
  end loop;
end;
$$;

create or replace function public.create_parent_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_name text;
begin
  if new.raw_user_meta_data ->> 'account_type' = 'teacher' then
    return new;
  end if;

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

create table public.teacher_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  teacher_code text not null unique,
  full_name text not null check (char_length(btrim(full_name)) between 2 and 120),
  email text not null unique check (char_length(email) between 3 and 254),
  whatsapp_number text not null check (whatsapp_number ~ '^\+[1-9][0-9]{6,14}$'),
  role text not null check (role in ('class_teacher', 'subject_teacher')),
  class_name text check (class_name in (
    'Baby Class', 'Middle Class', 'Top Class',
    'Primary 1', 'Primary 2', 'Primary 3', 'Primary 4',
    'Primary 5', 'Primary 6', 'Primary 7'
  )),
  active boolean not null default true,
  whatsapp_consent_at timestamptz not null,
  whatsapp_delivery_status text not null default 'pending'
    check (whatsapp_delivery_status in ('pending', 'sent', 'failed', 'not_configured')),
  whatsapp_sent_at timestamptz,
  whatsapp_error text check (whatsapp_error is null or char_length(whatsapp_error) <= 500),
  created_at timestamptz not null default now(),
  check (
    (role = 'class_teacher' and class_name is not null)
    or (role = 'subject_teacher' and class_name is null)
  ),
  check (
    (role = 'class_teacher' and teacher_code ~ '^CLA[A-F0-9]{5}$')
    or (role = 'subject_teacher' and teacher_code ~ '^TAR[A-F0-9]{5}$')
  )
);

create function public.sync_teacher_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.teacher_profiles
  set email = new.email
  where user_id = new.id;
  return new;
end;
$$;

create trigger sync_teacher_email_after_change
after update of email on auth.users
for each row
when (old.email is distinct from new.email)
execute function public.sync_teacher_email();

create unique index teacher_profiles_one_active_class_teacher_idx
  on public.teacher_profiles (class_name)
  where role = 'class_teacher' and active;

create table public.teacher_subject_assignments (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.teacher_profiles(user_id) on delete cascade,
  class_name text not null check (class_name in (
    'Baby Class', 'Middle Class', 'Top Class',
    'Primary 1', 'Primary 2', 'Primary 3', 'Primary 4',
    'Primary 5', 'Primary 6', 'Primary 7'
  )),
  subject text not null check (char_length(btrim(subject)) between 2 and 80),
  created_at timestamptz not null default now(),
  unique (teacher_id, class_name, subject)
);

create table public.student_assessments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.student_profiles(id) on delete cascade,
  teacher_id uuid not null references public.teacher_profiles(user_id),
  subject text not null check (char_length(btrim(subject)) between 2 and 80),
  assessment_name text not null check (char_length(btrim(assessment_name)) between 2 and 120),
  assessment_date date not null,
  score numeric(8, 2) not null check (score >= 0),
  max_score numeric(8, 2) not null check (max_score > 0),
  created_at timestamptz not null default now(),
  check (score <= max_score)
);

create index teacher_subject_assignments_teacher_class_idx
  on public.teacher_subject_assignments (teacher_id, class_name);
create index student_assessments_student_subject_date_idx
  on public.student_assessments (student_id, subject, assessment_date, created_at);
create index student_assessments_teacher_idx
  on public.student_assessments (teacher_id);

create function public.can_view_student(p_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_school_admin()
    or exists (
      select 1 from public.parent_student_links as link
      where link.student_id = p_student_id
        and link.parent_id = auth.uid()
        and link.status = 'approved'
    )
    or exists (
      select 1
      from public.teacher_profiles as teacher
      join public.student_profiles as student on student.id = p_student_id
      where teacher.user_id = auth.uid()
        and teacher.active
        and (
          (teacher.role = 'class_teacher' and teacher.class_name = student.class_name)
          or (
            teacher.role = 'subject_teacher'
            and exists (
              select 1 from public.teacher_subject_assignments as assignment
              where assignment.teacher_id = teacher.user_id
                and assignment.class_name = student.class_name
            )
          )
        )
    );
$$;

create function public.can_manage_student_marks(p_student_id uuid, p_subject text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_school_admin()
    or exists (
      select 1
      from public.teacher_profiles as teacher
      join public.student_profiles as student on student.id = p_student_id
      where teacher.user_id = auth.uid()
        and teacher.active
        and student.active
        and (
          (teacher.role = 'class_teacher' and teacher.class_name = student.class_name)
          or (
            teacher.role = 'subject_teacher'
            and exists (
              select 1 from public.teacher_subject_assignments as assignment
              where assignment.teacher_id = teacher.user_id
                and assignment.class_name = student.class_name
                and lower(assignment.subject) = lower(btrim(p_subject))
            )
          )
        )
    );
$$;

create function public.can_view_student_assessment(p_student_id uuid, p_subject text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_school_admin()
    or exists (
      select 1 from public.parent_student_links as link
      where link.student_id = p_student_id
        and link.parent_id = auth.uid()
        and link.status = 'approved'
    )
    or public.can_manage_student_marks(p_student_id, p_subject);
$$;

create function public.can_manage_class_roster(p_class_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_school_admin()
    or exists (
      select 1 from public.teacher_profiles as teacher
      where teacher.user_id = auth.uid()
        and teacher.active
        and teacher.role = 'class_teacher'
        and teacher.class_name = p_class_name
    );
$$;

create function public.public_staff_directory()
returns table (full_name text, role text, class_name text, subject text)
language sql
stable
security definer
set search_path = ''
as $$
  select teacher.full_name, teacher.role, teacher.class_name, assignment.subject
  from public.teacher_profiles as teacher
  left join public.teacher_subject_assignments as assignment
    on assignment.teacher_id = teacher.user_id
  where teacher.active
  order by teacher.full_name, assignment.class_name, assignment.subject;
$$;

create function public.set_teacher_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.teacher_code is null then
    new.teacher_code := public.generate_portal_code(
      case when new.role = 'class_teacher' then 'CLA' else 'TAR' end
    );
  end if;
  return new;
end;
$$;

create trigger set_teacher_code_before_insert
before insert on public.teacher_profiles
for each row execute function public.set_teacher_code();

alter table public.teacher_profiles enable row level security;
alter table public.teacher_subject_assignments enable row level security;
alter table public.student_assessments enable row level security;

create policy "Teachers and admins can read teacher profiles"
  on public.teacher_profiles for select to authenticated
  using (user_id = auth.uid() or public.is_school_admin());

create policy "Teachers and admins can read teaching assignments"
  on public.teacher_subject_assignments for select to authenticated
  using (teacher_id = auth.uid() or public.is_school_admin());

create policy "Teachers can read assigned student records"
  on public.student_profiles for select to authenticated
  using (public.can_view_student(id));

create policy "Authorized users can read student assessments"
  on public.student_assessments for select to authenticated
  using (public.can_view_student_assessment(student_id, subject));

create policy "Assigned teachers can enter student assessments"
  on public.student_assessments for insert to authenticated
  with check (
    teacher_id = auth.uid()
    and public.can_manage_student_marks(student_id, subject)
  );

create policy "Assigned teachers can update permitted assessments"
  on public.student_assessments for update to authenticated
  using (
    public.can_manage_student_marks(student_id, subject)
    or public.is_school_admin()
  )
  with check (
    public.can_manage_student_marks(student_id, subject)
    or public.is_school_admin()
  );

create policy "Assigned teachers can delete their assessments"
  on public.student_assessments for delete to authenticated
  using (
    (teacher_id = auth.uid() and public.can_manage_student_marks(student_id, subject))
    or public.is_school_admin()
  );

create policy "Class teachers can add students to their class"
  on public.student_profiles for insert to authenticated
  with check (
    public.can_manage_class_roster(class_name)
  );

create policy "Class teachers can manage their own class roster"
  on public.student_profiles for update to authenticated
  using (
    public.can_manage_class_roster(class_name)
  )
  with check (
    public.can_manage_class_roster(class_name)
  );

revoke all on function public.set_teacher_code() from public, anon, authenticated;
revoke all on function public.sync_teacher_email() from public, anon, authenticated;
revoke all on function public.can_view_student(uuid) from public, anon;
revoke all on function public.can_manage_student_marks(uuid, text) from public, anon;
revoke all on function public.can_view_student_assessment(uuid, text) from public, anon;
revoke all on function public.can_manage_class_roster(text) from public, anon;
revoke all on function public.public_staff_directory() from public;

grant execute on function public.can_view_student(uuid) to authenticated;
grant execute on function public.can_manage_student_marks(uuid, text) to authenticated;
grant execute on function public.can_view_student_assessment(uuid, text) to authenticated;
grant execute on function public.can_manage_class_roster(text) to authenticated;
grant execute on function public.public_staff_directory() to anon, authenticated;

revoke all on table public.teacher_profiles, public.teacher_subject_assignments, public.student_assessments from anon, authenticated;
grant all on table public.teacher_profiles, public.teacher_subject_assignments, public.student_assessments to service_role;
grant select (
  user_id, teacher_code, full_name, email, whatsapp_number, role, class_name,
  active, whatsapp_consent_at, whatsapp_delivery_status, whatsapp_sent_at,
  whatsapp_error, created_at
) on public.teacher_profiles to authenticated;
grant select (id, teacher_id, class_name, subject, created_at)
  on public.teacher_subject_assignments to authenticated;
grant select (
  id, student_id, teacher_id, subject, assessment_name, assessment_date,
  score, max_score, created_at
) on public.student_assessments to authenticated;
grant insert (student_id, teacher_id, subject, assessment_name, assessment_date, score, max_score)
  on public.student_assessments to authenticated;
grant update (student_id, subject, assessment_name, assessment_date, score, max_score)
  on public.student_assessments to authenticated;
grant delete on public.student_assessments to authenticated;
