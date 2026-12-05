import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { JiraReader } from "../jira/client.js"
import { AssetKind, Doc, KIND_LABEL } from "../rag/documents.js"
import { Hit, KnowledgeIndex } from "../rag/knowledgeIndex.js"
import { IndexStore } from "../rag/store.js"
import { findIssue } from "./jiraTools.js"

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] })
const failure = (value: string) => ({ ...text(value), isError: true })

// The description without its title line, indented. Test cases and defects are short, and their
// expected result is what tells whether a criterion is really checked, so the limit is generous.
function body(doc: Doc, maxLines = 14): string {
  const lines = doc.text.split("\n").slice(1).filter((l) => l.trim())
  const shown = lines.slice(0, maxLines).map((l) => `     ${l}`)
  return [...shown, ...(lines.length > maxLines ? ["     …"] : [])].join("\n")
}

function formatHit(hit: Hit, rank: number, linkedTo?: string): string {
  const d = hit.doc
  const linked = linkedTo && d.stories.includes(linkedTo) ? ` · linked to ${linkedTo}` : ""
  return `${rank}. ${d.key} [${KIND_LABEL[d.kind]} · ${d.status}${linked}] ${d.title}  (similarity ${hit.similarity.toFixed(2)})`
}

// Prints each document's details once, then refers back to them; an issue or scenario often
// matches several criteria, and repeating it would only fill the assistant's context
function printer(linkedTo?: string) {
  const shown = new Set<string>()
  return (h: Hit, rank: number) => {
    const head = formatHit(h, rank, linkedTo)
    if (shown.has(h.doc.key)) return `${head}\n     (details above)`
    shown.add(h.doc.key)
    return `${head}\n${body(h.doc)}${h.doc.kind === "automated-test" ? `\n     ${h.doc.url}` : ""}`
  }
}

function indexLine(index: KnowledgeIndex): string {
  const count = (kind: AssetKind) => index.docs.filter((d) => d.kind === kind).length
  const scenarios = count("automated-test")
  return `index built ${index.builtAt}: ${count("story")} stories, ${count("test-case")} test cases, ${count("past-defect")} past defects` +
    (scenarios ? `, ${scenarios} automated scenarios` : ", no automation repo configured") +
    (index.sources.length ? `\nsources: ${index.sources.join(" · ")}` : "")
}

// "Acceptance criteria" bullets from a story description; the whole description when there are none
export function acceptanceCriteria(description: string): string[] {
  const lines = description.split("\n")
  const start = lines.findIndex((l) => /^acceptance criteria/i.test(l.trim()))
  if (start !== -1) {
    const items: string[] = []
    for (const line of lines.slice(start + 1)) {
      if (/^\s*(-|\d+\.)\s+/.test(line)) items.push(line.replace(/^\s*(-|\d+\.)\s+/, "").trim())
      else if (items.length) break
    }
    if (items.length) return items
  }
  return description.trim() ? [description.trim()] : []
}

export function registerRagTools(server: McpServer, jira: JiraReader, store: IndexStore): void {
  server.registerTool(
    "search_test_assets",
    {
      title: "Search test cases, past defects, stories and automated scenarios",
      description:
        "Semantic and keyword search over the project's Jira test cases, past defects and stories, and the Gherkin scenarios of the automation repo when one is configured. Finds matches by meaning, so \"page refresh\" also finds \"reload\". Use it to answer \"is this already tested?\", \"is it automated?\" or \"did this break before?\".",
      inputSchema: {
        query: z.string().min(2).describe("What to look for, in plain words"),
        kind: z.enum(["any", "test-case", "past-defect", "story", "automated-test"]).default("any"),
        limit: z.number().int().min(1).max(10).default(5),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ query, kind, limit }) => {
      const index = await store.get()
      const hits = await index.search(query, { k: limit, ...(kind !== "any" ? { kinds: [kind] } : {}) })
      if (!hits.length) return text("Nothing found.")
      return text(hits.map((h, i) => `${formatHit(h, i + 1)}\n${body(h.doc)}\n     ${h.doc.url}`).join("\n"))
    }
  )

  server.registerTool(
    "check_coverage",
    {
      title: "Find tests, automated scenarios and past defects for each acceptance criterion",
      description:
        "For each acceptance criterion of a story, finds the closest Jira test cases, the closest automated scenarios from the automation repo, and related past defects, linked or not, with their steps and expected results. It gives evidence, not a verdict: similar wording does not mean a test checks the criterion, so read the steps and expected results before calling something covered or automated.",
      inputSchema: {
        key: z.string().describe("Story key, e.g. KAN-10"),
        tests_per_criterion: z.number().int().min(1).max(5).default(3),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ key, tests_per_criterion }) => {
      const k = key.trim().toUpperCase()
      const story = await findIssue(jira, k)
      if ("error" in story) return failure(story.error)
      const criteria = acceptanceCriteria(story.description)
      if (!criteria.length) return failure(`${k} has no description to check against.`)
      const index = await store.get()
      const automated = index.docs.some((d) => d.kind === "automated-test")

      const sections: string[] = [`# Coverage evidence for ${k}: ${story.summary}`, `${criteria.length} acceptance criteria · ${indexLine(index)}`]
      const entry = printer(k)
      for (const [i, criterion] of criteria.entries()) {
        const tests = await index.search(criterion, { k: tests_per_criterion, kinds: ["test-case"] })
        const scenarios = automated ? await index.search(criterion, { k: 3, kinds: ["automated-test"] }) : []
        const defects = (await index.search(criterion, { k: 2, kinds: ["past-defect"] })).filter((h) => h.similarity >= 0.3)
        sections.push(
          "",
          `## AC${i + 1}: ${criterion}`,
          "Closest Jira test cases:",
          ...tests.map((h, r) => entry(h, r + 1)),
          ...(automated ? ["Closest automated scenarios:", ...scenarios.map((h, r) => entry(h, r + 1))] : []),
          defects.length ? "Related past defects:" : "Related past defects: none close",
          ...defects.map((h, r) => entry(h, r + 1))
        )
      }
      return text(sections.join("\n"))
    }
  )

  server.registerTool(
    "find_unautomated_tests",
    {
      title: "Pair Jira test cases with the closest automated scenarios",
      description:
        "Lists Jira test cases, for one story or the whole project, each with the closest Gherkin scenarios from the automation repo. Use it to build an automation backlog: decide from the steps, not the similarity score, which test cases have no automated scenario doing the same check.",
      inputSchema: {
        story: z.string().optional().describe("Only test cases linked to this story, e.g. KAN-10"),
        scenarios_per_test: z.number().int().min(1).max(3).default(3),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ story, scenarios_per_test }) => {
      const index = await store.get()
      if (!index.docs.some((d) => d.kind === "automated-test")) {
        return failure("No automation repo is indexed. Set AUTOMATION_REPO (owner/name on GitHub, or a local folder) and call refresh_index.")
      }
      const s = story?.trim().toUpperCase()
      const tests = index.docs.filter((d) => d.kind === "test-case" && (!s || d.stories.includes(s)))
      if (!tests.length) return failure(s ? `No Jira test cases are linked to ${s}.` : "The index has no Jira test cases.")

      const sections = [`# Jira test cases and their closest automated scenarios${s ? ` for ${s}` : ""}`, `${tests.length} test cases · ${indexLine(index)}`]
      const entry = printer()
      for (const test of tests) {
        // The test's own text is the query: its steps and expected result, not just the title
        const hits = await index.search(test.text, { k: scenarios_per_test, kinds: ["automated-test"] })
        sections.push(
          "",
          `## ${test.key}: ${test.title}${test.stories.length ? ` (story ${test.stories.join(", ")})` : ""}`,
          body(test),
          "Closest automated scenarios:",
          ...hits.map((h, r) => entry(h, r + 1))
        )
      }
      return text(sections.join("\n"))
    }
  )

  server.registerTool(
    "refresh_index",
    {
      title: "Re-read Jira and the automation repo into the search index",
      description: "Rebuilds the search index from Jira, and from the automation repo when one is configured, after issues or scenarios changed. Only changed items are embedded again. Writes a local cache file; changes nothing in Jira or the repo.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      const index = await store.refresh()
      return text(`Index rebuilt with ${index.size} items: ${indexLine(index).replace(/^index built \S+: /, "")}`)
    }
  )
}
