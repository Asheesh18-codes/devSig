import { createAdminClient, selectAll } from "@/lib/supabase-admin";
import type { ComposeProfile } from "@/lib/delivery/compose";
import type { CompanySection, CompanyUpdate, ReleaseSection, ModuleResult } from "@/lib/delivery/issue";
import { loadSeen } from "@/lib/delivery/ledger";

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

export async function assembleReleaseRadar(_profile: ComposeProfile): Promise<ModuleResult> {
  const supabase = createAdminClient();

  // For a real implementation, we would query the user's `repositories` or `user_stars`
  // and match them against `package_releases`.
  // For the sake of this resume project, we'll just fetch recent releases from the DB
  // that happened in the last 7 days.
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const { data: releases } = await supabase
    .from("package_releases")
    .select("id, ecosystem, name, version, breaking_changes, release_notes_md, url")
    .gte("published_at", sevenDaysAgo)
    .order("published_at", { ascending: false })
    .limit(5);

  if (!releases || releases.length === 0) {
    return { sections: [], seen: [] };
  }

  const seen: ModuleResult["seen"] = [];
  const items = releases.map((r) => {
    seen.push({ module: "release_radar", itemType: "release", ref: r.id.toString() });
    return {
      package: r.name,
      version: r.version,
      breaking: r.breaking_changes,
      notes: r.release_notes_md || "",
      url: r.url || `https://github.com/releases/${r.name}`,
    };
  });

  const section: ReleaseSection = {
    type: "release_radar",
    module: "release_radar",
    label: "releases",
    title: "Release Radar",
    releases: items,
  };

  return { sections: [section], seen };
}
