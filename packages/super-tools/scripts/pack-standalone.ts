import { createHash } from "node:crypto"
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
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
if (!/^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
  throw new Error(`Standalone package version is not valid semver: ${manifest.version}`)
}
if (manifest.dependencies?.["@opencode/plugin"] !== "2.6.6") {
  throw new Error("Standalone package must pin @opencode/plugin@2.6.6.")
}

await rm(output, { recursive: true, force: true })
const stage = join(output, "package")
await mkdir(stage, { recursive: true })
for (const entry of ["src", "gui", "agents", "README.md", "README.ru.md", "CHANGELOG.md", "RELEASE.md", "COMPATIBILITY.md", "TROUBLESHOOTING.md"]) {
  await cp(join(root, entry), join(stage, entry), { recursive: true })
}
await cp(join(root, "package.standalone.json"), join(stage, "package.json"))

const packed = spawnSync("npm", ["pack", "--json", "--pack-destination", output], {
  cwd: stage,
  encoding: "utf8",
  windowsHide: true,
})
if (packed.status !== 0) throw new Error([packed.stdout, packed.stderr].filter(Boolean).join("\n"))
const result = JSON.parse(packed.stdout) as Array<{ filename: string; size: number; files: Array<{ path: string }> }>
const artifact = result[0]
if (!artifact?.filename) throw new Error("npm pack did not produce a standalone tarball.")
const required = [
  "package.json",
  "src/index.ts",
  "src/tui.ts",
  "src/rpc.ts",
  "gui/plugin.toml",
  "gui/init.ts",
  "README.md",
  "README.ru.md",
  "CHANGELOG.md",
  "RELEASE.md",
  "COMPATIBILITY.md",
  "TROUBLESHOOTING.md",
]
const paths = new Set(artifact.files.map((file) => file.path))
const missing = required.filter((path) => !paths.has(path))
if (missing.length) throw new Error(`Standalone tarball is missing required files: ${missing.join(", ")}`)

const tarballPath = join(output, artifact.filename)
const digest = createHash("sha256").update(await readFile(tarballPath)).digest("hex")
await writeFile(join(output, "SHA256SUMS"), `${digest}  ${artifact.filename}\n`, "utf8")
console.log(`Standalone artifact: ${tarballPath} (${artifact.size} bytes)`)
console.log(`SHA-256: ${digest}`)
console.log(`Package: ${manifest.name}@${manifest.version}; private: ${manifest.private === true}`)
