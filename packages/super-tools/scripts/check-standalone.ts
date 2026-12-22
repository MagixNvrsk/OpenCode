import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { spawnSync } from "node:child_process"

const root = resolve(import.meta.dir, "..")
const temp = await mkdtemp(join(tmpdir(), "opencode-super-tools-"))
const stage = join(temp, "package")
const consumer = join(temp, "consumer")

function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", windowsHide: true })
  if (result.status !== 0) {
    throw new Error([
      `Command failed: ${command} ${args.join(" ")}`,
      result.stdout,
      result.stderr,
    ].filter(Boolean).join("\n"))
  }
  return result.stdout
}

try {
  await mkdir(stage, { recursive: true })
  await mkdir(consumer, { recursive: true })

  for (const entry of ["src", "gui", "agents", "README.md", "README.ru.md"]) {
    await cp(join(root, entry), join(stage, entry), { recursive: true })
  }

  const manifest = JSON.parse(await readFile(join(root, "package.standalone.json"), "utf8"))
  await writeFile(join(stage, "package.json"), JSON.stringify(manifest, null, 2) + "\n")

  const packed = JSON.parse(run("npm", ["pack", "--json"], stage)) as Array<{ filename: string }>
  if (!packed[0]?.filename) throw new Error("npm pack did not produce a tarball.")
  const tarball = join(stage, packed[0].filename)

  await writeFile(join(consumer, "package.json"), JSON.stringify({
    name: "super-tools-clean-install-smoke",
    private: true,
    type: "module",
  }, null, 2) + "\n")

  run("npm", ["install", "--no-audit", "--no-fund", tarball, "@opentui/core@0.8.4", "@opentui/solid@0.8.4", "solid-js@1.9.17"], consumer)
  run("npm", ["install", "--no-audit", "--no-fund", "--save-dev", "typescript@6.0.2", "@tsconfig/bun@1.0.9", "@types/bun@1.4.3"], consumer)

  const installed = join(consumer, "node_modules", "@opencode", "super-tools")
  const installedManifest = JSON.parse(await readFile(join(installed, "package.json"), "utf8"))
  const sdkManifest = JSON.parse(await readFile(join(consumer, "node_modules", "@opencode", "plugin", "package.json"), "utf8"))
  if (installedManifest.dependencies?.["@opencode/plugin"] !== "2.6.6" || sdkManifest.version !== "2.6.6") {
    throw new Error("The clean install did not resolve the exact @opencode/plugin@2.6.6 dependency.")
  }
  if (installedManifest.exports?.["./gui-experimental"] !== "./gui/plugin.toml") {
    throw new Error("The installed package does not export the GUI manifest.")
  }
  const guiManifest = await readFile(join(installed, "gui", "plugin.toml"), "utf8")
  if (!guiManifest.includes('contract = "1.22"') || !guiManifest.includes('entry = "init.ts"')) {
    throw new Error("The installed GUI manifest is missing the expected contract or entry point.")
  }

  await writeFile(join(consumer, "smoke.mjs"), `import server from "@opencode/super-tools"
import tui from "@opencode/super-tools/tui"
import { SuperToolsRpc } from "@opencode/super-tools/rpc"

if (server.id !== "super-tools" || typeof server.setup !== "function") {
  throw new Error("Server entry point did not load as an OpenCode plugin.")
}
if (tui.id !== "opencode.super-tools" || typeof tui.setup !== "function") {
  throw new Error("TUI entry point did not load as an OpenCode TUI plugin.")
}
if (SuperToolsRpc.id !== "super-tools" || !SuperToolsRpc.methods) {
  throw new Error("RPC contract did not load from the installed package.")
}
console.log("Standalone server, TUI and RPC entry points loaded.")
`)

  run("bun", ["run", "smoke.mjs"], consumer)
  await writeFile(join(consumer, "tsconfig.super-tools.json"), JSON.stringify({
    extends: "@tsconfig/bun/tsconfig.json",
    compilerOptions: {
      types: ["bun"],
      noEmit: true,
      noUnusedLocals: true,
      lib: ["ESNext", "DOM", "DOM.Iterable"],
      noUncheckedIndexedAccess: false,
    },
    include: ["node_modules/@opencode/super-tools/src/**/*.ts"],
  }, null, 2) + "\\n")
  run("npx", ["tsc", "--noEmit", "-p", "tsconfig.super-tools.json"], consumer)
  run("npx", ["tsc", "--noEmit", "-p", "node_modules/@opencode/super-tools/gui/tsconfig.json"], consumer)

  console.log("Clean npm install verified with @opencode/plugin@2.6.6; server, TUI, RPC and GUI types passed.")
} finally {
  await rm(temp, { recursive: true, force: true })
}
