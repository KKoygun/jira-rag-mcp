// Reads the scenarios out of a Gherkin .feature file: enough structure for search,
// not a full Gherkin implementation. Background steps are left out on purpose: they
// repeat in every scenario ("Given I am on the app") and would only add noise.

export interface Scenario {
  feature: string
  name: string
  // Feature tags and the scenario's own, in that order
  tags: string[]
  steps: string[]
  // 1-based line of the Scenario keyword, for links to the file
  line: number
  outline: boolean
  examples: string[]
}

const STEP = /^(Given|When|Then|And|But|\*)\s/
const SCENARIO = /^(Scenario Outline|Scenario Template|Scenario|Example):\s*(.*)$/

export function parseFeature(text: string): Scenario[] {
  const scenarios: Scenario[] = []
  let feature = ""
  let featureTags: string[] = []
  let pendingTags: string[] = []
  let current: Scenario | undefined
  let section: "none" | "background" | "scenario" | "examples" = "none"
  let docString: string | null = null

  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim()

    // A doc string belongs to the step before it; its lines are kept as they are
    if (docString !== null) {
      if (line === docString) docString = null
      else if (current && section === "scenario" && line) current.steps.push(`  ${line}`)
      return
    }
    if (line === '"""' || line === "```") {
      docString = line
      return
    }
    if (!line || line.startsWith("#")) return

    if (line.startsWith("@")) {
      pendingTags.push(...line.split(/\s+/).filter((t) => t.startsWith("@")))
      return
    }

    const featureMatch = line.match(/^Feature:\s*(.*)$/)
    if (featureMatch) {
      feature = featureMatch[1]!
      featureTags = pendingTags
      pendingTags = []
      section = "none"
      return
    }
    if (/^(Background|Rule):/.test(line)) {
      // Tags above a Rule apply to its scenarios; a Background has none
      if (line.startsWith("Rule:")) featureTags = [...featureTags, ...pendingTags]
      pendingTags = []
      section = line.startsWith("Background:") ? "background" : "none"
      return
    }

    const scenarioMatch = line.match(SCENARIO)
    if (scenarioMatch) {
      current = {
        feature,
        name: scenarioMatch[2]!,
        tags: [...featureTags, ...pendingTags],
        steps: [],
        line: i + 1,
        outline: scenarioMatch[1] !== "Scenario" && scenarioMatch[1] !== "Example",
        examples: [],
      }
      scenarios.push(current)
      pendingTags = []
      section = "scenario"
      return
    }
    if (/^(Examples|Scenarios):/.test(line)) {
      pendingTags = []
      section = "examples"
      return
    }

    if (!current) return
    if (section === "scenario" && (STEP.test(line) || line.startsWith("|"))) current.steps.push(line.startsWith("|") ? `  ${line}` : line)
    else if (section === "examples" && line.startsWith("|")) current.examples.push(line)
  })

  return scenarios
}
