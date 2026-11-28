import fs from "node:fs"
import path from "node:path"

export interface FeatureFile {
  // Path inside the repository, e.g. src/features/todo.feature
  path: string
  text: string
  // Where a reader can open it; a line anchor is added per scenario
  url: string
}

export interface AutomationSource {
  // Stable identity of the source (repository or folder), so a saved index can be matched to it
  readonly id: string
  // Shown in tool output so the reader knows what was indexed, e.g. "owner/repo@f97591b"
  readonly label: string
  list(): Promise<FeatureFile[]>
}

type Fetch = typeof fetch

// Feature files from a GitHub repository, read through the REST API. The ref is resolved to
// a commit first, so every link in the index points at the exact version that was indexed.
// A public repository needs no token; GITHUB_TOKEN raises the rate limit and allows private ones.
export class GitHubSource implements AutomationSource {
  readonly id: string
  label: string

  constructor(
    private readonly repo: string,
    private readonly ref = "HEAD",
    private readonly dir = "",
    private readonly token?: string,
    private readonly fetchFn: Fetch = fetch
  ) {
    this.id = dir ? `${repo}/${dir}` : repo
    this.label = `${repo}@${ref}`
  }

  async list(): Promise<FeatureFile[]> {
    const commit = await this.json<{ sha: string }>(`https://api.github.com/repos/${this.repo}/commits/${encodeURIComponent(this.ref)}`)
    const sha = commit.sha
    this.label = `${this.repo}@${sha.slice(0, 7)}`

    const tree = await this.json<{ tree: { path: string; type: string }[]; truncated?: boolean }>(
      `https://api.github.com/repos/${this.repo}/git/trees/${sha}?recursive=1`
    )
    const prefix = this.dir.replace(/^\/|\/$/g, "")
    const paths = tree.tree
      .filter((e) => e.type === "blob" && e.path.endsWith(".feature") && (!prefix || e.path.startsWith(`${prefix}/`)))
      .map((e) => e.path)
      .sort()

    return Promise.all(
      paths.map(async (p) => ({
        path: p,
        text: await this.text(`https://raw.githubusercontent.com/${this.repo}/${sha}/${p}`),
        url: `https://github.com/${this.repo}/blob/${sha}/${p}`,
      }))
    )
  }

  private headers(): Record<string, string> {
    return this.token ? { Authorization: `Bearer ${this.token}` } : {}
  }

  private async text(url: string): Promise<string> {
    const response = await this.fetchFn(url, { headers: this.headers() })
    if (response.status === 404) throw new Error(`Automation repo ${this.repo} or ref "${this.ref}" not found (private repos need GITHUB_TOKEN).`)
    if (response.status === 403 || response.status === 429) {
      throw new Error(`GitHub refused the request (${response.status}), most likely the rate limit for calls without a token. Set GITHUB_TOKEN.`)
    }
    if (!response.ok) throw new Error(`GitHub returned ${response.status} for ${url}`)
    return response.text()
  }

  private async json<T>(url: string): Promise<T> {
    return JSON.parse(await this.text(url)) as T
  }
}

// Feature files from a folder on disk, e.g. a checked-out automation repo
export class LocalSource implements AutomationSource {
  readonly id: string
  readonly label: string

  constructor(private readonly root: string, private readonly dir = "") {
    this.id = path.resolve(root, dir)
    this.label = this.id
  }

  async list(): Promise<FeatureFile[]> {
    const start = path.join(this.root, this.dir)
    if (!fs.existsSync(start)) throw new Error(`Automation folder not found: ${start}`)
    const files: FeatureFile[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.name.endsWith(".feature")) {
          const rel = path.relative(this.root, full).split(path.sep).join("/")
          files.push({ path: rel, text: fs.readFileSync(full, "utf-8"), url: rel })
        }
      }
    }
    walk(start)
    return files
  }
}

// AUTOMATION_REPO is either owner/name on GitHub or a local folder
export function automationSource(env: NodeJS.ProcessEnv): AutomationSource | undefined {
  const repo = env.AUTOMATION_REPO?.trim()
  if (!repo) return undefined
  const dir = env.AUTOMATION_PATH?.trim() ?? ""
  if (/^[\w.-]+\/[\w.-]+$/.test(repo) && !fs.existsSync(repo)) {
    return new GitHubSource(repo, env.AUTOMATION_REF?.trim() || "HEAD", dir, env.GITHUB_TOKEN?.trim() || undefined)
  }
  return new LocalSource(repo, dir)
}
