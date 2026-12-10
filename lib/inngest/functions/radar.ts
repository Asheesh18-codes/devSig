import { EVENTS, inngest } from "@/lib/inngest/client";
import { refreshCompanyUpdates, type RadarCompany } from "@/lib/radar/company";
import { loadWatchedPackages, packageKey } from "@/lib/radar/dependencies";
import { refreshPackageReleases } from "@/lib/radar/releases";
import { COMPANY_FEEDS } from "@/lib/radar/sources";
import { createAdminClient } from "@/lib/supabase-admin";

/**
 * Refresh verified companies from their official feeds, one step per company.
 */
export const generateCompanyUpdates = inngest.createFunction(
  {
    id: "radar-companies",
    triggers: [{ cron: "30 2 * * *" }, { event: EVENTS.companyRadarRefresh }],
    concurrency: { limit: 1 },
    retries: 1,
  },
  async ({ step }) => {
    const companies = await step.run("fetch-verified-feed-companies", async (): Promise<RadarCompany[]> => {
      const { data, error } = await createAdminClient()
        .from("companies")
        .select("id, slug, name")
        .eq("verified", true)
        .in("slug", [...COMPANY_FEEDS.keys()])
        .order("slug");
      if (error) throw new Error(`Could not load Company Radar companies: ${error.message}`);
      return data;
    });

    let updatesInserted = 0;
    let feedsChecked = 0;
    const failedFeeds: { feed: string; error: string }[] = [];
    for (const company of companies) {
      const result = await step.run(`fetch-official-updates-${company.slug}`, () => refreshCompanyUpdates(company));
      updatesInserted += result.inserted;
      feedsChecked += result.feedsChecked;
      failedFeeds.push(...result.failed);
    }

    return { companiesChecked: companies.length, feedsChecked, updatesInserted, failedFeeds };
  }
);

export const generateReleaseUpdates = inngest.createFunction(
  {
    id: "radar-releases",
    triggers: [{ cron: "45 2 * * *" }, { event: EVENTS.releaseRadarRefresh }],
    concurrency: { limit: 1 },
    retries: 1,
  },
  async ({ step }) => {
    const { packages, checkedAt } = await step.run("fetch-watched-packages", async () => ({
      packages: await loadWatchedPackages(),
      checkedAt: new Date().toISOString(),
    }));
    let releasesSaved = 0;
    const failedPackages: { package: string; error: string }[] = [];
    for (const pkg of packages) {
      const key = packageKey(pkg);
      const result = await step.run(`refresh-${key}`, async () => {
        try {
          return { count: await refreshPackageReleases(pkg, new Date(checkedAt)), error: null };
        } catch (error) {
          return { count: 0, error: error instanceof Error ? error.message : String(error) };
        }
      });
      releasesSaved += result.count;
      if (result.error) failedPackages.push({ package: key, error: result.error });
    }
    return { packagesChecked: packages.length, releasesSaved, failedPackages };
  }
);
