import { createAdminClient, selectAll } from "@/lib/supabase-admin";
import type { ComposeProfile } from "@/lib/delivery/compose";
import type { CompanySection, CompanyUpdate, ReleaseSection, ModuleResult } from "@/lib/delivery/issue";
import { loadSeen } from "@/lib/delivery/ledger";
import { compareVersions } from "@/lib/guard/versions";
import { loadWatchedPackages, packageKey, type WatchedPackage } from "@/lib/radar/dependencies";
import { releaseExcerpt, type VerifiedRelease } from "@/lib/radar/releases";

interface CompanyUpdateRow {
  id: number;
  company_id: number;
  kind: CompanyUpdate["kind"];
  title: string;
  url: string;
  summary: string | null;
  company: { name: string };
}

const UPDATES_PER_COMPANY = 3;
const UPDATES_PER_ISSUE = 15;

export async function assembleCompanyRadar(
  profile: Pick<ComposeProfile, "user_id">,
  windowDays: number,
  now = new Date()
): Promise<ModuleResult> {
  const supabase = createAdminClient();

  const { data: userCompanies, error } = await supabase
    .from("user_companies")
    .select("company_id")
    .eq("user_id", profile.user_id);
  if (error) throw new Error(`Could not load company follows: ${error.message}`);

  const companyIds = userCompanies.map(({ company_id }) => company_id);
  if (companyIds.length === 0) return { sections: [], seen: [] };

  const since = new Date(now.getTime() - windowDays * 86_400_000).toISOString();
  const [updates, delivered] = await Promise.all([
    selectAll<CompanyUpdateRow>((from, to) =>
      supabase
        .from("company_updates")
        .select("id, company_id, kind, title, url, summary, company:companies!inner(name)")
        .in("company_id", companyIds)
        .eq("company.verified", true)
        .not("source_feed_url", "is", null)
        .gte("published_at", since)
        .lte("published_at", now.toISOString())
        .order("published_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to)
        .overrideTypes<CompanyUpdateRow[], { merge: false }>()
    ),
    loadSeen(profile.user_id, "update"),
  ]);

  const companies = new Map<number, CompanySection["companies"][number]>();
  const seen: ModuleResult["seen"] = [];
  for (const update of updates) {
    const ref = String(update.id);
    if (delivered.refs.has(ref) || delivered.urls.has(update.url)) continue;
    const company = companies.get(update.company_id) ?? { name: update.company.name, updates: [] };
    if (company.updates.length >= UPDATES_PER_COMPANY) continue;
    company.updates.push({
      kind: update.kind,
      title: update.title,
      url: update.url,
      summary: update.summary ?? undefined,
    });
    companies.set(update.company_id, company);
    seen.push({ module: "company_radar", itemType: "update", ref, canonicalUrl: update.url });
    if (seen.length === UPDATES_PER_ISSUE) break;
  }
  if (seen.length === 0) return { sections: [], seen: [] };

  const section: CompanySection = {
    type: "company_radar",
    module: "company_radar",
    label: "radar",
    title: "Company Radar",
    companies: [...companies.values()],
  };

  return { sections: [section], seen };
}

type ReleaseRow = VerifiedRelease & { id: number };

export function selectReleaseRadar(
  releases: ReleaseRow[],
  packages: WatchedPackage[],
  delivered: Awaited<ReturnType<typeof loadSeen>>
): ModuleResult {
  const installed = new Map(packages.map((pkg) => [packageKey(pkg), pkg.installed]));
  const sorted = releases.slice().sort((a, b) => Number(b.breaking_changes) - Number(a.breaking_changes)
    || Date.parse(b.published_at) - Date.parse(a.published_at) || b.id - a.id);
  const items: ReleaseSection["releases"] = [];
  const seen: ModuleResult["seen"] = [];
  const selectedUrls = new Set<string>();
  for (const release of sorted) {
    const version = installed.get(packageKey(release));
    const ref = String(release.id);
    if (!version || compareVersions(release.version, version) <= 0 || !release.source_url || !release.url
      || delivered.refs.has(ref) || delivered.urls.has(release.url) || selectedUrls.has(release.url)) continue;
    const notes = releaseExcerpt(release.release_notes_md);
    if (!notes) continue;
    items.push({ package: release.name, version: release.version, breaking: release.breaking_changes, notes, url: release.url });
    seen.push({ module: "release_radar", itemType: "release", ref, canonicalUrl: release.url });
    selectedUrls.add(release.url);
    if (items.length === 5) break;
  }
  if (items.length === 0) return { sections: [], seen: [] };

  const section: ReleaseSection = {
    type: "release_radar",
    module: "release_radar",
    label: "releases",
    title: "Release Radar",
    releases: items,
  };

  return { sections: [section], seen };
}

export async function assembleReleaseRadar(
  profile: Pick<ComposeProfile, "user_id">,
  windowDays: number,
  now = new Date()
): Promise<ModuleResult> {
  const packages = await loadWatchedPackages(profile.user_id);
  if (!packages.length) return { sections: [], seen: [] };

  const supabase = createAdminClient();
  const since = new Date(now.getTime() - windowDays * 86_400_000).toISOString();
  const byEcosystem = new Map<WatchedPackage["ecosystem"], string[]>();
  for (const pkg of packages) {
    const names = byEcosystem.get(pkg.ecosystem) ?? [];
    names.push(pkg.name);
    byEcosystem.set(pkg.ecosystem, names);
  }
  const releases: ReleaseRow[] = [];
  for (const [ecosystem, names] of byEcosystem) {
    for (let offset = 0; offset < names.length; offset += 50) {
      releases.push(...await selectAll<ReleaseRow>((from, to) =>
        supabase.from("package_releases")
          .select("id, ecosystem, name, version, breaking_changes, release_notes_md, url, source_url, published_at")
          .eq("ecosystem", ecosystem).in("name", names.slice(offset, offset + 50))
          .not("source_url", "is", null).gte("published_at", since).lte("published_at", now.toISOString())
          .order("id").range(from, to)
      ));
    }
  }
  return selectReleaseRadar(releases, packages, await loadSeen(profile.user_id, "release"));
}
