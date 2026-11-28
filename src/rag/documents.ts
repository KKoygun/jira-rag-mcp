import fs from "node:fs"
import path from "node:path"
import { parseFeature } from "../automation/gherkin.js"
import { FeatureFile } from "../automation/source.js"
import { toAdf, adfToText } from "../jira/adf.js"
import { JiraIssue } from "../jira/client.js"
import { PROJECT_ROOT } from "../paths.js"
import { IssueKind, kindOf } from "../tools/jiraTools.js"
import { plan } from "../../seed/plan.js"

// Jira issues plus the automated scenarios from the automation repo
export type AssetKind = IssueKind | "automated-test"

// One searchable unit per Jira issue or per scenario. Both are short, so splitting them
// further would only cut acceptance criteria or steps away from what they belong to.
export interface Doc {
  // Issue key, or path:line for a scenario
  key: string
  kind: AssetKind
  title: string
  // Jira status; for a scenario its tags
  status: string
  url: string
  // Stories this test case or defect is linked to, by key
  stories: string[]
  // seed-<id> label when the issue came from the demo seed; the eval matches on it
  seedId?: string
  text: string
}

export const KIND_LABEL: Record<AssetKind, string> = {
  story: "Story",
  "test-case": "Test case",
  "past-defect": "Past defect",
  "automated-test": "Automated scenario",
  other: "Issue",
}

// contextual: a test case or defect also carries the titles of the stories it is linked to
// ("contextual retrieval"). Off by default: on the seed corpus it moved recall@5 up and
// recall@3 down by one question each, so it did not earn its place. npm run eval:retrieval
// still measures both.
export function docsFromIssues(issues: JiraIssue[], { contextual = false } = {}): Doc[] {
  const stories = new Map(issues.filter((i) => kindOf(i) === "story").map((i) => [i.key, i.summary]))

  return issues.map((issue) => {
    const kind = kindOf(issue)
    const seed = issue.labels.find((l) => l.startsWith("seed-"))
    const linkedStories = kind === "story" ? [] : issue.links.map((l) => l.key).filter((k) => stories.has(k))
    const context = contextual ? linkedStories.map((k) => `Story: ${stories.get(k)}\n`).join("") : ""
    return {
      key: issue.key,
      kind,
      title: issue.summary,
      status: issue.status,
      url: issue.url,
      stories: linkedStories,
      ...(seed ? { seedId: seed.slice("seed-".length) } : {}),
      // The kind and title lead, so a query like "test for ..." can match on them too
      text: `${context}${KIND_LABEL[kind]}: ${issue.summary}\n${issue.description}`.trim(),
    }
  })
}

// One document per scenario. The feature name is kept, since a scenario title alone is often
// vague ("Return to all todos view" only makes sense under its feature).
export function docsFromFeatures(files: FeatureFile[]): Doc[] {
  return files.flatMap((file) =>
    parseFeature(file.text).map((s) => {
      const examples = s.examples.length ? `\nExamples:\n${s.examples.join("\n")}` : ""
      return {
        key: `${file.path}:${s.line}`,
        kind: "automated-test" as const,
        title: s.name,
        status: s.tags.join(" ") || "no tags",
        url: `${file.url}#L${s.line}`,
        stories: [],
        text: `${KIND_LABEL["automated-test"]}: ${s.name}\nFeature: ${s.feature}\n${s.steps.join("\n")}${examples}`.trim(),
      }
    })
  )
}

// The demo corpus straight from seed/todomvc.ts, shaped the way Jira returns it, links included.
// The retrieval eval and CI use it, so they run offline and give the same result every time.
export function seedIssues(): JiraIssue[] {
  return plan().map((item) => ({
    key: item.seedId.toUpperCase(),
    type: item.type,
    summary: item.summary,
    status: item.status,
    statusCategory: item.status === "Done" ? "done" : "new",
    labels: item.labels,
    description: adfToText(toAdf(item.description)),
    links: item.storySeedId ? [{ type: "relates to", direction: "outward", key: item.storySeedId.toUpperCase(), summary: "" }] : [],
    url: "",
  }))
}

// The feature files of KKoygun/Playwright-cucumber-ai-framework at a pinned commit, kept in
// seed/automation so the eval and tests do not depend on GitHub. Same paths as in that repo.
export const FIXTURE_DIR = path.join(PROJECT_ROOT, "seed", "automation")

export function fixtureFeatures(): FeatureFile[] {
  const files: FeatureFile[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith(".feature")) {
        const rel = path.relative(FIXTURE_DIR, full).split(path.sep).join("/")
        files.push({ path: rel, text: fs.readFileSync(full, "utf-8"), url: rel })
      }
    }
  }
  walk(FIXTURE_DIR)
  return files
}

export function seedDocs(opts: { contextual?: boolean; automation?: boolean } = {}): Doc[] {
  const { automation = true, ...rest } = opts
  return [...docsFromIssues(seedIssues(), rest), ...(automation ? docsFromFeatures(fixtureFeatures()) : [])]
}
