import { compareVersions } from "@/lib/guard/versions";
import { htmlToText, politeFetch } from "@/lib/sources/http";
import { createAdminClient } from "@/lib/supabase-admin";
import type { ReleaseEcosystem, WatchedPackage } from "./dependencies";

export const RELEASE_LOOKBACK_DAYS = 31;
const DAY_MS = 86_400_000;

interface Repository {
  slug: string;
  nested: boolean;
}

interface RegistryPackage {
  repository: Repository | null;
  versions: [version: string, published: string][];
}

interface NpmPackage {
  repository?: string | { url?: string; directory?: string };
  versions?: Record<string, { deprecated?: string }>;
  time?: Record<string, string>;
}

interface PythonPackage {
  info?: { project_urls?: Record<string, string> | null };
  releases?: Record<string, { upload_time_iso_8601: string; yanked: boolean }[]>;
}

interface CratePackage {
  crate?: { repository?: string };
  versions?: { num: string; created_at: string; yanked: boolean }[];
}

interface GitHubRelease {
  tag_name: string;
  html_url: string;
  body: string | null;
  published_at: string | null;
  draft: boolean;
  prerelease: boolean;
}

export interface VerifiedRelease {
  ecosystem: ReleaseEcosystem;
  name: string;
  version: string;
  release_notes_md: string;
  breaking_changes: boolean;
  url: string;
  source_url: string;
  published_at: string;
}

function githubRepository(value?: string, nested = false): Repository | null {
  const match = value?.trim().match(
    /^(?:(?:git\+)?(?:https?:\/\/|git:\/\/|ssh:\/\/git@)github\.com\/|git@github\.com:|github:)([\w-]+)\/([\w.-]+?)(?:\.git)?(\/[^?#]*)?(?:[?#].*)?$/i
  );
  if (!match || match[2] === "." || match[2] === "..") return null;
  return { slug: `${match[1]}/${match[2]}`, nested: nested || /^\/tree\//.test(match[3] ?? "") };
}

function npmRepository(value?: string, nested = false): Repository | null {
  // npm also accepts owner/repo as GitHub shorthand in package.json.
  const normalized = value && /^[\w-]+\/[\w.-]+$/.test(value) ? `github:${value}` : value;
  return githubRepository(normalized, nested);
}

const registryUrl = ({ ecosystem, name }: WatchedPackage) => {
  const path = encodeURIComponent(name);
  switch (ecosystem) {
    case "npm": return `https://registry.npmjs.org/${path}`;
    case "PyPI": return `https://pypi.org/pypi/${path}/json`;
    case "crates.io": return `https://crates.io/api/v1/crates/${path}`;
  }
};

async function getJson<T>(url: string, headers?: Record<string, string>): Promise<{ data: T; more: boolean } | null> {
  const response = await politeFetch(url, { accept: "application/json", headers, timeoutMs: 7_000, redirect: "error" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${response.status}`);
  return { data: await response.json() as T, more: /rel="next"/.test(response.headers.get("link") ?? "") };
}

async function registryPackage(ecosystem: ReleaseEcosystem, url: string): Promise<RegistryPackage | null> {
  if (ecosystem === "npm") {
    const pkg = (await getJson<NpmPackage>(url))?.data;
    if (!pkg) return null;
    const repo = pkg.repository;
    return {
      repository: typeof repo === "string" ? npmRepository(repo) : npmRepository(repo?.url, Boolean(repo?.directory)),
      versions: Object.entries(pkg.time ?? {}).filter(([version]) => pkg.versions?.[version] && !pkg.versions[version].deprecated),
    };
  }
  if (ecosystem === "PyPI") {
    const pkg = (await getJson<PythonPackage>(url))?.data;
    if (!pkg) return null;
    const projectUrls = Object.entries(pkg.info?.project_urls ?? {});
    const repository = projectUrls
      .filter(([label]) => /^(?:source|source\s*code|repository|code(?:\s*repository)?|github)$/i.test(label))
      .map(([, value]) => githubRepository(value))
      .find((repo) => repo !== null) ?? null;
    const versions: RegistryPackage["versions"] = [];
    for (const [version, files] of Object.entries(pkg.releases ?? {})) {
      const dates = files.filter((file) => !file.yanked).map((file) => file.upload_time_iso_8601).sort();
      if (dates[0]) versions.push([version, dates[0]]);
    }
    return { repository, versions };
  }

  const pkg = (await getJson<CratePackage>(`${url}?include=versions`))?.data;
  if (!pkg) return null;
  return {
    repository: githubRepository(pkg.crate?.repository),
    versions: (pkg.versions ?? []).filter((version) => !version.yanked).map(({ num, created_at }) => [num, created_at]),
  };
}

function versionTags(pkg: WatchedPackage, repo: Repository, version: string): string[] {
  const baseName = pkg.name.split("/").pop()!;
  const repoName = repo.slug.split("/")[1].toLowerCase().replace(/\.js$/, "");
  const tags = [`${pkg.name}@${version}`, `${pkg.name}-v${version}`, `${pkg.name}-${version}`];
  // Workspace packages must have package-specific tags unless they are the main project.
  if (!repo.nested || baseName === repoName) tags.push(version, `v${version}`);
  return tags;
}

function releasePage(url: string, repo: Repository): boolean {
  const prefix = `/${repo.slug.toLowerCase()}/releases/tag/`;
  try {
    const link = new URL(url);
    return link.origin === "https://github.com" && !link.username && !link.password
      && link.pathname.toLowerCase().startsWith(prefix) && link.pathname.length > prefix.length;
  } catch {
    return false;
  }
}

export function releaseExcerpt(markdown: string): string {
  return htmlToText(markdown
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+)/gm, "")
    .replace(/!?\[([^\]]*)\]\([^\n)]*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*|`([^`]+)`/g, (_, bold, code) => bold ?? code), 420);
}

function hasBreakingChanges(notes: string): boolean {
  return /^\s*(?:#{1,6}\s+|[-*+]\s+)?\**breaking(?:[ -]changes?)?\**(?:\s*[:!]\s*|\s*$)/im.test(notes);
}

export async function fetchPackageReleases(pkg: WatchedPackage, now = new Date()): Promise<VerifiedRelease[]> {
  const sourceUrl = registryUrl(pkg);
  const metadata = await registryPackage(pkg.ecosystem, sourceUrl);
  if (!metadata?.repository) return [];
  const repo = metadata.repository;
  const until = now.getTime();
  const since = until - RELEASE_LOOKBACK_DAYS * DAY_MS;
  const tagVersions = new Map<string, string>();
  for (const [version, published] of metadata.versions) {
    const time = Date.parse(published);
    const stable = pkg.ecosystem === "PyPI"
      ? /^\d+(?:\.\d+)*(?:\.post\d+)?$/.test(version)
      : /^\d+\.\d+\.\d+(?:\+[\w.-]+)?$/.test(version);
    if (!(time >= since && time <= until) || !stable || compareVersions(version, pkg.installed) <= 0) continue;
    for (const tag of versionTags(pkg, repo, version)) tagVersions.set(tag, version);
  }
  if (!tagVersions.size) return [];

  const api = `https://api.github.com/repos/${repo.slug}`;
  const token = process.env.GITHUB_TOKEN;
  const headers: Record<string, string> = { accept: "application/vnd.github+json" };
  if (token) {
    headers.authorization = `Bearer ${token}`;
    const repository = (await getJson<{ visibility: string }>(api, headers))?.data;
    if (repository?.visibility !== "public") return [];
  }

  const found = new Map<string, VerifiedRelease>();
  for (let page = 1; page <= 3; page++) {
    const result = await getJson<GitHubRelease[]>(`${api}/releases?per_page=100&page=${page}`, headers);
    if (!result) break;
    for (const release of result.data) {
      const version = tagVersions.get(release.tag_name);
      const notes = release.body?.trim();
      const published = Date.parse(release.published_at ?? "");
      if (!version || found.has(version) || release.draft || release.prerelease || !notes || !releaseExcerpt(notes)
        || !(published >= since && published <= until) || !releasePage(release.html_url, repo)) continue;
      found.set(version, {
        ecosystem: pkg.ecosystem,
        name: pkg.name,
        version,
        release_notes_md: notes,
        breaking_changes: hasBreakingChanges(notes),
        url: release.html_url,
        source_url: sourceUrl,
        published_at: new Date(published).toISOString(),
      });
    }
    if (!result.more || [...tagVersions.values()].every((version) => found.has(version))) break;
  }
  return [...found.values()];
}

export async function refreshPackageReleases(pkg: WatchedPackage, now: Date): Promise<number> {
  const releases = await fetchPackageReleases(pkg, now);
  if (releases.length === 0) return 0;
  const { error } = await createAdminClient().from("package_releases")
    .upsert(releases, { onConflict: "ecosystem,name,version" });
  if (error) throw new Error(`Could not save release notes: ${error.message}`);
  return releases.length;
}
