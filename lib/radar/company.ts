import { COMPANY_FEEDS, type CompanyFeed } from "@/lib/radar/sources";
import { cleanUrl } from "@/lib/sources/canonical";
import { fetchRss } from "@/lib/sources/fetchers/rss";
import { mapLimit } from "@/lib/sources/http";
import { createAdminClient } from "@/lib/supabase-admin";

export interface RadarCompany {
  id: number;
  slug: string;
  name: string;
}

interface CompanyUpdateRow {
  company_id: number;
  kind: CompanyFeed["kind"];
  title: string;
  url: string;
  summary: string | null;
  published_at: string;
  source_feed_url: string;
}

function officialArticle(input: string, articleBase: string): URL | null {
  const cleaned = cleanUrl(input);
  if (!cleaned) return null;

  const article = new URL(cleaned);
  const allowed = new URL(articleBase);
  if (article.username || article.password || article.port) return null;
  article.protocol = "https:";
  if (article.origin !== allowed.origin || !article.pathname.startsWith(allowed.pathname)) return null;
  if (article.pathname === allowed.pathname && !article.hash) return null;

  article.searchParams.sort();
  return article;
}

export async function collectCompanyUpdates(company: RadarCompany, now = new Date()) {
  const feeds = COMPANY_FEEDS.get(company.slug) ?? [];
  const outcomes = await mapLimit(feeds, 3, async (feed) => {
    const { items } = await fetchRss({
      id: `radar:${company.slug}`,
      name: company.name,
      kind: "rss",
      url: feed.url,
      category: "official",
      topics: [],
      quality: 1,
    }, {}, { redirect: "error", preserveFutureDates: true });

    return items.flatMap((item): CompanyUpdateRow[] => {
      if (!item.publishedAt || Date.parse(item.publishedAt) > now.getTime()) return [];
      const article = officialArticle(item.url, feed.articleBase);
      if (!article) return [];

      const kind = feed.changelogPath && article.pathname.startsWith(feed.changelogPath) ? "shipped" : feed.kind;
      return [{
        company_id: company.id,
        kind,
        title: item.title,
        url: article.href,
        summary: item.description || null,
        published_at: item.publishedAt,
        source_feed_url: feed.url,
      }];
    });
  });

  const updates = new Map<string, CompanyUpdateRow>();
  const failed: { feed: string; error: string }[] = [];
  for (const outcome of outcomes) {
    if (outcome.error) failed.push({ feed: outcome.item.url, error: outcome.error });
    for (const update of outcome.result ?? []) {
      const previous = updates.get(update.url);
      if (!previous || (previous.kind === "wrote" && update.kind === "shipped")) {
        updates.set(update.url, update);
      }
    }
  }
  return { updates: [...updates.values()], failed, feedsChecked: feeds.length };
}

export async function refreshCompanyUpdates(company: RadarCompany) {
  const { updates, failed, feedsChecked } = await collectCompanyUpdates(company);
  if (updates.length === 0) return { inserted: 0, failed, feedsChecked };

  const { data, error } = await createAdminClient()
    .from("company_updates")
    .upsert(updates, { onConflict: "url", ignoreDuplicates: true })
    .select("id");
  if (error) throw new Error(`Could not store ${company.slug} company updates: ${error.message}`);

  return { inserted: data.length, failed, feedsChecked };
}
