import type { UserIdentity } from "@supabase/supabase-js";
import { z } from "zod";
import { userAgent } from "@/lib/sources/http";
import { STACK } from "@/lib/topics/catalog";

const repositoriesSchema = z.array(z.object({
  full_name: z.string().optional(),
  private: z.boolean(),
  fork: z.boolean(),
  archived: z.boolean(),
  language: z.string().nullable(),
  topics: z.array(z.string()).optional(),
}));

const normalize = (value: string) => value.toLowerCase().trim().replace(/[\s._-]+/g, "");
const languageSlugs = new Map(STACK.filter((item) => item.githubLanguage)
  .map((item) => [normalize(item.githubLanguage!), item.slug]));
const topicSlugs = new Map(STACK.flatMap((item) =>
  [item.slug, item.name, ...item.aliases].map((topic) => [normalize(topic), item.slug] as const)
));

function inferStack(repositories: z.infer<typeof repositoriesSchema>): string[] {
  const scores = new Map<string, number>();
  let matchingRepos = 0;
  for (const repo of repositories) {
    if (repo.fork || repo.archived) continue;
    const language = repo.language && languageSlugs.get(normalize(repo.language));
    const matches = new Set((repo.topics ?? []).map((topic) => topicSlugs.get(normalize(topic))));
    matches.delete(undefined);
    if (!language && matches.size === 0) continue;
    matchingRepos++;
    if (language) scores.set(language, (scores.get(language) ?? 0) + 2);
    for (const slug of matches) {
      if (slug && slug !== language) scores.set(slug, (scores.get(slug) ?? 0) + 1);
    }
  }

  if (matchingRepos < 2) return [];
  return [...scores].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([slug]) => slug);
}

/** Identify the account from its GitHub identity, never from editable profile fields. */
export async function loadPublicGitHubRepositories(identities: Pick<UserIdentity, "provider" | "identity_data">[] = []) {
  const identity = identities.find(({ provider }) => provider === "github")?.identity_data;
  const login = identity?.user_name ?? identity?.preferred_username;
  if (typeof login !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(login)) return [];

  try {
    const response = await fetch(`https://api.github.com/users/${login}/repos?type=owner&sort=pushed&per_page=30`, {
      headers: { accept: "application/vnd.github+json", "user-agent": userAgent() },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) return [];
    const repositories = repositoriesSchema.safeParse(await response.json());
    return repositories.success ? repositories.data.filter((repo) => !repo.private) : [];
  } catch {
    return [];
  }
}

export async function suggestGitHubStack(identities?: Parameters<typeof loadPublicGitHubRepositories>[0]): Promise<string[]> {
  return inferStack(await loadPublicGitHubRepositories(identities));
}
