import { spawnSync } from "node:child_process"
import { resolve } from "node:path"

const cwd = resolve(import.meta.dir, "..")
const result = spawnSync("npm", ["pack", "--dry-run", "--json"], { cwd, encoding: "utf8" })

if (result.status !== 0) {
  throw new Error(result.stderr || result.stdout || "npm pack --dry-run failed")
}

const [archive] = JSON.parse(result.stdout) as Array<{ files: Array<{ path: string }> }>
const included = new Set(archive.files.map((file) => file.path))
const required = [
  "package.json", "README.md", "README.ru.md", "CHANGELOG.md", "RELEASE.md", "COMPATIBILITY.md", "TROUBLESHOOTING.md",
  "src/index.ts", "src/rpc.ts", "src/tui.ts",
  "gui/plugin.toml", "gui/init.ts", "gui/tsconfig.json", "gui/locales/en.json", "gui/locales/ru.json",
  "agents/developer/soul.md", "agents/reviewer/soul.md", "agents/coordinator/soul.md",
]

const missing = required.filter((path) => !included.has(path))
if (missing.length) {
  throw new Error(`npm archive is missing required files:\n${missing.map((path) => `- ${path}`).join("\n")}`)
}

console.log(`npm archive contents verified (${included.size} files)`)
