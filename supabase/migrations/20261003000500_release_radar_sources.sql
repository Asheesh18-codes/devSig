-- Old rows have no registry provenance. Only verified releases are readable.
alter table public.package_releases add column if not exists source_url text;

create index if not exists package_releases_verified_lookup_idx
    on public.package_releases (ecosystem, name, published_at desc)
    where source_url is not null;

drop policy if exists "Anyone can read package releases" on public.package_releases;
create policy "Anyone can read package releases" on public.package_releases
    for select using (source_url is not null);
