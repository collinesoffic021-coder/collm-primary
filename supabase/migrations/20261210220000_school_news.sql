create table public.school_news (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 2 and 160),
  story text not null default '' check (char_length(story) <= 4000),
  event_date date,
  image_url text check (image_url is null or char_length(image_url) <= 2048),
  published boolean not null default true,
  published_by uuid references auth.users(id) on delete set null,
  published_at timestamptz not null default now()
);

create index school_news_published_idx
  on public.school_news (published, published_at desc);

alter table public.school_news enable row level security;

create policy "Anyone can read published school news"
  on public.school_news for select
  to anon, authenticated
  using (published);

create policy "Admins can publish school news"
  on public.school_news for insert
  to authenticated
  with check (public.is_school_admin() and published_by = auth.uid());

create policy "Admins can update school news"
  on public.school_news for update
  to authenticated
  using (public.is_school_admin())
  with check (public.is_school_admin());

create policy "Admins can delete school news"
  on public.school_news for delete
  to authenticated
  using (public.is_school_admin());

grant select on table public.school_news to anon, authenticated;
grant insert, update, delete on table public.school_news to authenticated;

insert into storage.buckets (id, name, public)
values ('school-news', 'school-news', true)
on conflict (id) do update set public = true, name = excluded.name;

create policy "Anyone can view school news photos"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'school-news');

create policy "Admins can upload school news photos"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'school-news'
    and public.is_school_admin()
  );
