#!/usr/bin/env node
// stdio entry point for MCP clients (Claude Code, Claude Desktop, Cursor).
// stdout carries the protocol, so nothing else may print there: logs go to stderr.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import path from "node:path"
import dotenv from "dotenv"
import { loadConfig } from "./config.js"
import { PROJECT_ROOT } from "./paths.js"
import { automationSource } from "./automation/source.js"
import { JiraClient } from "./jira/client.js"
import { LocalEmbedder } from "./rag/embedder.js"
import { defaultJql, IndexStore } from "./rag/store.js"
import { createServer } from "./server.js"

async function main(): Promise<void> {
  // The client decides the working directory, so .env is read from the project folder
  dotenv.config({ path: path.join(PROJECT_ROOT, ".env"), quiet: true })
  const config = loadConfig()
  const jira = new JiraClient(config.jira)
  const automation = automationSource(process.env)
  const store = new IndexStore(jira, process.env.RAG_JQL || defaultJql(config.project), new LocalEmbedder(), undefined, automation)
  const server = createServer({ jira, project: config.project, store })
  await server.connect(new StdioServerTransport())
  console.error(`jira-rag-mcp ready · ${config.jira.baseUrl} · project ${config.project}${automation ? ` · automation ${automation.id}` : ""}`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
