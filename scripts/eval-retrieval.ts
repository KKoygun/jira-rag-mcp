// Measures retrieval on the seed corpus and the automation fixture, offline: no Jira, no GitHub,
// no API key.
//   npm run eval:retrieval                      the tables below
//   npm run eval:retrieval -- --min-recall=0.9  exit 1 if recall@5 as served, over all questions, is below 0.9 (CI)
import fs from "node:fs"
import path from "node:path"
import { seedDocs } from "../src/rag/documents.js"
import { PROJECT_ROOT } from "../src/paths.js"
import { LocalEmbedder } from "../src/rag/embedder.js"
import { evaluate, ModeResult, Question } from "../src/rag/evaluate.js"
import { KnowledgeIndex, Mode } from "../src/rag/knowledgeIndex.js"

const pct = (x: number) => `${Math.round(x * 100)}%`.padStart(5)
const row = (label: string, r: ModeResult) =>
  `${label.padEnd(24)} ${r.mode.padEnd(8)}   ${pct(r.recall[1])}    ${pct(r.recall[3])}    ${pct(r.recall[5])}   ${r.mrr.toFixed(2)}`

const read = <T>(file: string): T => JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "evals/retrieval", file), "utf-8")) as T

async function main(): Promise<void> {
  const { questions } = read<{ questions: Question[] }>("questions.json")
  const { pairs } = read<{ pairs: { test: string; expected: string[] }[] }>("pairs.json")
  const jiraQuestions = questions.filter((q) => q.kind !== "automated-test")
  const automationQuestions = questions.filter((q) => q.kind === "automated-test")

  const embedder = new LocalEmbedder()
  // plain is what the server uses; contextual is kept as a measured alternative
  const docs = seedDocs()
  const index = await KnowledgeIndex.build(docs, embedder)
  const contextual = await KnowledgeIndex.build(seedDocs({ contextual: true }), embedder)
  console.log(`Retrieval eval · ${questions.length} questions · ${pairs.length} test case pairs · ${index.size} documents`)
  console.log(`"served" ranks Jira issues with hybrid search and automated scenarios with embeddings only, as the server does\n`)
  console.log("questions                mode     recall@1 recall@3 recall@5   MRR")

  let served: ModeResult | undefined
  for (const [label, set, idx, modes] of [
    [`all (${questions.length})`, questions, index, ["served"]],
    [`Jira issues (${jiraQuestions.length})`, jiraQuestions, index, ["hybrid", "vector", "keyword"]],
    [`automation (${automationQuestions.length})`, automationQuestions, index, ["hybrid", "vector", "keyword"]],
    [`Jira, contextual`, jiraQuestions, contextual, ["hybrid", "vector", "keyword"]],
  ] as const) {
    for (const mode of modes as readonly (Mode | "served")[]) {
      const r = await evaluate(idx, [...set], mode)
      if (mode === "served") served = r
      console.log(row(label, r))
    }
    console.log()
  }

  // Test case → automated scenario, as find_unautomated_tests asks it: the test's own text is the query
  console.log(`test case → scenario (${pairs.length})   first    top 3`)
  for (const mode of ["vector", "hybrid"] as Mode[]) {
    let first = 0
    let top3 = 0
    for (const p of pairs) {
      const test = docs.find((d) => d.seedId === p.test)!
      const got = (await index.search(test.text, { k: 3, kinds: ["automated-test"], mode })).map((h) => h.doc.key)
      if (p.expected.includes(got[0]!)) first++
      if (got.some((g) => p.expected.includes(g))) top3++
    }
    console.log(`${(mode === "vector" ? "vector (served)" : mode).padEnd(24)} ${`${first}/${pairs.length}`.padStart(5)}    ${`${top3}/${pairs.length}`.padStart(5)}`)
  }
  console.log()

  if (served?.misses.length) {
    console.log("As served: not all expected items in the top 3")
    for (const m of served.misses) console.log(`  "${m.q}"  expected ${m.expected.join(",")}  got ${m.got.join(",")}`)
  }

  const minArg = process.argv.find((a) => a.startsWith("--min-recall="))
  if (minArg && served) {
    const min = Number(minArg.split("=")[1])
    if (served.recall[5] < min) {
      console.error(`\nRecall@5 as served ${pct(served.recall[5]).trim()} is below ${pct(min).trim()}`)
      process.exit(1)
    }
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
