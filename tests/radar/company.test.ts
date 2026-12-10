import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { assembleCompanyRadar } from "@/lib/modules/radar";
import { collectCompanyUpdates, refreshCompanyUpdates } from "@/lib/radar/company";
import { COMPANY_FEEDS } from "@/lib/radar/sources";

const now = new Date();
const publishedAt = new Date(now.getTime() - 60_000).toISOString();
const database = "https://radar.example.test";
const profile = { user_id: "reader" };

function configureSupabase(t: TestContext) {
  const previous = {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  process.env.NEXT_PUBLIC_SUPABASE_URL = database;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function requestUrl(input: RequestInfo | URL): URL {
  return new URL(input instanceof Request ? input.url : input);
}

function atom(links: { title: string; href: string; published?: string }[]) {
  return new Response(
    `<feed xmlns="http://www.w3.org/2005/Atom">${links.map(({ title, href, published }) =>
      `<entry><title>${title}</title><link href="${href}" />` +
      (published ? `<published>${published}</published>` : "") +
      "<summary><![CDATA[<p>Read the announcement for details.</p>]]></summary></entry>"
    ).join("")}</feed>`
  );
}

test("a mixed official feed yields dated blog and changelog updates with their source URLs", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, options?: RequestInit) => {
    assert.equal(requestUrl(input).href, COMPANY_FEEDS.get("vercel")?.[0].url);
    assert.equal(options?.redirect, "error");
    return atom([
      { title: "A launch", href: "/changelog/launch?utm_source=feed#api", published: publishedAt },
      { title: "The same launch", href: "/changelog/launch#api", published: publishedAt },
      { title: "Engineering update", href: "/blog/new-post", published: publishedAt },
      { title: "Unrelated site", href: "https://vercel.com.example.test/fake", published: publishedAt },
      { title: "Undated", href: "/blog/undated" },
      { title: "Future update", href: "/blog/future", published: new Date(now.getTime() + 86_400_000).toISOString() },
      { title: "Old update", href: "/blog/old", published: new Date(now.getTime() - 20 * 86_400_000).toISOString() },
    ]);
  });

  const report = await collectCompanyUpdates({ id: 1, slug: "vercel", name: "Vercel" }, now);
  assert.deepEqual(report, {
    feedsChecked: 1,
    failed: [],
    updates: [
      {
        company_id: 1, kind: "shipped", title: "A launch", url: "https://vercel.com/changelog/launch#api",
        published_at: publishedAt, source_feed_url: "https://vercel.com/atom", summary: "Read the announcement for details.",
      },
      {
        company_id: 1, kind: "wrote", title: "Engineering update", url: "https://vercel.com/blog/new-post",
        published_at: publishedAt, source_feed_url: "https://vercel.com/atom", summary: "Read the announcement for details.",
      },
    ],
  });
});

test("a hosted release feed accepts only the company's own project links", async (t) => {
  t.mock.method(globalThis, "fetch", async () => atom([
    { title: "Official", href: "https://github.com/anthropics/claude-code/releases/tag/v1", published: publishedAt },
    { title: "Other repository", href: "https://github.com/someone/claude-code/releases/tag/v1", published: publishedAt },
  ]));
  const report = await collectCompanyUpdates({ id: 2, slug: "anthropic", name: "Anthropic" }, now);
  assert.deepEqual(report.updates.map(({ title, kind }) => ({ title, kind })), [{ title: "Official", kind: "shipped" }]);
});

test("a failed feed leaves its sibling's real updates intact and repeated writes are idempotent", async (t) => {
  configureSupabase(t);
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = requestUrl(input);
    if (url.origin === database) {
      assert.equal(url.pathname, "/rest/v1/company_updates");
      assert.equal(url.searchParams.get("on_conflict"), "url");
      assert.match(new Headers(options?.headers).get("prefer") ?? "", /resolution=ignore-duplicates/);
      assert.deepEqual(JSON.parse(String(options?.body)).map(({ source_feed_url }: { source_feed_url: string }) => source_feed_url), [
        "https://supabase.com/rss.xml",
      ]);
      attempts++;
      return Response.json(attempts === 1 ? [{ id: 1 }] : [], { status: 201 });
    }
    if (url.pathname === "/changelog-rss.xml") return new Response(null, { status: 503 });
    assert.equal(url.href, "https://supabase.com/rss.xml");
    return atom([{ title: "A post", href: "/blog/new-post", published: publishedAt }]);
  });

  const company = { id: 3, slug: "supabase", name: "Supabase" };
  const first = await refreshCompanyUpdates(company);
  const repeat = await refreshCompanyUpdates(company);
  assert.equal(first.inserted, 1);
  assert.equal(repeat.inserted, 0);
  assert.equal(first.feedsChecked, 2);
  assert.deepEqual(first.failed, [{ feed: "https://supabase.com/changelog-rss.xml", error: "feed answered 503" }]);
});

test("Company Radar delivers recent unseen feed items for followed companies", async (t) => {
  configureSupabase(t);
  const fresh = "https://vercel.com/changelog/launch";
  const seenUrl = "https://vercel.com/blog/repeated";
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = requestUrl(input);
    assert.equal(url.origin, database);
    if (url.pathname.endsWith("/user_companies")) {
      assert.equal(url.searchParams.get("user_id"), "eq.reader");
      return Response.json([{ company_id: 1 }]);
    }
    if (url.pathname.endsWith("/delivery_items")) {
      assert.equal(url.searchParams.get("item_type"), "eq.update");
      return Response.json([{ ref: "2", canonical_url: null }, { ref: "99", canonical_url: seenUrl }]);
    }
    assert.equal(url.pathname, "/rest/v1/company_updates");
    assert.equal(url.searchParams.get("company_id"), "in.(1)");
    assert.equal(url.searchParams.get("source_feed_url"), "not.is.null");
    assert.equal(url.searchParams.get("company.verified"), "eq.true");
    assert.deepEqual(url.searchParams.getAll("published_at"), [
      "gte." + new Date(now.getTime() - 8 * 86_400_000).toISOString(), "lte." + now.toISOString(),
    ]);
    const row = { company_id: 1, kind: "shipped", title: "A launch", summary: null, company: { name: "Vercel" } };
    return Response.json([{ ...row, id: 2, url: "https://vercel.com/blog/seen" }, { ...row, id: 3, url: seenUrl }, { ...row, id: 4, url: fresh }]);
  });

  const issue = await assembleCompanyRadar(profile, 8, now);
  assert.deepEqual(issue.seen, [{ module: "company_radar", itemType: "update", ref: "4", canonicalUrl: fresh }]);
  const section = issue.sections[0];
  assert.equal(section.type, "company_radar");
  if (section.type !== "company_radar") assert.fail("Company Radar section missing");
  assert.deepEqual(section.companies, [{ name: "Vercel", updates: [{ kind: "shipped", title: "A launch", url: fresh, summary: undefined }] }]);
});
