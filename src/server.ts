import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { JiraReader } from "./jira/client.js"
import { IndexStore } from "./rag/store.js"
import { registerJiraTools } from "./tools/jiraTools.js"
import { registerRagTools } from "./tools/ragTools.js"

export interface ServerDeps {
  jira: JiraReader
  project: string
  store: IndexStore
}

// Builds the server without a transport, so tests can connect a client in memory
export function createServer(deps: ServerDeps): McpServer {
  const server = new McpServer({ name: "jira-rag-mcp", version: "0.2.0" })
  registerJiraTools(server, deps.jira, deps.project)
  registerRagTools(server, deps.jira, deps.store)

  server.registerPrompt(
    "gap_analysis",
    {
      title: "Test gap analysis for a story",
      description: "Checks each acceptance criterion of a story against Jira test cases, automated scenarios and past defects, and drafts what is missing.",
      argsSchema: { key: z.string().describe("Story key, e.g. KAN-10") },
    },
    ({ key }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Do a test gap analysis for ${key}.`,
              `1. Call get_story for ${key}, then check_coverage for ${key}.`,
              "2. For each acceptance criterion, decide from the steps and expected results, not from the similarity score, two things: is it checked by a Jira test case (covered, partly, not), and is it checked by an automated scenario (automated, partly, not)? check_coverage only shows automated scenarios when an automation repo is indexed; if it shows none, say automation was not checked.",
              "3. Point out criteria that a past defect already broke but no automated scenario guards; those are the riskiest gaps. Then those tested only manually: the automation backlog.",
              "4. Answer with a table (criterion · test case · automation · evidence by issue key or file:line), then draft the missing test cases, and Gherkin for the scenarios worth automating.",
              "5. If a browser tool such as Playwright MCP is available, offer to check one uncovered criterion against the running app.",
            ].join("\n"),
          },
        },
      ],
    })
  )

  return server
}
