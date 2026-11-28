import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { parseFeature } from "../src/automation/gherkin.js"
import { automationSource, GitHubSource, LocalSource } from "../src/automation/source.js"
import { docsFromFeatures, FIXTURE_DIR, fixtureFeatures, seedIssues } from "../src/rag/documents.js"
import { KnowledgeIndex } from "../src/rag/knowledgeIndex.js"
import { IndexStore } from "../src/rag/store.js"
import { FakeEmbedder, fakeJira } from "./fakes.js"

const fixture = (name: string) => fs.readFileSync(path.join(FIXTURE_DIR, "src/features", name), "utf-8")

describe("parseFeature", () => {
  it("reads every scenario of a real feature file with its line, tags and steps, skipping the Background", () => {
    const scenarios = parseFeature(fixture("todo.feature"))
    expect(scenarios.map((s) => s.line)).toEqual([12, 18, 27, 33, 43, 53, 61, 69, 80])
    expect(scenarios[4]).toMatchObject({
      feature: "TodoMVC Task Management",
      name: "Delete a todo item",
      tags: ["@regression", "@delete"],
      steps: [
        'Given I have added a todo "Buy groceries"',
        'And I have added a todo "Walk the dog"',
        "When I delete todo number 1",
        "Then I should see 1 todo item",
        'And the todo "Walk the dog" should be visible',
      ],
    })
    expect(scenarios.flatMap((s) => s.steps)).not.toContain("Given I am on the TodoMVC application")
  })

  it("gives feature tags to every scenario and keeps a doc string with its step", () => {
    const [, create] = parseFeature(fixture("api.feature"))
    expect(create!.tags).toEqual(["@api", "@regression"])
    expect(create!.steps[0]).toBe('When I send a POST request to "/posts" with body:')
    expect(create!.steps[1]).toContain('"title": "Portfolio showcase"')
  })

  it("reads a Scenario Outline with its Examples, and ignores comments", () => {
    const text = [
      "@ui",
      "Feature: Login",
      "  # a comment, not a step",
      "  @smoke",
      "  Scenario Outline: Sign in as <role>",
      "    Given I sign in as <role>",
      "    Then I see the <page>",
      "    Examples:",
      "      | role  | page      |",
      "      | admin | dashboard |",
    ].join("\n")
    expect(parseFeature(text)).toEqual([
      {
        feature: "Login",
        name: "Sign in as <role>",
        tags: ["@ui", "@smoke"],
        steps: ["Given I sign in as <role>", "Then I see the <page>"],
        line: 5,
        outline: true,
        examples: ["| role  | page      |", "| admin | dashboard |"],
      },
    ])
  })
})

describe("scenario documents", () => {
  it("keys each scenario by path and line, links to that line, and keeps feature and steps in its text", () => {
    const docs = docsFromFeatures([{ path: "src/features/todo-editing.feature", text: fixture("todo-editing.feature"), url: "https://github.com/o/r/blob/abc/src/features/todo-editing.feature" }])
    expect(docs[0]).toMatchObject({
      key: "src/features/todo-editing.feature:7",
      kind: "automated-test",
      title: "Editing a Todo Item",
      status: "@edit @smoke",
      url: "https://github.com/o/r/blob/abc/src/features/todo-editing.feature#L7",
    })
    expect(docs[0]!.text).toBe(
      'Automated scenario: Editing a Todo Item\nFeature: Todo Editing\nGiven I have added a todo "Buy milk"\nWhen I double-click the todo "Buy milk" and type "Buy eggs" and press Enter\nThen the todo "Buy eggs" should be visible'
    )
  })

  it("finds all 19 scenarios of the pinned fixture", () => {
    expect(docsFromFeatures(fixtureFeatures())).toHaveLength(19)
  })
})

// Answers GitHub's API and raw URLs from a fake repository
function fakeGitHub(files: Record<string, string>, status = 200) {
  const urls: string[] = []
  const auth: (string | undefined)[] = []
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url)
    urls.push(u)
    auth.push((init?.headers as Record<string, string> | undefined)?.Authorization)
    if (status !== 200) return new Response("{}", { status })
    if (u.includes("/commits/")) return new Response(JSON.stringify({ sha: "f97591b538b103ccc55af8b598b9e3dd52630521" }))
    if (u.includes("/git/trees/")) {
      const tree = [...Object.keys(files).map((p) => ({ path: p, type: "blob" })), { path: "src", type: "tree" }]
      return new Response(JSON.stringify({ tree }))
    }
    const p = u.split("/f97591b538b103ccc55af8b598b9e3dd52630521/")[1]!
    return new Response(files[p] ?? "", { status: files[p] === undefined ? 404 : 200 })
  }) as typeof fetch
  return { fn, urls, auth }
}

describe("GitHubSource", () => {
  const files = {
    "src/features/todo.feature": fixture("todo.feature"),
    "other/legacy.feature": "Feature: Old\n  Scenario: Gone\n    Given nothing",
    "README.md": "# not a feature",
  }

  it("pins the ref to a commit, keeps .feature files under the folder, and links to that commit", async () => {
    const { fn, urls } = fakeGitHub(files)
    const source = new GitHubSource("KKoygun/automation", "main", "src/features", undefined, fn)
    const listed = await source.list()

    expect(urls[0]).toBe("https://api.github.com/repos/KKoygun/automation/commits/main")
    expect(listed.map((f) => f.path)).toEqual(["src/features/todo.feature"])
    expect(listed[0]!.url).toBe("https://github.com/KKoygun/automation/blob/f97591b538b103ccc55af8b598b9e3dd52630521/src/features/todo.feature")
    expect(source.label).toBe("KKoygun/automation@f97591b")
    expect(source.id).toBe("KKoygun/automation/src/features")
  })

  it("sends GITHUB_TOKEN when there is one, and nothing otherwise", async () => {
    const withToken = fakeGitHub(files)
    await new GitHubSource("o/r", "HEAD", "", "ghp_x", withToken.fn).list()
    expect(withToken.auth.every((a) => a === "Bearer ghp_x")).toBe(true)

    const without = fakeGitHub(files)
    await new GitHubSource("o/r", "HEAD", "", undefined, without.fn).list()
    expect(without.auth.every((a) => a === undefined)).toBe(true)
  })

  it("explains a missing repo and a rate limit", async () => {
    await expect(new GitHubSource("o/missing", "HEAD", "", undefined, fakeGitHub({}, 404).fn).list()).rejects.toThrow(/o\/missing or ref "HEAD" not found/)
    await expect(new GitHubSource("o/r", "HEAD", "", undefined, fakeGitHub({}, 403).fn).list()).rejects.toThrow(/rate limit.*GITHUB_TOKEN/)
  })
})

describe("LocalSource and automationSource", () => {
  it("reads .feature files from a folder with repo-relative paths", async () => {
    const listed = await new LocalSource(FIXTURE_DIR, "src/features").list()
    expect(listed.map((f) => f.path)).toEqual([
      "src/features/accessibility.feature",
      "src/features/api.feature",
      "src/features/filter-todos-generated.feature",
      "src/features/todo-editing.feature",
      "src/features/todo.feature",
    ])
  })

  it("fails on a folder that does not exist", async () => {
    await expect(new LocalSource(path.join(os.tmpdir(), "no-such-repo-xyz")).list()).rejects.toThrow(/Automation folder not found/)
  })

  it("picks GitHub for owner/name and a folder for a path, and nothing when unset", () => {
    expect(automationSource({ AUTOMATION_REPO: "KKoygun/Playwright-cucumber-ai-framework" })).toBeInstanceOf(GitHubSource)
    expect(automationSource({ AUTOMATION_REPO: FIXTURE_DIR })).toBeInstanceOf(LocalSource)
    expect(automationSource({})).toBeUndefined()
  })
})

describe("IndexStore with an automation repo", () => {
  const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rag-")), "index.json")

  it("indexes Jira issues and scenarios together, and records both sources", async () => {
    const index = await new IndexStore(fakeJira(seedIssues()), "corpus", new FakeEmbedder(), null, new LocalSource(FIXTURE_DIR)).get()
    expect(index.size).toBe(36 + 19)
    expect(index.sources).toEqual(["jira: corpus", `automation: ${FIXTURE_DIR}@local`])
  })

  it("rebuilds a saved index that was made without the automation repo now configured", async () => {
    const file = tempFile()
    const embedder = new FakeEmbedder()
    await new IndexStore(fakeJira(seedIssues()), "corpus", embedder, file).get()
    expect(KnowledgeIndex.load(file, embedder)?.size).toBe(36)

    const index = await new IndexStore(fakeJira(seedIssues()), "corpus", embedder, file, new LocalSource(FIXTURE_DIR)).get()
    expect(index.size).toBe(55)
  })

  it("fails loudly when the automation repo cannot be read, keeping the index in use", async () => {
    const broken = { id: "o/r", label: "o/r@HEAD", list: async () => Promise.reject(new Error("GitHub refused the request (403)")) }
    const empty = { id: "o/r", label: "o/r@HEAD", list: async () => [] }
    const good = new IndexStore(fakeJira(seedIssues()), "corpus", new FakeEmbedder(), null, broken)
    await expect(good.get()).rejects.toThrow(/403/)

    const noScenarios = new IndexStore(fakeJira(seedIssues()), "corpus", new FakeEmbedder(), null, empty)
    await expect(noScenarios.get()).rejects.toThrow(/No Gherkin scenarios found in o\/r@HEAD/)
  })
})
