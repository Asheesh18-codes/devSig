import type { Metadata } from "next";
import Link from "next/link";
import { SettingsPanel } from "@/components/app/forms";
import { Card, CardHeader, Page, PageHeader } from "@/components/ui";
import { appUrl } from "@/lib/delivery/tokens";
import { suggestGitHubStack } from "@/lib/github/stack-suggestions";
import { getMe } from "@/lib/profile";
import { createClient } from "@/lib/server";
import { tagName } from "@/lib/topics/catalog";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ githubStack?: string }> }) {
  const me = (await getMe())!;
  const { githubStack } = await searchParams;
  let suggestions: string[] | null = null;
  let hasGitHub = false;
  if (githubStack === "preview") {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    hasGitHub = user?.identities?.some(({ provider }) => provider === "github") ?? false;
    suggestions = await suggestGitHubStack(user?.identities);
  }
  return (
    <Page>
      <PageHeader title="Settings" description="Your account, your feed, and the exit." />
      <Card className="mb-5">
        <CardHeader title="GitHub stack preview" description="See what devSig suggests from your public repos. This preview does not change your saved stack." />
        <div className="space-y-3 p-5">
          {suggestions === null ? (
            <Link className="text-sm text-accent underline" href="/app/settings?githubStack=preview" prefetch={false}>
              Preview GitHub suggestions
            </Link>
          ) : suggestions.length ? (
            <ul className="flex flex-wrap gap-2" aria-label="Suggested technologies">
              {suggestions.map((slug) => (
                <li key={slug} className="rounded-full border border-line px-3 py-1 text-sm">{tagName(slug)}</li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">
              {hasGitHub
                ? "No suggestions available. devSig needs recognizable technologies from at least two public repos."
                : "This devSig account has no linked GitHub sign-in."}
            </p>
          )}
        </div>
      </Card>
      <SettingsPanel initial={me} feedUrl={`${appUrl()}/feed/${me.profile.feed_token}`} />
    </Page>
  );
}
