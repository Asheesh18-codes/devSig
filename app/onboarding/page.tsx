import type { Metadata } from "next";
import { redirect } from "next/navigation";
import OnboardingFlow from "@/components/onboarding/OnboardingFlow";
import { getMe } from "@/lib/profile";
import { createClient } from "@/lib/server";
import { suggestGitHubStack } from "@/lib/github/stack-suggestions";

export const metadata: Metadata = { title: "Set up" };

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ github?: string }> }) {
  const me = await getMe();
  if (!me) redirect("/signin");
  if (me.profile.onboarded_at) redirect("/app");

  // Set when the reader has just come back from connecting GitHub. The flow
  // resumes on the step they left from, which was saved before they went.
  const { github } = await searchParams;
  const { stack, onboarding_step: step } = me.profile;
  let stackSuggestions: string[] = [];
  if (stack.length === 0 && (step === "domains" || step === "stack")) {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    stackSuggestions = await suggestGitHubStack(user?.identities);
  }
  return <OnboardingFlow initial={me} githubOutcome={github} stackSuggestions={stackSuggestions} />;
}
