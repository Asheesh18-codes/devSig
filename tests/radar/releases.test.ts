import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { packInventory } from "@/lib/guard/pack";
import type { Dependency } from "@/lib/guard/types";
import { assembleReleaseRadar } from "@/lib/modules/radar";
import { loadWatchedPackages } from "@/lib/radar/dependencies";
import { fetchPackageReleases, refreshPackageReleases } from "@/lib/radar/releases";

const now = new Date("2026-12-10T09:00:00Z");
const published = "2026-12-08T09:00:00.000Z";
const database = "https://test.supabase.co";
const pkg = { ecosystem: "npm", name: "@tools/runner", installed: "1.0.0" } as const;
const registry = "https://registry.npmjs.org/%40tools%2Frunner";
const repoPage = "https://github.com/example/tools/releases/tag/";

function requestUrl(input: RequestInfo | URL): URL {
  return new URL(input instanceof Request ? input.url : input);
}

function dependency(overrides: Partial<Dependency> = {}): Dependency {
  return { ecosystem: pkg.ecosystem, name: pkg.name, version: pkg.installed, direct: true, pinned: true, scope: "runtime", ...overrides };
}

const inventory = (...dependencies: Dependency[]) =>
  packInventory({ dependencies, method: "lockfiles", manifests: [], notes: [] });

function configureSupabase(t: TestContext) {
  mockEnv(t, "NEXT_PUBLIC_SUPABASE_URL", database);
  mockEnv(t, "SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key");
}

function mockEnv(t: TestContext, key: string, value?: string) {
  const original = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });
}

function githubRelease(tag_name: string, overrides: object = {}) {
  return { tag_name, html_url: repoPage + tag_name, body: "Fixed runner startup.", published_at: published, draft: false, prerelease: false, ...overrides };
}

test("ingestion cross-checks npm versions against package-specific published notes", async (t) => {
  mockEnv(t, "GITHUB_TOKEN");
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = requestUrl(input);
    assert.equal(options?.redirect, "error");
    if (url.href === registry) {
      assert.equal(new Headers(options?.headers).has("authorization"), false);
      return Response.json({
        repository: { url: "example/tools", directory: "packages/runner" },
        versions: { "1.0.0": {}, "1.0.1": {}, "1.1.0": {}, "1.2.0": {}, "2.0.0": {}, "3.0.0": { deprecated: "Withdrawn" }, "4.0.0-rc.1": {} },
        time: Object.fromEntries(["1.0.0", "1.0.1", "1.1.0", "1.2.0", "2.0.0", "3.0.0", "4.0.0-rc.1"].map((version) => [version, published])),
      });
    }
    assert.equal(url.origin + url.pathname, "https://api.github.com/repos/example/tools/releases");
    return Response.json([
      githubRelease("v1.0.1"),
      githubRelease("@tools/runner@1.0.0"),
      githubRelease("@tools/runner@1.1.0", { body: "" }),
      githubRelease("@tools/runner@1.2.0", { html_url: "https://github.com.example.test/fake" }),
      githubRelease("@tools/runner@2.0.0", { body: "## Breaking changes\n\nRemoved `legacyMode`." }),
      githubRelease("@tools/runner@3.0.0"),
      githubRelease("@tools/runner@4.0.0-rc.1"),
      githubRelease("@tools/runner@99.0.0"),
    ]);
  });
  const releases = await fetchPackageReleases(pkg, now);
  assert.deepEqual(releases, [{
    ecosystem: "npm", name: pkg.name, version: "2.0.0", release_notes_md: "## Breaking changes\n\nRemoved `legacyMode`.",
    breaking_changes: true, url: repoPage + "@tools/runner@2.0.0", source_url: registry, published_at: published,
  }]);
});

test("PyPI and crates.io ignore yanked versions and only save registry-backed notes", async (t) => {
  mockEnv(t, "GITHUB_TOKEN");
  const writes: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = requestUrl(input);
    if (url.origin === "https://pypi.org") {
      return Response.json({ info: { project_urls: { "Source Code": "https://github.com/example/tools" } }, releases: {
        "2.0.0": [{ upload_time_iso_8601: published, yanked: false }],
        "3.0.0": [{ upload_time_iso_8601: published, yanked: true }],
      } });
    }
    if (url.origin === "https://crates.io") {
      return Response.json({ crate: { repository: "https://github.com/example/tools" }, versions: [
        { num: "2.0.0", created_at: published, yanked: false },
        { num: "3.0.0", created_at: published, yanked: true },
      ] });
    }
    if (url.origin === database) {
      assert.equal(url.pathname, "/rest/v1/package_releases");
      assert.equal(url.searchParams.get("on_conflict"), "ecosystem,name,version");
      assert.match(new Headers(options?.headers).get("prefer") ?? "", /resolution=merge-duplicates/);
      writes.push(...JSON.parse(String(options?.body)));
      return new Response(null, { status: 201 });
    }
    assert.equal(url.origin, "https://api.github.com");
    return Response.json([githubRelease("v2.0.0"), githubRelease("v3.0.0")]);
  });
  configureSupabase(t);
  for (const ecosystem of ["PyPI", "crates.io"] as const) {
    assert.equal(await refreshPackageReleases({ ecosystem, name: "tools", installed: "1.0.0" }, now), 1);
  }
  assert.deepEqual(writes.map((entry) => (entry as { version: string }).version), ["2.0.0", "2.0.0"]);
});

test("an authenticated GitHub lookup skips repositories that are not public", async (t) => {
  mockEnv(t, "GITHUB_TOKEN", "test-token");
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = requestUrl(input);
    const auth = new Headers(options?.headers).get("authorization");
    if (url.href === registry) {
      assert.equal(auth, null);
      return Response.json({ repository: "github:example/tools", time: { "2.0.0": published }, versions: { "2.0.0": {} } });
    }
    assert.equal(url.href, "https://api.github.com/repos/example/tools");
    assert.equal(auth, "Bearer test-token");
    return Response.json({ visibility: "private" });
  });
  assert.deepEqual(await fetchPackageReleases(pkg, now), []);
});

test("refresh gathers only supported direct pins from active readers' watched repositories", async (t) => {
  configureSupabase(t);
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = requestUrl(input);
    assert.equal(url.origin, database);
    if (url.pathname.endsWith("/subscriptions")) {
      assert.equal(url.searchParams.get("is_active"), "eq.true");
      assert.equal(url.searchParams.get("module"), "eq.release_radar");
      return Response.json([{ user_id: "a" }, { user_id: "b" }]);
    }
    assert.equal(url.pathname, "/rest/v1/repositories");
    assert.equal(url.searchParams.get("watching"), "eq.true");
    assert.equal(url.searchParams.get("user_id"), "in.(a,b)");
    return Response.json([
      { inventory: inventory(dependency({ version: "2.0.0" }), dependency({ name: "transitive", direct: false })) },
      { inventory: inventory(dependency(), dependency({ ecosystem: "PyPI", name: "Some_Project.Name" }), dependency({ name: "range", pinned: false })) },
    ]);
  });
  assert.deepEqual(await loadWatchedPackages(), [pkg, { ecosystem: "PyPI", name: "some-project-name", installed: "1.0.0" }]);
});

test("composition filters by this reader's dependencies, cadence, provenance and delivery history", async (t) => {
  configureSupabase(t);
  const release = { ecosystem: "npm", name: pkg.name, version: "2.0.0", release_notes_md: "Fixed startup.",
    source_url: registry, published_at: published, breaking_changes: false };
  const urlFor = (id: number) => repoPage + `v${id}`;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = requestUrl(input);
    assert.equal(url.origin, database);
    if (url.pathname.endsWith("/repositories")) {
      assert.equal(url.searchParams.get("user_id"), "in.(reader)");
      assert.equal(url.searchParams.get("watching"), "eq.true");
      return Response.json([{ inventory: inventory(dependency()) }]);
    }
    if (url.pathname.endsWith("/delivery_items")) {
      assert.equal(url.searchParams.get("user_id"), "eq.reader");
      assert.equal(url.searchParams.get("item_type"), "eq.release");
      return Response.json([{ ref: "2", canonical_url: null }, { ref: "100", canonical_url: urlFor(3) }]);
    }
    assert.equal(url.pathname, "/rest/v1/package_releases");
    assert.equal(url.searchParams.get("ecosystem"), "eq.npm");
    assert.equal(url.searchParams.get("name"), `in.(${pkg.name})`);
    assert.equal(url.searchParams.get("source_url"), "not.is.null");
    assert.deepEqual(url.searchParams.getAll("published_at"), ["gte.2026-12-02T09:00:00.000Z", `lte.${now.toISOString()}`]);
    return Response.json([
      { ...release, id: 1, url: urlFor(1), version: "1.1.0" },
      { ...release, id: 2, url: urlFor(2) }, { ...release, id: 3, url: urlFor(3) },
      { ...release, id: 4, url: urlFor(4), name: "another-readers-package" },
      { ...release, id: 5, url: urlFor(5), ecosystem: "PyPI" },
      { ...release, id: 6, url: urlFor(6), source_url: null },
      { ...release, id: 7, url: urlFor(7), version: pkg.installed },
      { ...release, id: 8, url: urlFor(8), breaking_changes: true, published_at: "2026-12-07T09:00:00.000Z",
        release_notes_md: "## Breaking changes\n\n- Removed `legacy_mode`." },
    ]);
  });
  const issue = await assembleReleaseRadar({ user_id: "reader" }, 8, now);
  assert.deepEqual(issue.seen.map(({ ref }) => ref), ["8", "1"]);
  const [section] = issue.sections;
  assert.equal(section.type, "release_radar");
  if (section.type === "release_radar") assert.equal(section.releases[0].notes, "Breaking changes Removed legacy_mode.");
});
