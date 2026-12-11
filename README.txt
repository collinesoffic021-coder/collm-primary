# Collm Nursery and Primary School

## Website

Static school portal pages live at the project root and share `css/style.css` and `js/app.js`.

## Backend architecture

- Supabase PostgreSQL stores admission applications, contact messages, invoices and payment records.
- Supabase Edge Functions accept the public form submissions, initialize Pesapal hosted checkout and verify Pesapal IPN callbacks against Pesapal's transaction-status API.
- Invoice tables and payment records have row-level security enabled. The browser never receives the service-role key, Pesapal credentials or invoice data.
- The payment form accepts an invoice number and its guardian email. The database locks the invoice and calculates the outstanding UGX amount; a browser-supplied amount is never accepted.
- A payment is marked paid only after the IPN independently verifies it against Pesapal. The browser redirect alone is not proof of payment.
- Supabase Auth creates parent accounts and PAR codes. Admin-enrolled students receive STU codes; each parent-to-student link requires separate admin approval.
- The public class roster exposes only class, first name and last initial. Student details and invoices are limited to signed-in parents with an approved link and school administrators.
- Class and student fee schedules are relational records in Supabase. Fee data is visible only to authorized fee managers and parents with approved student links.

## Supabase setup

1. Create a Supabase project and install the Supabase CLI.
2. Replace `project_id` in `supabase/config.toml` with your Supabase project reference, then link it with `supabase link`.
3. Apply the database migration with `supabase db push`.
4. In Supabase Authentication settings, enable email/password sign-in and configure the school's site URL. Decide whether email confirmation is required before parents can sign in.
5. Set the Edge Function secrets:

   ```text
   supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<project-service-role-key>
   supabase secrets set PESAPAL_CONSUMER_KEY=<pesapal-consumer-key>
   supabase secrets set PESAPAL_CONSUMER_SECRET=<pesapal-consumer-secret>
   supabase secrets set PESAPAL_ENV=sandbox
   supabase secrets set PESAPAL_IPN_ID=<registered-pesapal-ipn-id>
   supabase secrets set APP_URL=https://your-school-site.example
   supabase secrets set APP_ORIGIN=https://your-school-site.example
   ```

   `SUPABASE_URL` is provided automatically to Supabase Edge Functions. Keep Pesapal credentials in Supabase secrets only.
6. Register `https://<project-ref>.supabase.co/functions/v1/pesapal-ipn` with Pesapal as a **GET** IPN URL in the same environment, then set the returned IPN ID as `PESAPAL_IPN_ID`. Register a separate IPN for sandbox and live.
7. In `js/backend-config.js`, set the project URL and the public anon/publishable key. Never put service-role keys or payment-provider credentials in this file.
8. Deploy the functions:

   ```text
   supabase functions deploy submit-admission
   supabase functions deploy submit-contact
   supabase functions deploy create-fee-payment
   supabase functions deploy pesapal-ipn
   supabase functions deploy register-teacher
   ```

9. Serve the site over HTTP(S), not `file://`, and set `APP_URL`/`APP_ORIGIN` to its exact public origin.

   For this GitHub Pages deployment, set `APP_ORIGIN` to `https://collinesoffic021-coder.github.io` (no trailing slash and no `/collm-primary` path). Set `APP_URL` to `https://collinesoffic021-coder.github.io/collm-primary/`; the teacher invitation redirect uses this base path. Add `https://collinesoffic021-coder.github.io/collm-primary/teacher.html` to Supabase Auth's allowed redirect URLs.

## Parent and student accounts

1. Parents register and sign in through `login.html`. Public registration always creates a parent account; it never grants administrator access.
2. The school administrator signs in through `admin.html`. First, create the account through `login.html`, then use the Supabase SQL Editor to grant its administrator role, replacing the email:

   ```sql
   insert into public.school_admins (user_id)
   select id from auth.users
   where lower(email) = lower('admin@example.com')
   on conflict do nothing;
   ```

   Only a trusted project owner should run this bootstrap query. Do not expose admin-role changes through public signup. Once granted, the account is recognized as an administrator in both the navigation and `students.html`.
3. Sign in through `admin.html` and open the Admin Portal. Enroll each confirmed student there; the database generates their STU code. An admission application is not automatically an enrolled student.
4. Parents create accounts on `login.html`. Supabase creates a PAR code for each account. After sign-in, a parent enters each child's STU code to request access. An administrator approves or rejects every request independently. Both parents can link to the same student, and one parent can link to multiple students across classes.
5. The public `classes.html` roster shows only a student's first name and last initial with their class. Student codes, full names, fee invoices and other private details are not public. Knowing an STU code alone never grants access.
6. To show an invoice in a student's parent portal, associate it with the enrolled student in the trusted Supabase SQL Editor. For example:

   ```sql
   update public.invoices
   set student_id = (
     select id from public.student_profiles where student_code = 'STUABCDE'
   )
   where invoice_number = 'INV-2026-001';
   ```

   Continue to use school-confirmed fee amounts and guardian email addresses. Invoices without a `student_id` are not shown in student accounts. Existing invoice/payment checkout remains available through the Fees page.

## Bursar fee application

The separate web application lives in `bursar/` and can be deployed as its own static site for use on the bursar's desktop. The Fees page links to it; set `bursarAppUrl` in `js/backend-config.js` to its deployed URL when it is hosted separately. Keep the Supabase URL and public anon/publishable key in `bursar/backend-config.js` synchronized with `js/backend-config.js`, and set `schoolPortalUrl` to the main school's Fees page. These are public client values; never put service-role keys in either config file.

Apply the new migration with `supabase db push`. To authorize a bursar, first create the account in Supabase Auth, then have the trusted project owner grant the role:

```sql
insert into public.school_bursars (user_id)
select id from auth.users
where lower(email) = lower('bursar@example.com')
on conflict do nothing;
```

School administrators can also sign in to the bursar app. The bursar selects a class, academic year and term, sets class-default fee items, and adds individual student charges or waivers. A fee schedule is created for each active student in that class; newly enrolled students receive matching schedules automatically. Parents see only their approved student's fee breakdown in a category bar chart in the student portal. The bursar app edits fee structures; existing invoice checkout and payment confirmation remain separate.

## Teacher accounts and assessments

1. In Supabase Authentication settings, enable email invitations and add the exact teacher portal URL (for example `https://your-school-site.example/teacher.html`) to the allowed redirect URLs. The invitation email takes each teacher to `teacher.html` to set a password; staff IDs identify accounts and are not passwords.
2. Sign in as the head administrator and open `staff.html`. Register a teacher with their name, email and WhatsApp number in international E.164 format, and confirm their consent to receive the staff ID. The database creates a `CLAxxxxx` code for a class teacher or `TARxxxxx` code for a subject teacher. The code and delivery status are visible in administrator tools; the public staff directory never exposes codes, phone numbers or email addresses.
3. Configure an approved Meta WhatsApp Cloud API message template with one body placeholder for the staff ID, then set the Edge Function secrets:

   ```text
   supabase secrets set WHATSAPP_ACCESS_TOKEN=<meta-access-token>
   supabase secrets set WHATSAPP_PHONE_NUMBER_ID=<meta-phone-number-id>
   supabase secrets set WHATSAPP_TEMPLATE_NAME=<approved-template-name>
   supabase secrets set WHATSAPP_TEMPLATE_LANGUAGE=<template-language-code>
   supabase secrets set WHATSAPP_GRAPH_API_VERSION=<supported-version-such-as-vNN.0>
   ```

   Keep the Meta token in Supabase secrets only. If WhatsApp delivery is not configured or fails, the administrator can still view and provide the staff ID manually; delivery status is saved with the teacher record. Resend only after checking whether a previous message was delivered.
4. A class teacher is assigned to exactly one class and can add students to that class, mark them inactive, and enter or edit marks for that class. Only the head administrator can transfer students between classes; fee schedules are managed by administrators and authorized bursars in the separate bursar application. A subject teacher can enter or edit marks only for their assigned class/subject combinations and has no fee or roster-management permissions. Active teachers and administrators can publish, edit and delete News & Events updates.
5. Teachers sign in at `teacher.html`. Assessment records include a date, subject, name, score and maximum score. Parent dashboards show the linked student's normalized percentage trend by subject: green for improvement, red for decline and neutral when unchanged or there is not enough history. A student's STU code is an identifier, not a way to bypass the parent's sign-in and administrator-approved link.

## Prepare fee invoices

The school must confirm the actual fee amounts and create an invoice for each learner in the Supabase dashboard or another authenticated administrative tool. Do not publish fee amounts or create invoices using unverified information. Insert an invoice with its invoice number, learner name, guardian email, amount due in whole UGX, optional due date, and the enrolled student's `student_id` so approved parents can see it. The public website has no unauthenticated direct read access to invoice records.

Do not expose admissions, messages, invoices, or payment records through public database policies. Configure an edge-level rate limit or CAPTCHA for public form submissions before launch.

## Local development

Serve the site with a local HTTP server and configure the local Supabase URL and public anon key in `js/backend-config.js`. Set the Edge Function `APP_ORIGIN` to that server's exact origin. Use Pesapal sandbox credentials and a sandbox IPN ID before testing payment completion.

## Testing-only demo data

The optional `supabase/demo-seed.sql` script creates clearly labeled sample students, parent links, test invoices, assessment results and news posts. It is not an automatic migration; run it only against a disposable testing project after applying the regular migrations.

1. In Supabase Auth settings, turn off email confirmation only for the test project. Do not use fake demo accounts on a live project.
2. Create accounts through `login.html` with passwords you choose and these emails: `demo.admin@example.com`, `demo.parent1@example.com`, `demo.parent2@example.com`, `demo.parent3@example.com`, and `demo.teacher@example.com`.
3. Run `supabase/demo-seed.sql` in the Supabase SQL Editor. It grants the demo admin role only to `demo.admin@example.com`; parent links and invoices are added only for accounts that exist. The demo teacher profile and assessments are added only after the teacher account exists.
4. The one sample gallery image is an illustration in `demo-images/school-event.svg`, not a photograph. Its local URL works only when testing through `http://localhost:5500`.
5. These invoice amounts are fictitious and must never be paid. Remove all demo accounts and rows before using the project for real school information. Turn email confirmation back on before launch.

Before production, use only school-confirmed fee records and contact details, configure Pesapal live credentials and a live IPN, and test the complete checkout and IPN lifecycle with low-value transactions. Transactions classified as `overpaid` require manual reconciliation with Pesapal and the school. Pesapal Uganda advertises MTN MoMo, Airtel Money and bank cards for online payments; confirm enabled payment methods and settlement details directly with Pesapal for the school's merchant account.
