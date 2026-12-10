-- Keep old rows for history, but only expose updates ingested from a known feed.
alter table public.company_updates add column if not exists source_feed_url text;

create index if not exists company_updates_feed_lookup_idx
  on public.company_updates (company_id, published_at desc, id desc)
  where source_feed_url is not null;

drop policy if exists "Anyone can read company updates" on public.company_updates;
create policy "Anyone can read company updates" on public.company_updates
  for select using (source_feed_url is not null);

-- Both seed migrations added Supabase. Keep existing follows attached to
-- the canonical company so its updates reach those readers too.
insert into public.user_companies (user_id, company_id, followed_at)
select follow.user_id, canonical.id, follow.followed_at
  from public.user_companies follow
  join public.companies duplicate on duplicate.id = follow.company_id and duplicate.slug = 'supabase-1'
  join public.companies canonical on canonical.slug = 'supabase'
on conflict (user_id, company_id) do nothing;

delete from public.user_companies follow
using public.companies duplicate
where follow.company_id = duplicate.id and duplicate.slug = 'supabase-1'
  and exists (select 1 from public.companies where slug = 'supabase');

update public.companies set verified = false where slug = 'supabase-1';
