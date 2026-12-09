import { inngest } from "@/lib/inngest/client";
import { createAdminClient } from "@/lib/supabase-admin";
import { generateApprovedQuestion } from "@/lib/modules/learn";

/**
 * Learn: Generates new questions for topics that need them.
 * Runs once a day to maintain a buffer of questions.
 */
export const generateLearnQuestions = inngest.createFunction(
  {
    id: "learn-generate",
    triggers: [{ cron: "0 2 * * *" }], // Every day at 2 AM
    concurrency: { limit: 1 },
    retries: 1,
  },
  async ({ step }) => {
    const supabase = createAdminClient();

    const topics = await step.run("fetch-topics", async () => {
      const { data, error } = await supabase.from("learn_topics").select("id, title, domain, difficulty, format").limit(5);
      if (error) throw new Error(`Could not load Learn topics: ${error.message}`);
      return data ?? [];
    });

    let generated = 0;

    for (const topic of topics) {
      const item = await step.run(`generate-question-${topic.id}`, async () => {
        try {
          const question = await generateApprovedQuestion({
            topic: topic.title,
            domain: topic.domain,
            difficulty: topic.difficulty,
            format: topic.format,
          });
          if (!question) return false;

          const { error } = await supabase.from("learn_items").insert({ topic_id: topic.id, ...question });
          if (error) throw error;
          return true;
        } catch (err) {
          console.error(`[learn] Failed to generate for topic ${topic.title}:`, err);
        }
        return false;
      });

      if (item) generated++;
    }

    return { topicsChecked: topics.length, generated };
  }
);
