import type { GuardEntry, GuardSection, Issue, Section, StoryItem } from "@/lib/delivery/issue";
import { cx } from "@/components/ui";

/**
 * An issue, rendered for the web.
 *
 * Mirrors the email (lib/email/IssueEmail.tsx) section for section, but with
 * theme tokens instead of inline colours, since a web page can use CSS
 * variables and an email cannot. No hooks, so it renders on the server or the
 * client: the landing page, onboarding and the dashboard all use it.
 */

function formatStars(stars: number): string {
  return stars >= 1000 ? `${(stars / 1000).toFixed(stars >= 10_000 ? 0 : 1)}k` : String(stars);
}

function eolPhrase(daysLeft: number): string {
  if (daysLeft < 0) return `ended ${-daysLeft} ${-daysLeft === 1 ? "day" : "days"} ago`;
  if (daysLeft === 0) return "ends today";
  return `${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function SectionLabel({ label }: { label: string }) {
  return (
    <p className="border-t border-line pt-4 font-mono text-[12px]">
      <span className="text-subtle">{"// "}</span>
      <span className="font-semibold text-accent">{label}</span>
    </p>
  );
}

function Story({ item, lead }: { item: StoryItem; lead: boolean }) {
  const meta = [item.site, ...item.meta].filter(Boolean);
  return (
    <article className="mt-4">
      <h3
        className={cx(
          "font-semibold tracking-tight",
          lead ? "text-[20px] leading-[1.3] sm:text-[22px]" : "text-[16px] leading-snug sm:text-[17px]"
        )}
      >
        <a href={item.url} target="_blank" rel="noopener noreferrer" className="hover:text-accent">
          {item.title}
        </a>
      </h3>
      {meta.length > 0 && (
        <p className="mt-1 break-words font-mono text-[12px] text-subtle">{meta.join("  ·  ")}</p>
      )}
      <p className="mt-2 text-[15px] leading-relaxed text-muted">{item.summary}</p>
      {item.alsoCoveredBy.length > 0 && (
        <p className="mt-1.5 text-[13px] text-subtle">
          Also covered by{" "}
          {item.alsoCoveredBy.map((other, i) => (
            <span key={other.url}>
              {i > 0 && ", "}
              <a href={other.url} target="_blank" rel="noopener noreferrer" className="underline hover:text-fg">
                {other.name}
              </a>
            </span>
          ))}
        </p>
      )}
    </article>
  );
}

const PRIORITY_TONE: Record<GuardEntry["priority"], string> = {
  urgent: "text-danger",
  high: "text-warning",
  medium: "text-subtle",
  low: "text-subtle",
};

const gradeTone = (grade: string) =>
  grade === "A" || grade === "B" ? "text-accent" : grade === "C" ? "text-warning" : "text-danger";

function Guard({ section }: { section: GuardSection }) {
  if (section.redacted) {
    return (
      <p className="mt-3 text-[15px] leading-relaxed text-muted">
        This issue reported on your repositories. Those details stay in your inbox and your account.{" "}
        <a href={section.url} className="underline hover:text-fg">
          Open Repo Guard
        </a>
      </p>
    );
  }

  return (
    <>
      {section.repos.length > 0 && (
        <ul className="mt-3 space-y-1">
          {section.repos.map((repo) => (
            <li key={repo.fullName} className="flex items-baseline justify-between gap-4 font-mono text-[13px]">
              <a href={repo.url} className="min-w-0 break-all hover:text-accent">
                {repo.fullName}
              </a>
              <span className="shrink-0 text-[12px] text-subtle">
                <span className={cx("font-semibold", gradeTone(repo.grade))}>{repo.grade}</span>
                {`  ${repo.score}/100  ·  ${repo.toFix} to fix`}
              </span>
            </li>
          ))}
        </ul>
      )}

      {section.entries.map((entry) => (
        <article key={entry.ref} className="mt-5">
          <p className="font-mono text-[12px]">
            <span className={cx("font-semibold", PRIORITY_TONE[entry.priority])}>[{entry.priority}]</span>
            <span className="text-subtle">{`  ${entry.repo}`}</span>
          </p>
          <h3 className="mt-1 text-[16px] font-semibold leading-snug tracking-tight sm:text-[17px]">
            <a href={entry.url} className="hover:text-accent">
              {entry.title}
            </a>
          </h3>
          {entry.meta.length > 0 && (
            <p className="mt-1 break-words font-mono text-[12px] text-subtle">{entry.meta.join("  ·  ")}</p>
          )}
          <p className="mt-2 text-[15px] leading-relaxed text-muted">{entry.action}</p>
          {entry.command && (
            <pre className="mt-2.5 overflow-x-auto rounded-lg border border-line bg-surface-sunken px-3 py-2.5 font-mono text-[13px] leading-5">
              <span className="select-none text-subtle">$ </span>
              {entry.command}
            </pre>
          )}
        </article>
      ))}

      <p className="mt-4 text-[13px] text-subtle">
        {section.also.length > 0 && <>Also needs attention: {section.also.join(", ")}. </>}
        <a href={section.url} className="underline hover:text-fg">
          See every finding and its advisories
        </a>
      </p>
    </>
  );
}

function renderSection(section: Section, index: number, sections: Section[]) {
  const key = `${section.module}-${section.label}`;

  if (section.type === "guard") {
    return (
      <section key={key} className="mt-7">
        <SectionLabel label={section.label} />
        <Guard section={section} />
      </section>
    );
  }

  if (section.type === "stories") {
    return (
      <section key={key} className="mt-7">
        <SectionLabel label={section.label} />
        {section.items.map((item, i) => (
          <Story key={item.ref} item={item} lead={i === 0 && sections.findIndex((s) => s.type === "stories") === index} />
        ))}
      </section>
    );
  }

  if (section.type === "repos") {
    return (
      <section key={key} className="mt-7">
        <SectionLabel label={section.label} />
        {section.repos.map((repo) => (
          <article key={repo.fullName} className="mt-4">
            <h3 className="break-all font-mono text-[14px] font-semibold">
              <a href={repo.url} target="_blank" rel="noopener noreferrer" className="hover:text-accent">
                {repo.fullName}
              </a>
            </h3>
            <p className="mt-0.5 font-mono text-[12px] text-subtle">
              {[`${formatStars(repo.stars)} stars`, repo.language].filter(Boolean).join("  ·  ")}
            </p>
            <p className="mt-1.5 text-[14px] leading-relaxed text-muted">{repo.blurb || repo.description}</p>
          </article>
        ))}
      </section>
    );
  }

  if (section.type === "eol") {
    return (
      <section key={key} className="mt-7">
        <SectionLabel label={section.label} />
        <ul className="mt-2 divide-y divide-line">
          {section.entries.map((entry) => (
            <li key={entry.ref} className="flex items-start justify-between gap-4 py-3">
              <div className="min-w-0">
                <p className="text-[15px] font-semibold">
                  {entry.product} {entry.cycle}
                </p>
                <p className="mt-0.5 font-mono text-[12px] text-subtle">
                  end of life {entry.eolDate}
                  {entry.latest ? `  ·  current is ${entry.latest}` : ""}
                </p>
              </div>
              <span
                className={cx(
                  "shrink-0 font-mono text-[12px] font-semibold",
                  entry.daysLeft <= 7 ? "text-danger" : entry.daysLeft <= 30 ? "text-warning" : "text-muted"
                )}
              >
                {eolPhrase(entry.daysLeft)}
              </span>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  if (section.type === "learn") {
    return (
      <section key={key} className="mt-7">
        <SectionLabel label={section.label} />
        <p className="mt-3 text-[15px]"><a href={section.url} className="hover:text-accent font-semibold">{section.title}</a></p>
        <p className="text-muted text-[14px] mt-1">{section.question}</p>
      </section>
    );
  }

  if (section.type === "company_radar") {
    return (
      <section key={key} className="mt-7">
        <SectionLabel label={section.label} />
        <ul className="mt-3 space-y-4">
          {section.companies.map(c => (
            <li key={c.name}>
              <div className="font-semibold">{c.name}</div>
              <ul className="mt-1 space-y-1">
                {c.updates.map((u, i) => (
                  <li key={i} className="text-[14px]"><a href={u.url} className="hover:text-accent">{u.title}</a> <span className="text-subtle ml-2 uppercase text-[10px]">{u.kind}</span></li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  if (section.type === "release_radar") {
    return (
      <section key={key} className="mt-7">
        <SectionLabel label={section.label} />
        <ul className="mt-3 space-y-2">
          {section.releases.map(r => (
            <li key={`${r.package}-${r.version}`} className="text-[14px]">
              <a href={r.url} className="font-mono font-semibold hover:text-accent">{r.package} @ {r.version}</a>
              {r.breaking && <span className="ml-2 text-warning uppercase text-[10px]">Breaking</span>}
            </li>
          ))}
        </ul>
      </section>
    );
  }

  return null;
}

export default function IssueView({ issue, className }: { issue: Issue; className?: string }) {
  return (
    <div className={cx("overflow-hidden rounded-2xl border border-line bg-surface shadow-card", className)}>
      {/* The masthead is dark in both themes, as it is in the email. */}
      <div className="bg-fg px-5 py-4 dark:bg-surface-sunken sm:px-8">
        <div className="flex items-center justify-between gap-4">
          <span className="text-[20px] font-bold tracking-tight text-bg dark:text-fg">
            devSig<span className="text-accent-fill">.</span>
          </span>
          <span className="font-mono text-[12px] text-subtle">{formatDate(issue.date)}</span>
        </div>
        <p className="mt-2 truncate font-mono text-[12px] text-subtle">
          <span className="text-accent-fill">$</span> devSig read --issue {issue.date.slice(0, 10)}
        </p>
      </div>

      <div className="px-5 pb-7 pt-6 sm:px-8">
        {issue.intro && <p className="text-[16px] leading-relaxed sm:text-[17px]">{issue.intro}</p>}
        {issue.sections.map(renderSection)}
      </div>
    </div>
  );
}
