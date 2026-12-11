-- Testing-only records. Never run this against a live school database.
-- Create these accounts through the portal first, using passwords you choose:
-- demo.admin@example.com, demo.parent1@example.com, demo.parent2@example.com,
-- demo.parent3@example.com, and demo.teacher@example.com.

insert into public.school_admins (user_id)
select id
from auth.users
where lower(email) = lower('demo.admin@example.com')
on conflict (user_id) do nothing;

insert into public.student_profiles (student_code, full_name, class_name, date_of_birth, active)
values
  ('STU00001', 'Demo Learner One', 'Primary 4', '2016-03-12', true),
  ('STU00002', 'Demo Learner Two', 'Primary 5', '2015-08-24', true),
  ('STU00003', 'Demo Learner Three', 'Primary 6', '2014-11-06', true)
on conflict (student_code) do update
set full_name = excluded.full_name,
    class_name = excluded.class_name,
    date_of_birth = excluded.date_of_birth,
    active = excluded.active;

insert into public.teacher_profiles (
  user_id, full_name, email, whatsapp_number, role, class_name, active,
  whatsapp_consent_at
)
select
  id, 'Demo Teacher', email, '+10000000000', 'class_teacher', 'Primary 4', true,
  now()
from auth.users
where lower(email) = lower('demo.teacher@example.com')
on conflict (user_id) do update
set full_name = excluded.full_name,
    email = excluded.email,
    whatsapp_number = excluded.whatsapp_number,
    role = excluded.role,
    class_name = excluded.class_name,
    active = excluded.active;

insert into public.parent_student_links (
  parent_id, student_id, status, reviewed_by, reviewed_at
)
select
  parent.user_id,
  student.id,
  'approved',
  admin.user_id,
  now()
from public.parent_profiles as parent
join public.student_profiles as student
  on (lower(parent.email) = lower('demo.parent1@example.com') and student.student_code in ('STU00001', 'STU00002'))
  or (lower(parent.email) = lower('demo.parent2@example.com') and student.student_code = 'STU00002')
  or (lower(parent.email) = lower('demo.parent3@example.com') and student.student_code = 'STU00003')
cross join public.school_admins as admin
join auth.users as admin_user on admin_user.id = admin.user_id
where lower(admin_user.email) = lower('demo.admin@example.com')
on conflict (parent_id, student_id) do update
set status = excluded.status,
    reviewed_by = excluded.reviewed_by,
    reviewed_at = excluded.reviewed_at;

insert into public.invoices (
  invoice_number, learner_name, parent_email, amount_due, amount_paid, currency,
  status, due_date, student_id
)
select
  invoice.invoice_number,
  student.full_name,
  invoice.parent_email,
  invoice.amount_due,
  0,
  'UGX',
  'open',
  current_date + 30,
  student.id
from (values
  ('DEMO-INV-0001', 'demo.parent1@example.com', 'STU00001', 100000::bigint),
  ('DEMO-INV-0002', 'demo.parent2@example.com', 'STU00002', 125000::bigint),
  ('DEMO-INV-0003', 'demo.parent3@example.com', 'STU00003', 150000::bigint)
) as invoice(invoice_number, parent_email, student_code, amount_due)
join public.student_profiles as student on student.student_code = invoice.student_code
where exists (
  select 1
  from public.parent_profiles as parent
  where lower(parent.email) = lower(invoice.parent_email)
)
on conflict (invoice_number) do update
set learner_name = excluded.learner_name,
    parent_email = excluded.parent_email,
    amount_due = excluded.amount_due,
    amount_paid = 0,
    currency = excluded.currency,
    status = 'open',
    due_date = excluded.due_date,
    student_id = excluded.student_id;

insert into public.student_assessments (
  student_id, teacher_id, subject, assessment_name, assessment_date, score, max_score
)
select
  student.id,
  teacher.user_id,
  assessment.subject,
  assessment.assessment_name,
  current_date + assessment.day_offset,
  assessment.score,
  100
from (values
  ('STU00001', 'Mathematics', 'Demo Quiz 1', -28, 62::numeric),
  ('STU00001', 'Mathematics', 'Demo Quiz 2', -14, 74::numeric),
  ('STU00001', 'Mathematics', 'Demo Quiz 3', -2, 81::numeric),
  ('STU00001', 'English', 'Demo Reading 1', -28, 78::numeric),
  ('STU00001', 'English', 'Demo Reading 2', -14, 78::numeric),
  ('STU00001', 'English', 'Demo Reading 3', -2, 84::numeric),
  ('STU00002', 'Mathematics', 'Demo Quiz 1', -28, 55::numeric),
  ('STU00002', 'Mathematics', 'Demo Quiz 2', -14, 67::numeric),
  ('STU00002', 'Mathematics', 'Demo Quiz 3', -2, 72::numeric),
  ('STU00003', 'English', 'Demo Reading 1', -28, 60::numeric),
  ('STU00003', 'English', 'Demo Reading 2', -14, 66::numeric),
  ('STU00003', 'English', 'Demo Reading 3', -2, 70::numeric)
) as assessment(student_code, subject, assessment_name, day_offset, score)
join public.student_profiles as student on student.student_code = assessment.student_code
join public.teacher_profiles as teacher
  on lower(teacher.email) = lower('demo.teacher@example.com')
where not exists (
  select 1
  from public.student_assessments as existing
  where existing.student_id = student.id
    and existing.teacher_id = teacher.user_id
    and existing.subject = assessment.subject
    and existing.assessment_name = assessment.assessment_name
);

insert into public.school_news (
  title, story, event_date, image_url, published, published_by
)
select
  post.title,
  post.story,
  current_date + post.day_offset,
  post.image_url,
  true,
  admin.user_id
from (values
  (
    'DEMO: Welcome Week',
    'This sample update is for testing the school news page. It is not a real school announcement.',
    7,
    'http://localhost:5500/demo-images/school-event.svg'
  ),
  (
    'DEMO: Reading Day',
    'This sample story can be removed before the site is used for real school updates.',
    14,
    null
  )
) as post(title, story, day_offset, image_url)
cross join public.school_admins as admin
join auth.users as admin_user on admin_user.id = admin.user_id
where lower(admin_user.email) = lower('demo.admin@example.com')
  and not exists (
    select 1 from public.school_news as existing where existing.title = post.title
  );
