import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { z } from "zod";
import { completeJSON } from "@/lib/ai/router";
import {
  VOICE,
  cleanProse,
  describeIssues,
  fitSubject,
  lintProse,
  lintSubject,
  stripEmoji,
  SUBJECT_MAX_LENGTH,
  type StyleIssue,
} from "@/lib/ai/style";
import { titleTokens } from "@/lib/sources/simhash";
import { tagName } from "@/lib/topics/catalog";
import { countItems, guardSection, leadStory, type Section } from "@/lib/delivery/issue";
import { guardCopy } from "@/lib/guard/news";

/**
 * The editor: the one model call made per reader, per issue.
 *
 * It writes three short things, a subject line, a preheader and an intro, over
 * content that was selected and summarised without it. It is a small graph:
 *
 *   write -> review -> done
 *              |  ^
 *              v  |
 *            write (once more, with the reviewer's notes)
 *              |
 *              v
 *           fallback (a template, when the model cannot produce clean copy)
 *
 * The reviewer is code, not a model. It applies the style guard and checks the
 * subject is actually about something in the issue. So whatever happens, the
 * text that reaches the inbox has passed the same rules, and an issue is never
 * held up waiting for a model.
 */

export interface EditorInput {
  sections: Section[];
  /** Human-readable interests, e.g. ["Backend", "PostgreSQL"]. Never repo names. */
  interests: string[];
  /** The reader's last few intros, so the opening does not repeat itself. */
  previousIntros: string[];
  /** Issue date, for the editor's brief and empty-issue fallback. */
  date: Date;
}

export interface EditorOutput {
  subject: string;
  preheader: string;
  intro: string;
  aiEdited: boolean;
}

const PREHEADER_MAX = 110;
const INTRO_MAX_WORDS = 55;
const MAX_ATTEMPTS = 2;

const DraftSchema = z.object({
  subject: z.string(),
  preheader: z.string(),
  intro: z.string(),
});
type Draft = z.infer<typeof DraftSchema>;
type EditorIssue = StyleIssue | { rule: "ungrounded-subject" | "unsupported-number"; detail: string };

const EditorState = Annotation.Root({
  input: Annotation<EditorInput>(),
  draft: Annotation<Draft | null>(),
  notes: Annotation<string>(),
  attempts: Annotation<number>(),
  output: Annotation<EditorOutput | null>(),
});

type State = typeof EditorState.State;

const SYSTEM_BASE = [
  VOICE,
  "",
  "You are the editor of devSig, a developer newsletter. You are given the contents of one",
  "issue, already chosen and summarised. Write three things.",
  "",
  `subject: ${SUBJECT_MAX_LENGTH} characters at most. Write a specific headline about a lead item.`,
  "Name the concrete change, release, question or finding. Avoid newsletter labels and date-based subjects.",
  "",
  `preheader: ${PREHEADER_MAX} characters at most. It appears next to the subject in the inbox.`,
  "Add a brief summary of the most important item in the issue.",
  "",
  `intro: one or two sentences, ${INTRO_MAX_WORDS} words at most. Say what ties this issue`,
  "together or why the lead item matters to someone with this reader's interests. Do not",
  "greet the reader, do not list every item.",
  "",
  "Use only facts from the items provided.",
].join("\n");

function briefFor(input: EditorInput): string {
  const lines: string[] = [];
  if (input.interests.length > 0) lines.push(`READER INTERESTS: ${input.interests.join(", ")}`);
  lines.push(`DATE: ${input.date.toLocaleDateString()}`);

  let n = 0;
  for (const section of input.sections) {
    lines.push("", `## ${section.title}`);
    if (section.type === "stories") {
      for (const item of section.items) {
        lines.push(`${++n}. ${item.title} (${item.source})\n   ${item.summary}`);
      }
    } else if (section.type === "repos") {
      for (const repo of section.repos) {
        lines.push(`${++n}. ${repo.fullName}, ${repo.stars} stars: ${repo.description}`);
      }
    } else if (section.type === "guard") {
      for (const entry of section.entries) {
        lines.push(`${++n}. In ${entry.repo}: ${entry.title}\n   ${entry.action}`);
      }
    } else if (section.type === "eol") {
      for (const entry of section.entries) {
        lines.push(
          `${++n}. ${entry.product} ${entry.cycle} reaches end of life on ${entry.eolDate} ` +
            `(${entry.daysLeft} days from now)`
        );
      }
    } else if (section.type === "learn") {
      lines.push(`${++n}. Learn question: ${section.title}`);
    } else if (section.type === "company_radar") {
      for (const company of section.companies) {
        lines.push(`${++n}. Company update from ${company.name}: ${company.updates.length} new items`);
      }
    } else if (section.type === "release_radar") {
      for (const release of section.releases) {
        lines.push(`${++n}. Release: ${release.package} @ ${release.version}`);
      }
    }
  }

  if (input.previousIntros.length > 0) {
    lines.push("", "DO NOT OPEN LIKE ANY OF THESE EARLIER INTROS:");
    for (const intro of input.previousIntros) lines.push(`- ${intro}`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Review (deterministic)
// ---------------------------------------------------------------------------

const GENERIC_SUBJECT =
  /^(?:your\s+|today's\s+|this (?:week|month)'s\s+|(?:daily|weekly|monthly)\s+).*\b(?:digest|pulse|radar|issue|newsletter|roundup|briefing|update|repo guard)(?:\s+for\s+.+)?$/i;

/** Every meaningful word in the issue, for the grounding check. */
function vocabulary(sections: Section[]): Set<string> {
  const words = new Set<string>();
  const add = (text: string) => titleTokens(text).forEach((t) => words.add(t));
  for (const section of sections) {
    if (section.type === "stories") section.items.forEach((i) => add(`${i.title} ${i.summary} ${i.source}`));
    else if (section.type === "repos") section.repos.forEach((r) => add(`${r.fullName.replace("/", " ")} ${r.description}`));
    else if (section.type === "guard") section.entries.forEach((e) => add(`${e.repo.replace("/", " ")} ${e.title} ${e.action}`));
    else if (section.type === "eol") section.entries.forEach((e) => add(`${e.product} ${e.cycle} end of life`));
    else if (section.type === "learn") add(`${section.title} ${section.question}`);
    else if (section.type === "company_radar") section.companies.forEach(c => add(`${c.name} ${c.updates.map(u => u.title).join(" ")}`));
    else if (section.type === "release_radar") section.releases.forEach(r => add(`${r.package} ${r.version} ${r.notes}`));
  }
  return words;
}

/**
 * A subject has to be about the issue. If fewer than half of its meaningful
 * words appear anywhere in the content, the model has drifted, and a subject
 * that promises something the email does not contain is the fastest way to get
 * marked as spam.
 */
export function isGrounded(subject: string, sections: Section[]): boolean {
  if (GENERIC_SUBJECT.test(subject)) return false;
  const tokens = [...new Set(titleTokens(subject))].filter((token) => !/^\d+(?:\.\d+)*$/.test(token));
  if (tokens.length === 0) return false;
  const vocab = vocabulary(sections);
  const hits = tokens.filter((t) => vocab.has(t)).length;
  return hits / tokens.length >= 0.5;
}

/** Whole numbers and versions in a piece of text: "18", "5.4", "2026". */
function numbersIn(text: string): string[] {
  return text.match(/\d+(?:\.\d+)*/g) ?? [];
}

/**
 * Numbers in the draft that appear nowhere in the issue.
 *
 * This is where a model's inventions do damage. A reworded headline is
 * harmless; "v5.4" on a release that never said 5.4 is a false statement in
 * the subject line. Every number the editor writes has to be one it was given.
 */
export function inventedNumbers(text: string, sections: Section[]): string[] {
  const source = new Set<string>();
  const add = (value: string | number | undefined) => {
    if (value === undefined) return;
    for (const n of numbersIn(String(value))) {
      source.add(n);
      // "1.90.0" also licenses "1.90" and "1".
      const parts = n.split(".");
      for (let i = 1; i < parts.length; i++) source.add(parts.slice(0, i).join("."));
    }
  };

  for (const section of sections) {
    if (section.type === "stories") {
      section.items.forEach((i) => add(`${i.title} ${i.summary} ${i.meta.join(" ")}`));
    } else if (section.type === "repos") {
      section.repos.forEach((r) => add(`${r.fullName} ${r.description} ${r.stars}`));
    } else if (section.type === "guard") {
      section.entries.forEach((e) => add(`${e.repo} ${e.title} ${e.action} ${e.command ?? ""} ${e.meta.join(" ")}`));
    } else if (section.type === "eol") {
      section.entries.forEach((e) => add(`${e.product} ${e.cycle} ${e.eolDate} ${e.daysLeft} ${e.latest ?? ""}`));
    } else if (section.type === "learn") {
      add(section.title);
    } else if (section.type === "company_radar") {
      section.companies.forEach(c => add(`${c.name}`));
    } else if (section.type === "release_radar") {
      section.releases.forEach(r => add(`${r.package} ${r.version}`));
    }
    // Counting what is in the issue is fine: "three releases", "8 stories".
    add(section.type === "stories" ? section.items.length : section.type === "repos" ? section.repos.length : section.type === "company_radar" ? section.companies.length : section.type === "release_radar" ? section.releases.length : section.type === "learn" ? 1 : section.entries.length);
  }
  add(countItems(sections));

  return numbersIn(text).filter((n) => !source.has(n));
}

export function reviewDraft(draft: Draft, sections: Section[]): { clean: Draft; issues: EditorIssue[]; notes: string } {
  const clean: Draft = {
    subject: cleanProse(draft.subject).replace(/[.]+$/, ""),
    preheader: cleanProse(draft.preheader),
    intro: cleanProse(draft.intro),
  };

  const styleIssues = [
    ...lintSubject(clean.subject),
    ...lintProse(clean.preheader),
    ...lintProse(clean.intro),
  ];
  const issues: EditorIssue[] = [...styleIssues];
  const notes: string[] = [];
  if (styleIssues.length > 0) notes.push(describeIssues(styleIssues));

  if (!isGrounded(clean.subject, sections)) {
    issues.push({ rule: "ungrounded-subject", detail: clean.subject });
    notes.push("Write a specific subject about a real item in the issue. Avoid generic digest labels.");
  }

  if (clean.preheader.length > PREHEADER_MAX) {
    issues.push({ rule: "too-long", detail: "preheader" });
    notes.push(`The preheader is ${clean.preheader.length} characters, the limit is ${PREHEADER_MAX}.`);
  }
  if (clean.intro.split(/\s+/).length > INTRO_MAX_WORDS) {
    issues.push({ rule: "too-long", detail: "intro" });
    notes.push(`The intro is too long, the limit is ${INTRO_MAX_WORDS} words.`);
  }

  const invented = inventedNumbers(`${clean.subject} ${clean.preheader} ${clean.intro}`, sections);
  if (invented.length > 0) {
    const detail = [...new Set(invented)].join(", ");
    issues.push({ rule: "unsupported-number", detail });
    notes.push(
      `These numbers are not in the source material: ${detail}. ` +
        "Use only versions, dates and figures that appear in the items."
    );
  }

  return { clean, issues, notes: notes.join(" ") };
}

// ---------------------------------------------------------------------------
// Fallback (deterministic)
// ---------------------------------------------------------------------------

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Use the lead item when there is no editorial draft. */
function sectionCopy(sections: Section[]): { subject: string; detail: string } | null {
  const story = leadStory(sections);
  if (story) return { subject: story.title, detail: story.summary };

  for (const section of sections) {
    if (section.type === "repos") {
      const [repo] = section.repos;
      if (!repo) continue;
      const subject = `${repo.fullName} on GitHub`;
      return { subject, detail: repo.description || `${repo.fullName} has ${repo.stars} stars.` };
    }
    if (section.type === "eol") {
      const [entry] = section.entries;
      if (!entry) continue;
      const release = `${entry.product} ${entry.cycle}`;
      const days = Math.abs(entry.daysLeft);
      const interval = `${days} ${days === 1 ? "day" : "days"}`;
      const subject = entry.daysLeft < 0
        ? `${release} reached end of life ${interval} ago`
        : `${release} reaches end of life ${days === 0 ? "today" : `in ${interval}`}`;
      const detail = entry.latest ? `${subject}. The latest cycle is ${entry.latest}.` : `${subject}.`;
      return { subject, detail };
    }
    if (section.type === "learn") {
      return { subject: section.question, detail: section.title };
    }
    if (section.type === "company_radar") {
      const company = section.companies.find(({ updates }) => updates.length > 0);
      if (!company) continue;
      const [update] = company.updates;
      return { subject: update.title, detail: update.summary || `An update from ${company.name}.` };
    }
    if (section.type === "release_radar") {
      const [release] = section.releases;
      if (!release) continue;
      const version = `${release.package} ${release.version}`;
      const detail = release.breaking ? `${version} includes breaking changes.` : `Read the release notes for ${version}.`;
      return { subject: `${version} released`, detail };
    }
  }
  return null;
}

/**
 * Copy written by a template. Used when no model is configured, when every
 * provider is out of budget, and when the model's drafts fail review twice. It
 * is plain, but it is specific, because it is built from the lead item.
 */
export function templateCopy(input: EditorInput): EditorOutput {
  const guard = guardSection(input.sections);
  const item = sectionCopy(input.sections);
  const total = countItems(input.sections);
  const topics = joinList(input.interests.slice(0, 3));
  const topicCopy = topics ? ` across ${topics}` : "";
  const detail = item?.detail ?? "";
  const copy = guard?.entries.length ? guardCopy(guard, false) : {
    subject: item?.subject ?? `Your devSig Issue for ${input.date.toLocaleDateString()}`,
    preheader: detail,
    intro: total > 1 ? `${total} things worth your time${topicCopy}. Start with the first one.` : detail,
  };

  return {
    subject: fitSubject(stripEmoji(copy.subject)).replace(/\.+$/, ""),
    preheader: cleanProse(copy.preheader).slice(0, PREHEADER_MAX),
    intro: cleanProse(copy.intro),
    aiEdited: false,
  };
}

// ---------------------------------------------------------------------------
// The graph
// ---------------------------------------------------------------------------

async function write(state: State): Promise<Partial<State>> {
  const retry = state.attempts > 0;
  const result = await completeJSON({
    task: "editor",
    system: SYSTEM_BASE,
    prompt: retry
      ? `${briefFor(state.input)}\n\nYOUR LAST DRAFT WAS REJECTED. Fix this and write all three again:\n${state.notes}`
      : briefFor(state.input),
    schema: DraftSchema,
    temperature: retry ? 0.5 : 0.7,
    maxTokens: 500,
    version: "editor-v2",
    // A rewrite must be a fresh call, or the cache would hand back the draft
    // that was just rejected.
    cache: !retry,
  });

  return { draft: result?.data ?? null, attempts: state.attempts + 1 };
}

function review(state: State): Partial<State> {
  if (!state.draft) return { notes: "no draft" };

  const { clean, issues, notes } = reviewDraft(state.draft, state.input.sections);
  if (issues.length === 0) {
    return { output: { ...clean, aiEdited: true }, notes: "" };
  }
  return { notes };
}

function fallback(state: State): Partial<State> {
  return { output: templateCopy(state.input) };
}

function afterReview(state: State): "done" | "write" | "fallback" {
  if (state.output) return "done";
  // No draft means no provider answered. Asking again will not change that.
  if (!state.draft) return "fallback";
  return state.attempts < MAX_ATTEMPTS ? "write" : "fallback";
}

const graph = new StateGraph(EditorState)
  .addNode("write", write)
  .addNode("review", review)
  .addNode("fallback", fallback)
  .addEdge(START, "write")
  .addEdge("write", "review")
  .addConditionalEdges("review", afterReview, { done: END, write: "write", fallback: "fallback" })
  .addEdge("fallback", END)
  .compile();

export async function editIssue(input: EditorInput): Promise<EditorOutput> {
  try {
    const final = await graph.invoke({ input, draft: null, notes: "", attempts: 0, output: null });
    return final.output ?? templateCopy(input);
  } catch (err) {
    // The editor is an enhancement. Any failure in it degrades to the template
    // rather than failing the send.
    console.error("[editor] graph failed, using template copy:", err);
    return templateCopy(input);
  }
}

export function interestNames(domains: string[], stack: string[]): string[] {
  return [...stack, ...domains].map(tagName);
}
