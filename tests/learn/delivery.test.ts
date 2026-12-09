import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { assembleLearn, learnGraph, type ReviewerOutput } from "@/lib/modules/learn";

const profile = { user_id: "reader", stack: ["typescript"], domains: ["backend"] };
const stored = {
  id: 17, question: "How do leases expire?", hints: ["Consider the clock."], topic: { title: "Leases" },
};
const draft = {
  question: stored.question,
  hints: stored.hints,
  constraints: [],
  answer_md: "Compare the lease deadline against the current time.",
  references: [],
};

function mockSupabase(t: TestContext, available = false) {
  const previous = {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://learn.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const calls: { method: string; table: string; url: URL; body?: unknown }[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.origin, "https://learn.example.test");
    const table = url.pathname.split("/").at(-1)!;
    const method = init?.method ?? "GET";
    calls.push({ method, table, url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (table === "learn_progress" && method === "GET") return Response.json([]);
    if (table === "learn_items" && method === "GET") return Response.json(available ? [stored] : []);
    if (table === "learn_topics" && method === "POST") return Response.json({ id: 1, title: "TypeScript System Design" });
    if (table === "learn_items" && method === "POST") {
      return Response.json({ id: stored.id, question: stored.question, hints: stored.hints });
    }
    assert.fail(`Unexpected Supabase request: ${method} ${table}`);
  });
  return calls;
}

function mockReview(t: TestContext, review: ReviewerOutput | null) {
  t.mock.method(learnGraph, "invoke", async () => ({
    ...profile, draft, review, revisions: 3, authorModel: "test-model",
  }));
}

test("Learn can preview the same reviewed question twice without writing progress", async (t) => {
  const calls = mockSupabase(t, true);

  const first = await assembleLearn(profile);
  assert.deepEqual(await assembleLearn(profile), first);
  assert.deepEqual(first.seen, [{ module: "learn", itemType: "question", ref: "17" }]);
  assert.equal(first.sections[0].type, "learn");
  assert.ok(calls.every(({ method }) => method === "GET"));
  assert.equal(calls.find(({ table }) => table === "learn_progress")?.url.searchParams.get("sent_at"), "not.is.null");
  assert.equal(calls.find(({ table }) => table === "learn_items")?.url.searchParams.get("review_score"), "gte.80");
});

test("an on-demand question is stored with its passing review but no progress", async (t) => {
  const calls = mockSupabase(t);
  mockReview(t, { pass: true, score: 80, feedback: "The trade-offs are clear." });

  const result = await assembleLearn(profile);
  assert.equal(result.sections.length, 1);
  const writes = calls.filter(({ method }) => method === "POST");
  assert.deepEqual(writes.map(({ table }) => table), ["learn_topics", "learn_items"]);
  assert.deepEqual(writes[1].body, {
    topic_id: 1,
    ...draft,
    diagram_ascii: null,
    diagram_mermaid: null,
    review_score: 80,
    review_feedback: "The trade-offs are clear.",
    model: "test-model",
    status: "approved",
  });
});

test("an on-demand draft is withheld unless both the review decision and score pass", async (t) => {
  const cases = [
    { name: "below threshold", review: { pass: true, score: 79, feedback: "Needs details." } },
    { name: "rejected despite the score", review: { pass: false, score: 91, feedback: "Incorrect API." } },
    { name: "no review", review: null },
  ];

  for (const { name, review } of cases) {
    await t.test(name, async (context) => {
      const calls = mockSupabase(context);
      mockReview(context, review);
      assert.deepEqual(await assembleLearn(profile), { sections: [], seen: [] });
      assert.ok(calls.every(({ method }) => method === "GET"));
    });
  }
});
