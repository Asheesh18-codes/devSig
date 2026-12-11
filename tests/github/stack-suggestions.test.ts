import assert from "node:assert/strict";
import { test } from "node:test";
import { loadPublicGitHubRepositories, suggestGitHubStack } from "@/lib/github/stack-suggestions";

const identities = [{ provider: "github", identity_data: { user_name: "demo-user" } }];
const repository = {
  private: false, fork: false, archived: false, language: "TypeScript", topics: ["next-js", "postgresql"],
};

test("suggests catalog technologies from owned public repositories without sending credentials", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    assert.equal(input, "https://api.github.com/users/demo-user/repos?type=owner&sort=pushed&per_page=30");
    assert.equal(new Headers(init.headers).has("Authorization"), false);
    assert.equal(init.cache, "no-store");
    return Response.json([
      repository,
      { ...repository, topics: ["nextjs", "next-js", "unrecognized-topic"] },
      { ...repository, private: true, language: "Go", topics: [] },
      { ...repository, fork: true, language: "Rust", topics: [] },
      { ...repository, archived: true, language: "Python", topics: [] },
    ]);
  });
  assert.deepEqual(await suggestGitHubStack(identities), ["typescript", "nextjs", "postgres"]);
});

test("skips lookup without a valid GitHub identity", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json([]));
  assert.deepEqual(await suggestGitHubStack([{ provider: "email", identity_data: { user_name: "demo-user" } }]), []);
  assert.deepEqual(await suggestGitHubStack([{ provider: "github", identity_data: { user_name: "../demo-user" } }]), []);
  assert.equal(fetch.mock.callCount(), 0);
});

test("the repository picker can list public forks but never receives private repo names", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json([
    { ...repository, full_name: "demo-user/project" },
    { ...repository, full_name: "demo-user/fork", fork: true },
    { ...repository, full_name: "demo-user/private-project", private: true },
  ]));
  const repos = await loadPublicGitHubRepositories(identities);
  assert.deepEqual(repos.map((repo) => repo.full_name), ["demo-user/project", "demo-user/fork"]);
});

test("returns an empty stack for sparse data, rate limits and failed requests", async (t) => {
  const responses = [Response.json([repository, { ...repository, archived: true }]), new Response(null, { status: 429 })];
  t.mock.method(globalThis, "fetch", async () => {
    const response = responses.shift();
    if (!response) throw new Error("Network error");
    return response;
  });
  for (let attempt = 0; attempt < 3; attempt++) assert.deepEqual(await suggestGitHubStack(identities), []);
});
