import { z } from "zod";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { completeJSON } from "@/lib/ai/router";
import type { ComposeProfile } from "@/lib/delivery/compose";
import type { LearnSection, ModuleResult } from "@/lib/delivery/issue";
import { appUrl } from "@/lib/delivery/tokens";
import { createAdminClient } from "@/lib/supabase-admin";

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export const AuthorOutput = z.object({
  question: z.string().describe("The text of the problem or question."),
  constraints: z.array(z.string()).describe("Specific constraints the user must follow."),
  hints: z.array(z.string()).min(1).describe("3 progressively more helpful hints."),
  answer_md: z.string().describe("The detailed, worked answer in Markdown format."),
  diagram_ascii: z.string().optional().describe("An ASCII diagram illustrating the answer, if applicable."),
  diagram_mermaid: z.string().optional().describe("A Mermaid.js diagram illustrating the answer, if applicable."),
  references: z.array(z.string()).describe("Links to real-world reading or docs."),
});
export type AuthorOutput = z.infer<typeof AuthorOutput>;

export const ReviewerOutput = z.object({
  score: z.number().int().min(0).max(100).describe("Integer score from 0 to 100 based on the rubric."),
  feedback: z.string().describe("Critique of the generated question and answer."),
  pass: z.boolean().describe("True if score is >= 80 and no major issues."),
});
export type ReviewerOutput = z.infer<typeof ReviewerOutput>;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

type LearnTopic = {
  topic: string;
  domain: string;
  difficulty: "beginner" | "intermediate" | "advanced" | "expert";
  format: "system_design" | "concept" | "bug_spotting" | "trade_off" | "interview";
};

const learnState = Annotation.Root({
  topic: Annotation<string>(),
  domain: Annotation<string>(),
  difficulty: Annotation<LearnTopic["difficulty"]>(),
  format: Annotation<LearnTopic["format"]>(),
  draft: Annotation<AuthorOutput | null>(),
  review: Annotation<ReviewerOutput | null>(),
  revisions: Annotation<number>({ reducer: (total, added) => total + added, default: () => 0 }),
  authorModel: Annotation<string>(),
});
type LearnGraphState = typeof learnState.State;

const PASSING_SCORE = 80;

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

async function authorNode(state: LearnGraphState) {
  const prompt = `Write a ${state.difficulty} ${state.format} question about ${state.topic} for a ${state.domain} developer.
  
Previous feedback to address:
${state.review?.feedback ?? "None."}

Current draft to improve:
${state.draft ? JSON.stringify(state.draft, null, 2) : "None."}
`;

  const system = `You are a senior technical interviewer and educator.
Write a challenging, realistic question. The answer must be correct and complete, stating trade-offs.
No invented numbers or fictional APIs. Use Mermaid for architecture diagrams if applicable.`;

  const result = await completeJSON({
    task: "author",
    system,
    prompt,
    schema: AuthorOutput,
    cache: state.revisions === 0, // only cache the first attempt
  });

  if (!result) throw new Error("Author failed to produce a draft.");

  return { draft: result.data, revisions: 1, authorModel: result.model };
}

async function reviewerNode(state: LearnGraphState) {
  if (!state.draft) throw new Error("No draft to review.");

  const prompt = `Topic: ${state.topic} (${state.difficulty} ${state.format})
  
Draft to review:
${JSON.stringify(state.draft, null, 2)}
`;

  const system = `You are a strict technical reviewer. Score the provided learning material from 0-100 on:
1. Correctness (no hallucinated facts or APIs).
2. Completeness (trade-offs stated).
3. Appropriateness for the stated difficulty level.
4. Clarity of the question and hints.

Provide constructive feedback and set 'pass' to true only if the score is at least ${PASSING_SCORE} and there are no major issues.`;

  const result = await completeJSON({
    task: "reviewer",
    system,
    prompt,
    schema: ReviewerOutput,
    cache: false,
  });

  if (!result) throw new Error("Reviewer failed to critique the draft.");

  return { review: result.data };
}

function reviewPassed(review: ReviewerOutput | null): review is ReviewerOutput {
  return review?.pass === true && review.score >= PASSING_SCORE;
}

// ---------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------

export const learnGraph = new StateGraph(learnState)
  .addNode("author", authorNode)
  .addNode("reviewer", reviewerNode)
  .addEdge(START, "author")
  .addEdge("author", "reviewer")
  .addConditionalEdges("reviewer", ({ review, revisions }) => reviewPassed(review) || revisions >= 3 ? END : "author")
  .compile();

/** Both generation paths must earn approval before storing a question. */
export async function generateApprovedQuestion(topic: LearnTopic) {
  const { draft, review, authorModel } = await learnGraph.invoke({
    ...topic,
    draft: null,
    review: null,
    revisions: 0,
  });
  if (!draft || !reviewPassed(review)) return null;

  return {
    ...draft,
    diagram_ascii: draft.diagram_ascii ?? null,
    diagram_mermaid: draft.diagram_mermaid ?? null,
    review_score: review.score,
    review_feedback: review.feedback,
    model: authorModel === "cache" ? null : authorModel,
    status: "approved" as const,
  };
}

// ---------------------------------------------------------------------------
// Composer (Email Delivery)
// ---------------------------------------------------------------------------

type LearnItem = Pick<LearnSection, "id" | "question" | "hints"> & {
  topic: { title: string };
};

export async function assembleLearn(profile: Pick<ComposeProfile, "user_id" | "stack" | "domains">): Promise<ModuleResult> {
  const supabase = createAdminClient();

  // Only successful deliveries exclude an item from a later issue.
  const { data: progress, error: progressError } = await supabase
    .from("learn_progress")
    .select("item_id")
    .eq("user_id", profile.user_id)
    .not("sent_at", "is", null);
  if (progressError) throw new Error(`Could not load Learn progress: ${progressError.message}`);

  const sentIds = (progress ?? []).map(({ item_id }) => item_id);
  let query = supabase
    .from("learn_items")
    .select("id, question, hints, topic:learn_topics!inner(title)")
    .eq("status", "approved")
    .gte("review_score", PASSING_SCORE)
    .order("id");
  if (sentIds.length > 0) query = query.not("id", "in", `(${sentIds.join(",")})`);
  const { data, error } = await query
    .limit(1)
    .maybeSingle()
    .overrideTypes<LearnItem, { merge: false }>();
  if (error) throw new Error(`Could not load Learn questions: ${error.message}`);
  let item = data;

  if (!item) {
    // Generate one on the fly based on the user's stack
    const topic = profile.stack[0] || profile.domains[0] || "Software Engineering";
    const domain = profile.domains[0] || "Backend";
    try {
      const question = await generateApprovedQuestion({
        topic: `${topic} core concepts`,
        domain,
        difficulty: "intermediate",
        format: "system_design",
      });
      if (!question) return { sections: [], seen: [] };

      const { data: topicData, error: topicError } = await supabase.from("learn_topics").insert({
        domain,
        title: `${topic} System Design`,
        format: "system_design",
        difficulty: "intermediate"
      }).select("id, title").single();
      if (topicError) throw topicError;

      const { data: insertedItem, error: insertError } = await supabase.from("learn_items").insert({
        topic_id: topicData.id,
        ...question,
      }).select("id, question, hints").single().overrideTypes<Omit<LearnItem, "topic">, { merge: false }>();
      if (insertError) throw insertError;

      item = { ...insertedItem, topic: { title: topicData.title } };
    } catch (err) {
      console.error("[learn] failed to generate question on the fly:", err);
      return { sections: [], seen: [] };
    }
  }

  const section: LearnSection = {
    type: "learn",
    module: "learn",
    label: "learn",
    title: item.topic.title,
    id: item.id,
    question: item.question,
    hints: item.hints,
    url: `${appUrl()}/learn/${item.id}`,
  };

  return {
    sections: [section],
    seen: [{ module: "learn", itemType: "question", ref: item.id.toString() }],
  };
}
