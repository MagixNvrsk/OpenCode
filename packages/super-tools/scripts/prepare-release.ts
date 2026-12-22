import { readFile, writeFile } from "node:fs/promises"
import { resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
const version = process.argv[2]
if (!version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error("Usage: bun run release:prepare -- <new-semver-version>")
}

const manifestPath = resolve(root, "package.standalone.json")
const changelogPath = resolve(root, "CHANGELOG.md")
const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { version: string }
if (manifest.version === version) throw new Error("Version " + version + " is already current.")

const changelog = await readFile(changelogPath, "utf8")
const marker = "## [Unreleased]"
const start = changelog.indexOf(marker)
if (start < 0) throw new Error("CHANGELOG.md has no [Unreleased] section.")
const bodyStart = start + marker.length
const nextHeading = changelog.indexOf("\n## ", bodyStart)
if (nextHeading < 0) throw new Error("CHANGELOG.md has no version section after [Unreleased].")
const entries = changelog.slice(bodyStart, nextHeading).trim()
if (!entries || !entries.includes("- ")) throw new Error("The Unreleased section is empty; add release notes before preparing a version.")
if (changelog.includes("## [" + version + "]")) throw new Error("CHANGELOG.md already contains version " + version + ".")

const date = new Date().toISOString().slice(0, 10)
const nextChangelog = changelog.slice(0, bodyStart)
  + "\n\n## [" + version + "] - " + date + "\n\n"
  + entries
  + changelog.slice(nextHeading)
manifest.version = version

await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n")
await writeFile(changelogPath, nextChangelog)
console.log("Prepared opencode-super-tools@" + version + "; review package.standalone.json and CHANGELOG.md, then commit and tag opencode-super-tools-v" + version + ".")
