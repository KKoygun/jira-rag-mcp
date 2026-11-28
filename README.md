# jira-rag-mcp

[![CI](https://github.com/KKoygun/jira-rag-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/KKoygun/jira-rag-mcp/actions/workflows/ci.yml)

An MCP server that gives an AI assistant QA context: it reads Jira stories, and searches **test cases, past defects and the automated scenarios of your automation repo by meaning** (RAG) to answer the question a tester asks first, *"which acceptance criteria of this story are not tested yet, not automated yet, and did any of them break before?"*

It complements Atlassian's official MCP server: that one reads and edits Jira; this one searches your test knowledge and finds gaps.

**v0.2** checks acceptance criteria against real automation: the Gherkin scenarios of a repository on GitHub (here [Playwright-cucumber-ai-framework](https://github.com/KKoygun/Playwright-cucumber-ai-framework), which automates the same TodoMVC app), next to the Jira test cases.

---

## Example

`check_coverage KAN-10` on the story *"Edit a todo inline"*, against the demo data in a real Jira Cloud project and the automation repo on GitHub. This is the part for the third of its four acceptance criteria, as returned:

```
## AC3: Pressing Escape cancels the edit and keeps the original text
Closest Jira test cases:
1. KAN-11 [Test case · Done · linked to KAN-10] Test: Double-click opens the edit field with the current text  (similarity 0.45)
     (details above)
2. KAN-12 [Test case · Done · linked to KAN-10] Test: Enter saves the edited text  (similarity 0.41)
     (details above)
3. KAN-8 [Test case · Done] Test: Surrounding spaces are removed from a new todo  (similarity 0.32)
     (details above)
Closest automated scenarios:
1. src/features/todo-editing.feature:7 [Automated scenario · @edit @smoke] Editing a Todo Item  (similarity 0.21)
     (details above)
2. src/features/todo-editing.feature:13 [Automated scenario · @regression @edit] Editing a Todo Item Does Not Change the Total Count  (similarity 0.17)
     (details above)
3. src/features/accessibility.feature:9 [Automated scenario · @a11y @regression] Empty todo list  (similarity 0.04)
     Feature: Accessibility
     Then the page should have no new accessibility violations
     https://github.com/KKoygun/Playwright-cucumber-ai-framework/blob/f97591b538b103ccc55af8b598b9e3dd52630521/src/features/accessibility.feature#L9
Related past defects:
1. KAN-13 [Past defect · Done · linked to KAN-10] Escape kept the half-typed text instead of discarding the edit  (similarity 0.69)
     (details above)
2. KAN-9 [Past defect · Done] Pressing Enter on a field with only spaces created an empty todo  (similarity 0.38)
     (details above)
```

Each item's details are printed once, the first time it matches. Earlier in the same output, the two test cases' expected results read *"An edit field appears containing "Buy milk"…"* and *"The item now reads "Buy oat milk""*, both editing scenarios end with *"…and press Enter"*, and KAN-13 reads:

```
1. Double-click an item
2. Type extra characters
3. Press Escape
Expected: The item shows its original text
Actual: The changed text was saved
Root cause: Escape left edit mode, which fired blur, and the blur handler saved the field
```

No test case and no automated scenario presses Escape, and the closest past defect is an Escape bug. The assistant reads that as: **untested, not automated, and it broke before**, the riskiest kind of gap. The `gap_analysis` prompt asks it to do this for every criterion, and to draft the missing test cases and the Gherkin worth automating.

Across the demo stories, the evidence shows all four outcomes: tested and automated (editing with Enter), tested manually only (trimming spaces on add), **automated without a Jira test case** (deleting a todo, KAN-39), and neither (Escape; the filter surviving a reload).

### In practice

Asked in Claude Code (v0.1, before the automation repo was added) to *"do a test gap analysis for KAN-10"*, the assistant called the server five times and answered:

| AC | Criterion | Covered by | Verdict |
|---|---|---|---|
| AC1 | Double-click turns the text into an edit field | KAN-11, on an active item | **Partly covered**: a finished item is never tried, and KAN-14 broke exactly there |
| AC2 | Enter *or leaving the field* saves the *trimmed* text | KAN-12, Enter only | **Partly covered**: leaving the field and trimming are never tested |
| AC3 | Escape cancels and keeps the original text | none | **Not covered**, and KAN-13 broke it before |
| AC4 | Saving empty text deletes the todo | none | **Not covered** |

It also noted that KAN-7 and KAN-8, the blank-input and trimming tests, *"look like matches on wording, but they test the new todo field, not the edit field"*: the case the retrieval alone cannot tell apart, settled by reading the expected results. It then drafted seven test cases, ranked the gaps by risk, and said it created nothing in Jira, since the tools are read-only.

## What the server offers

| | Name | What it does |
|---|---|---|
| Tool | `get_story` | A story with its acceptance criteria and its linked test cases and past defects |
| Tool | `search_stories` | Stories by words and status (JQL; user text is escaped) |
| Tool | `search_test_assets` | **RAG:** test cases, past defects, stories and automated scenarios by meaning and by exact words |
| Tool | `check_coverage` | **RAG:** for each acceptance criterion, the closest Jira test cases, the closest automated scenarios and related past defects in the whole project, linked or not, with steps, expected results and links to the scenario's line |
| Tool | `find_unautomated_tests` | **RAG:** each Jira test case of a story (or the project) next to its closest automated scenarios: the evidence for an automation backlog |
| Tool | `refresh_index` | Re-reads Jira and the automation repo; only changed items are embedded again |
| Prompt | `gap_analysis` | Tells the assistant to combine the tools, judge tested and automated per criterion, and draft what is missing |
| Resource | `jira://{key}` | A story as Markdown, for clients that let you attach context directly |

Everything is read-only: nothing in the server can change a Jira issue or the automation repo.

## How it works

```mermaid
flowchart LR
  client["MCP client<br/>Claude Code · Claude Desktop · Cursor"] <-->|stdio| server

  subgraph server["jira-rag-mcp"]
    tools["Tools · prompt · resource"]
    index["Knowledge index<br/>.index/index.json"]
    bm25["BM25<br/>keywords"]
    vec["Embeddings<br/>all-MiniLM-L6-v2, local"]
    tools --> index
    index --> bm25
    index --> vec
  end

  tools -->|REST v3| jira[("Jira Cloud<br/>stories · test cases · past defects")]
  jira -->|first use / refresh_index| index
  github[("Automation repo on GitHub<br/>Gherkin .feature files")] -->|REST, pinned to a commit| index
```

- **One document per issue and per scenario.** Both are short; splitting them further would cut acceptance criteria or steps away from what they belong to. A scenario keeps its feature name, tags and steps, and is keyed by `path:line`, with a link to that line at the indexed commit.
- **Local embeddings.** `all-MiniLM-L6-v2` runs inside Node (8-bit ONNX, about 23 MB, downloaded once). No API key, no cost, the same vectors on every machine.
- **Hybrid search for Jira issues.** BM25 catches exact terms (`Escape`, `#/active`, `localStorage`), embeddings catch paraphrases (*"page refresh"* ↔ *"reload"*). The two rankings are merged with reciprocal rank fusion, which needs no tuning between their score scales.
- **Embeddings alone for scenarios.** Gherkin steps repeat the same words across scenarios (*"I have added a todo"*, *"todo number 1"*), which BM25 rewards: a question about *"the number of items"* matched *"complete todo number 1"*. On two labelled sets, ranking scenarios by embeddings only did better (see below).
- **Incremental index.** Saved to `.index/` with the sources it was built from; a refresh re-embeds only what changed, and an index built from other sources than configured is rebuilt.
- **How test cases and defects are found.** Stories plus issues labelled `test-case` or `past-defect` (change it with `RAG_JQL`). A plain Jira project has no "Test" issue type, so test cases are Tasks with a label.
- **How scenarios are found.** Every `.feature` file under `AUTOMATION_PATH` in `AUTOMATION_REPO`, read through GitHub's API at one commit (a public repo needs no token), or from a local folder. Background steps are left out: they repeat in every scenario. If the repo cannot be read, the rebuild fails loudly instead of leaving the scenarios out.

## Measured, not assumed

`npm run eval:retrieval` measures retrieval offline (no Jira, no GitHub, no key) against the demo corpus: 36 Jira issues plus the 19 scenarios of the automation repo, from a copy pinned in [`seed/automation`](seed/automation). Most questions are worded differently from what they should find (*"pluralisation bug in the items left label"* → *Footer said "1 items left"*; *"removing finished items in one go"* → *Clear all completed todos*).

| Questions | Ranking | recall@1 | recall@3 | recall@5 | MRR |
|---|---|---|---|---|---|
| **All 32, as served** | hybrid for issues, embeddings for scenarios | **78%** | **86%** | **91%** | **0.83** |
| Jira issues (22) | hybrid | 82% | 91% | 91% | 0.86 |
| Automated scenarios (10) | embeddings | 70% | 75% | 90% | 0.78 |
| Automated scenarios (10) | hybrid | 50% | 80% | 90% | 0.65 |
| Automated scenarios (10) | BM25 | 40% | 55% | 60% | 0.48 |

Pairing each Jira test case with the scenario that automates it, as `find_unautomated_tests` does (7 labelled pairs): embeddings put the right scenario in the top 3 for **7 of 7**, hybrid for 5 of 7; both put it first for 3 of 7. That is why the tool shows three candidates and leaves the call to the assistant.

CI runs the eval and fails if recall@5 as served drops below 85%. The scenario questions and the pairs were written in v0.2 before the runs that measure them; one live run showing a wrong pairing came first, and is why the pairs exist.

What it still misses is honest limits of a small model: *"reopening a finished todo"* does not find *"Unticking a done todo"*, *"line through them"* does not find *"struck through"*, and *"removing finished items in one go"* ranks a filter scenario above *"Clear all completed todos"*.

**Three findings that changed the design:**

1. **Adding the story's title to each test case ("contextual retrieval") did not help.** Recall@5 went up by one question and recall@3 down by one; with 22 questions that is noise. It stays off, and the eval keeps measuring it.
2. **Similarity cannot decide coverage.** Scoring every acceptance criterion against its best test case, a real gap ("Saving an empty text deletes the todo") scored 0.66 against a test about blank input, while covered criteria about `localStorage` scored 0.43. Any threshold would give confident wrong answers. So `check_coverage` returns evidence (expected results, steps, linked or not, related defects) and the assistant judges; the `gap_analysis` prompt tells it not to go by the score.
3. **Keyword search hurts on Gherkin.** Hybrid search, the right choice for Jira issues, put the right scenario first for 5 of 10 questions; embeddings alone for 7, and BM25 alone for 4. Steps like *"todo number 1"* and *"I have added a todo"* repeat across scenarios, so shared words say little. Removing quoted test data from the queries did not change the pairing results, so it was not adopted. Two labelled sets pointing the same way, with a cause that explains it, is why scenarios are ranked by embeddings only; with 10 questions and 7 pairs it is a measured choice, not a benchmark result.

Adding 20 documents to the corpus moved one of the 22 Jira questions (recall@1 86% → 82%), since BM25 statistics are corpus-wide; the v0.1 figures were recall@1 86%, recall@5 91%, MRR 0.88 on Jira issues alone.

Unit and MCP contract tests (61) drive the server through a real MCP client over an in-memory connection, with a fake Jira, a fake GitHub and a fake embedder: the Gherkin parser on the real feature files, both automation sources and their errors, tool and resource listing, input schemas, the index being built once, refreshed incrementally, and rebuilt when its sources change.

## Demo data

`npm run seed:jira` puts a TodoMVC QA history into a Jira project ([`seed/todomvc.ts`](seed/todomvc.ts)): 10 stories, 18 test cases and 8 past defects, each linked to its story. The automation repo has 19 scenarios for the same app. Coverage differs on purpose:

| Story | Test cases | Automated scenarios | Past defects | Gap |
|---|---|---|---|---|
| Edit a todo inline | 2 | 2, Enter only | 2 | Escape untested and not automated; a defect hit it |
| Filter todos by status | 3 | 5 | 1 | "kept after reload" neither tested nor automated; a defect hit exactly that |
| Add a todo item | 4 | 2 | 1 | blank input and trimming tested manually only |
| Delete a todo item | 0 | 1 | 0 | automated, but no Jira test case |
| Search todos by text | 0 | 0 | 0 | new story, nothing covers it |
| five more | 1–2 | 0–2 | 0–1 | tested; toggle all, persistence and the counter have no automated scenario |

Every issue carries the label `rag-demo` and its own `seed-<id>` label, so running the seed again creates nothing. `--dry-run` prints the plan without calling Jira.

## Setup

Requires Node.js 22+ and a Jira Cloud site with an [API token](https://id.atlassian.com/manage-profile/security/api-tokens).

```bash
git clone https://github.com/KKoygun/jira-rag-mcp
cd jira-rag-mcp
npm install
cp .env.example .env          # JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN, JIRA_PROJECT
npm run seed:jira             # optional: the demo data above
npm run build
```

To compare against an automation repo, add to `.env`:

```bash
AUTOMATION_REPO=KKoygun/Playwright-cucumber-ai-framework   # owner/name on GitHub, or a local folder
AUTOMATION_PATH=src/features                               # optional: only .feature files under this folder
AUTOMATION_REF=main                                        # optional: branch, tag or commit (default: the default branch)
GITHUB_TOKEN=                                              # optional: higher rate limit, private repos
```

### Connect it

The server speaks MCP over stdio. Point your client at the built entry point, with an absolute path; it reads `.env` from the project folder itself.

**Claude Code** (the client it was tested with)

```bash
claude mcp add jira-rag -- node /absolute/path/to/jira-rag-mcp/dist/src/index.js
```

Then, in a session in that folder: `/mcp__jira-rag__gap_analysis KAN-10`, or just ask for a gap analysis.

**Claude Desktop, Cursor** and other clients that take a JSON server list (same command, not tested here):

```json
{
  "mcpServers": {
    "jira-rag": {
      "command": "node",
      "args": ["/absolute/path/to/jira-rag-mcp/dist/src/index.js"]
    }
  }
}
```

The first search builds the index (about 3 seconds for the demo data with the automation repo; the model download adds a few seconds the very first time).

## Development

```bash
npm test                  # unit and MCP contract tests, no network
npm run typecheck
npm run eval:retrieval    # retrieval eval on the seed corpus, real model, no Jira
npm start                 # the server from source, over stdio
```

## Limits

- Jira Cloud only (REST v3, API token); no Data Center.
- Automation is read from Gherkin `.feature` files. Playwright or other tests written directly in code are not parsed yet.
- Without `GITHUB_TOKEN`, GitHub allows 60 API calls an hour; a rebuild uses two calls plus one download per feature file.
- The corpus and the question sets are small. The eval shows the search works end to end and where it fails; it is not a benchmark.
- Coverage is judged by the assistant from the evidence, so its quality depends on the model in your client.

## Related repositories

| Repository | Description |
|---|---|
| [Playwright-cucumber-ai-framework](https://github.com/KKoygun/Playwright-cucumber-ai-framework) | UI automation for the same TodoMVC app, with AI agents and a measured healer eval |
| [defect-bridge](https://github.com/KKoygun/defect-bridge) | Posts Allure test failures to the linked Jira tickets and flags regressions |
| [playwright-api-framework](https://github.com/KKoygun/playwright-api-framework) | REST API tests with Zod validation and Pact contract tests |
| [TypeDojo](https://github.com/KKoygun/TypeDojo) | TypeScript curriculum with validated challenges and a recorded AI review eval |
