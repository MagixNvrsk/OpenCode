import { createHash } from "node:crypto"
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { spawnSync } from "node:child_process"

const root = resolve(import.meta.dir, "..")
const output = resolve(process.env.SUPER_TOOLS_RELEASE_DIR ?? join(root, "dist", "standalone-release"))
const manifest = JSON.parse(await readFile(join(root, "package.standalone.json"), "utf8")) as {
  name: string
  version: string
  private?: boolean
  dependencies?: Record<string, string>
}

if (manifest.name !== "opencode-super-tools") throw new Error(`Unexpected standalone package name: ${manifest.name}`)
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
  throw new Error(`Standalone package version is not valid semver: ${manifest.version}`)
}
if (manifest.dependencies?.["@opencode/plugin"] !== "2.6.6") {
  throw new Error("Standalone package must pin @opencode/plugin@2.6.6.")
}

// Normalize text files to LF so Git's Windows checkout line endings cannot
// change the standalone archive bytes between operating systems.
async function copyFileDeterministically(source: string, destination: string): Promise<void> {
  const content = await readFile(source, "utf8")
  await writeFile(destination, content.replace(/\\r\\n/g, "\\n").replace(/\\r/g, "\\n"), "utf8")
  await chmod(destination, 0o644)
}

// Create entries in sorted order instead of inheriting platform-specific directory
// enumeration order. npm pack preserves traversal order in the tar stream.
async function copyTreeDeterministically(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true })
  const entries = await readdir(source, { withFileTypes: true })
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  for (const entry of entries) {
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    if (entry.isDirectory()) {
      await copyTreeDeterministically(from, to)
    } else if (entry.isFile()) {
      await copyFileDeterministically(from, to)
    } else {
      throw new Error(`Unsupported standalone package entry: ${from}`)
    }
  }
  await chmod(destination, 0o755)
}

async function createStage(stage: string): Promise<void> {
  await mkdir(stage, { recursive: true })
  for (const entry of [
    "src", "gui", "agents", "README.md", "README.ru.md", "CHANGELOG.md",
    "RELEASE.md", "COMPATIBILITY.md", "TROUBLESHOOTING.md",
  ].sort()) {
    const source = join(root, entry)
    const destination = join(stage, entry)
    if (entry === "src" || entry === "gui" || entry === "agents") {
      await copyTreeDeterministically(source, destination)
    } else {
      await copyFileDeterministically(source, destination)
    }
  }
  await writeFile(join(stage, "package.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8")
  await chmod(join(stage, "package.json"), 0o644)
}

function pack(stage: string, destination: string) {
  const result = spawnSync("npm", ["pack", "--json", "--pack-destination", destination], {
    cwd: stage,
    encoding: "utf8",
    windowsHide: true,
  })
  if (result.status !== 0) throw new Error([result.stdout, result.stderr].filter(Boolean).join("\n"))
  const parsed = JSON.parse(result.stdout) as Array<{ filename: string; size: number; files: Array<{ path: string }> }>
  if (!parsed[0]?.filename) throw new Error("npm pack did not produce a standalone tarball.")
  return parsed[0]
}

await rm(output, { recursive: true, force: true })
const stage = join(output, "package")
await createStage(stage)

const artifact = pack(stage, output)
const required = [
  "package.json", "src/index.ts", "src/tui.ts", "src/rpc.ts",
  "gui/plugin.toml", "gui/init.ts", "README.md", "README.ru.md",
  "CHANGELOG.md", "RELEASE.md", "COMPATIBILITY.md", "TROUBLESHOOTING.md",
]
const paths = new Set(artifact.files.map((file) => file.path))
const missing = required.filter((path) => !paths.has(path))
if (missing.length) throw new Error(`Standalone tarball is missing required files: ${missing.join(", ")}`)

const tarballPath = join(output, artifact.filename)
const tarball = await readFile(tarballPath)
const digest = createHash("sha256").update(tarball).digest("hex")

// Re-pack the exact same staged tree into a fresh directory. This catches
// nondeterministic npm pack output before an artifact is uploaded.
const repeatOutput = await mkdtemp(join(tmpdir(), "super-tools-pack-repeat-"))
try {
  const repeated = pack(stage, repeatOutput)
  const repeatedBytes = await readFile(join(repeatOutput, repeated.filename))
  const repeatedDigest = createHash("sha256").update(repeatedBytes).digest("hex")
  if (repeatedDigest !== digest) {
    throw new Error(`Standalone pack is not reproducible on this runner: ${digest} != ${repeatedDigest}`)
  }
} finally {
  await rm(repeatOutput, { recursive: true, force: true })
}

await writeFile(join(output, "SHA256SUMS"), `${digest}  ${artifact.filename}\n`, "utf8")
console.log(`Standalone artifact: ${tarballPath} (${artifact.size} bytes)`)
console.log(`SHA-256: ${digest}`)
console.log("Repeated npm pack produced an identical SHA-256.")
console.log(`Package: ${manifest.name}@${manifest.version}; private: ${manifest.private === true}`)
