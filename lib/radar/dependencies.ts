import { unpackInventory } from "@/lib/guard/pack";
import { compareVersions } from "@/lib/guard/versions";
import { createAdminClient, selectAll } from "@/lib/supabase-admin";

export type ReleaseEcosystem = "npm" | "PyPI" | "crates.io";

export interface WatchedPackage {
  ecosystem: ReleaseEcosystem;
  name: string;
  installed: string;
}

export const packageKey = ({ ecosystem, name }: Pick<WatchedPackage, "ecosystem" | "name">) =>
  `${ecosystem}:${name}`;

function packageName(ecosystem: string, name: string): string | null {
  if (ecosystem === "npm") return /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) ? name : null;
  if (ecosystem === "crates.io") return /^[a-zA-Z][\w-]*$/.test(name) ? name.toLowerCase() : null;
  if (ecosystem === "PyPI" && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) {
    return name.toLowerCase().replace(/[-_.]+/g, "-");
  }
  return null;
}

export function watchedPackages(inventories: unknown[]): WatchedPackage[] {
  const packages = new Map<string, WatchedPackage>();
  for (const packed of inventories) {
    for (const dep of unpackInventory(packed)?.dependencies ?? []) {
      if (!dep.direct || !dep.pinned || !/^v?\d[\da-z.+-]*$/i.test(dep.version)) continue;
      const ecosystem = dep.ecosystem;
      if (ecosystem !== "npm" && ecosystem !== "PyPI" && ecosystem !== "crates.io") continue;
      const name = packageName(ecosystem, dep.name);
      if (!name) continue;

      const pkg = { ecosystem, name, installed: dep.version };
      const key = packageKey(pkg);
      const previous = packages.get(key);
      // Include an update when it's newer than at least one watched installation.
      if (!previous || compareVersions(pkg.installed, previous.installed) < 0) packages.set(key, pkg);
    }
  }
  return [...packages.values()].sort((a, b) => packageKey(a).localeCompare(packageKey(b)));
}

export async function loadWatchedPackages(userId?: string): Promise<WatchedPackage[]> {
  const supabase = createAdminClient();
  const userIds = userId ? [userId] : (await selectAll<{ user_id: string }>((from, to) =>
    supabase.from("subscriptions").select("user_id").eq("module", "release_radar")
      .eq("is_active", true).order("user_id").range(from, to)
  )).map((row) => row.user_id);

  const inventories: unknown[] = [];
  for (let offset = 0; offset < userIds.length; offset += 50) {
    const rows = await selectAll<{ inventory: unknown }>((from, to) =>
      supabase.from("repositories").select("inventory").in("user_id", userIds.slice(offset, offset + 50))
        .eq("watching", true).not("inventory", "is", null).order("id").range(from, to)
    );
    inventories.push(...rows.map((row) => row.inventory));
  }
  return watchedPackages(inventories);
}
