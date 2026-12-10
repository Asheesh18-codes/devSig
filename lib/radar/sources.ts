export interface CompanyFeed {
  url: string;
  articleBase: string;
  kind: "shipped" | "wrote";
  /** Some publishers include their changelog in the main blog feed. */
  changelogPath?: string;
}

function blog(url: string, articleBase = new URL("/", url).href, changelogPath?: string): CompanyFeed {
  return { url, articleBase, kind: "wrote", changelogPath };
}

function changelog(url: string, articleBase: string): CompanyFeed {
  return { url, articleBase, kind: "shipped" };
}

function releases(repository: string): CompanyFeed {
  const base = `https://github.com/${repository}/releases`;
  return changelog(`${base}.atom`, `${base}/tag/`);
}

// Curated publisher feeds keyed by the company slugs in Supabase. For hosted
// publications, scope article links to the publisher's path or repository.
export const COMPANY_FEEDS: ReadonlyMap<string, readonly CompanyFeed[]> = new Map([
  ["airbnb", [blog("https://medium.com/feed/airbnb-engineering", "https://medium.com/airbnb-engineering/")]],
  ["anthropic", [releases("anthropics/claude-code")]],
  ["apollographql", [
    blog("https://www.apollographql.com/blog/rss.xml", "https://www.apollographql.com/blog/"),
    releases("apollographql/apollo-client"),
  ]],
  ["auth0", [blog("https://auth0.com/blog/rss.xml", "https://auth0.com/blog/")]],
  ["aws", [
    blog("https://aws.amazon.com/blogs/aws/feed/", "https://aws.amazon.com/blogs/aws/"),
    changelog("https://aws.amazon.com/about-aws/whats-new/recent/feed/", "https://aws.amazon.com/about-aws/whats-new/"),
  ]],
  ["clerk", [
    blog("https://clerk.com/blog/atom.xml", "https://clerk.com/blog/"),
    changelog("https://clerk.com/changelog/atom.xml", "https://clerk.com/changelog/"),
  ]],
  ["cloudflare", [
    blog("https://blog.cloudflare.com/rss/"),
    changelog("https://developers.cloudflare.com/changelog/rss/index.xml", "https://developers.cloudflare.com/changelog/post/"),
  ]],
  ["databricks", [blog("https://www.databricks.com/feed", "https://www.databricks.com/blog/")]],
  ["discord", [blog("https://discord.com/blog/rss.xml", "https://discord.com/blog/")]],
  ["docker", [blog("https://www.docker.com/feed/", "https://www.docker.com/blog/")]],
  ["figma", [blog("https://www.figma.com/blog/feed/atom.xml", "https://www.figma.com/blog/")]],
  ["fly", [blog("https://fly.io/blog/feed.xml", "https://fly.io/blog/")]],
  ["github", [
    blog("https://blog.github.com/feed/", "https://blog.github.com/", "/changelog/"),
    changelog("https://blog.github.com/changelog/feed/", "https://blog.github.com/changelog/"),
  ]],
  ["gitlab", [
    blog("https://about.gitlab.com/atom.xml", "https://about.gitlab.com/blog/"),
    changelog("https://docs.gitlab.com/releases/releases.xml", "https://docs.gitlab.com/releases/"),
  ]],
  ["google", [
    blog("https://cloudblog.withgoogle.com/rss/", "https://cloud.google.com/blog/"),
    blog("https://blog.google/innovation-and-ai/technology/ai/rss/"),
  ]],
  ["hashicorp", [blog("https://www.hashicorp.com/blog/feed.xml", "https://www.hashicorp.com/blog/"), releases("hashicorp/terraform")]],
  ["linear", [
    blog("https://linear.app/rss/now.xml", "https://linear.app/now/"),
    changelog("https://linear.app/rss/changelog.xml", "https://linear.app/changelog/"),
  ]],
  ["lyft", [blog("https://eng.lyft.com/feed")]],
  ["meta", [blog("https://engineering.fb.com/feed/")]],
  ["microsoft", [blog("https://azure.microsoft.com/en-us/blog/feed/", "https://azure.microsoft.com/en-us/blog/")]],
  ["neon", [
    blog("https://neon.com/blog/rss.xml", "https://neon.com/blog/"),
    changelog("https://neon.com/docs/changelog/rss.xml", "https://neon.com/docs/changelog/"),
  ]],
  ["netflix", [blog("https://netflixtechblog.com/feed")]],
  ["notion", [changelog("https://www.notion.com/releases/rss.xml", "https://www.notion.com/releases/")]],
  ["openai", [blog("https://openai.com/news/rss.xml", "https://openai.com/index/")]],
  ["planetscale", [
    blog("https://planetscale.com/blog/feed.atom", "https://planetscale.com/blog/"),
    changelog("https://planetscale.com/changelog/feed.atom", "https://planetscale.com/changelog/"),
  ]],
  ["railway", [
    blog("https://blog.railway.com/rss.xml", "https://blog.railway.com/p/"),
    changelog("https://railway.com/changelog/rss.xml", "https://railway.com/changelog/"),
  ]],
  ["render", [
    blog("https://render.com/blog/feed.xml", "https://render.com/blog/"),
    changelog("https://render.com/changelog/feed.xml", "https://render.com/changelog/"),
  ]],
  ["sentry", [blog("https://blog.sentry.io/feed.xml"), releases("getsentry/sentry")]],
  ["slack", [blog("https://slack.engineering/feed/")]],
  ["snowflake", [releases("snowflakedb/snowflake-connector-python")]],
  ["spotify", [blog("https://engineering.atspotify.com/feed")]],
  ["stripe", [blog("https://stripe.com/blog/feed.rss", "https://stripe.com/blog/")]],
  ["supabase", [
    blog("https://supabase.com/rss.xml", "https://supabase.com/blog/"),
    changelog("https://supabase.com/changelog-rss.xml", "https://supabase.com/changelog/"),
  ]],
  ["tailwindlabs", [blog("https://tailwindcss.com/feeds/feed.xml", "https://tailwindcss.com/blog/"), releases("tailwindlabs/tailwindcss")]],
  ["uber", [releases("uber/h3")]],
  ["vercel", [blog("https://vercel.com/atom", "https://vercel.com/", "/changelog/")]],
]);
