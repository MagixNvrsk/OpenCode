import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { createConnection, createServer } from "node:net"

const root = resolve(import.meta.dir, "..")
const npmNameProbe = spawnSync("npm", ["view", "opencode-super-tools", "name", "repository", "--json"], { encoding: "utf8" })
const npmNameOutput = `${npmNameProbe.stdout ?? ""}\\n${npmNameProbe.stderr ?? ""}`
if (npmNameProbe.status === 0) {
  const published = JSON.parse(npmNameProbe.stdout) as { name?: string; repository?: { url?: string } | string }
  const repositoryUrl = typeof published.repository === "string" ? published.repository : published.repository?.url
  if (published.name !== "opencode-super-tools" || !repositoryUrl?.includes("MagixNvrsk/OpenCode")) {
    throw new Error(`Requested npm name is registered to a different project: ${JSON.stringify(published)}`)
  }
  console.log("npm package name is registered to this repository; existing releases are allowed.")
} else if (/E404|404 Not Found/i.test(npmNameOutput)) {
  console.log("npm registry has no public package record for opencode-super-tools; the name is available for the first release.")
} else {
  throw new Error(`Could not verify npm name opencode-super-tools: ${npmNameOutput}`)
}

// Verify that the exact reviewed host remains installable. Do not require it to be npm latest:
// a newer release must not invalidate the pinned 2.6.6 compatibility test.
const pinnedHostProbe = spawnSync("npm", ["view", "@opencode/cli@2.6.6", "version"], {
  encoding: "utf8",
  timeout: 30000,
  windowsHide: true,
})
if (pinnedHostProbe.status !== 0) {
  throw new Error(`Could not verify that @opencode/cli@2.6.6 is available: ${pinnedHostProbe.stderr || pinnedHostProbe.error?.message || "npm view failed"}`)
}
const pinnedHostVersion = pinnedHostProbe.stdout.trim()
if (pinnedHostVersion !== "2.6.6") {
  throw new Error(`Expected the exact @opencode/cli@2.6.6 compatibility baseline, received ${pinnedHostVersion || "unknown"}. Review the compatibility matrix before changing the baseline.`)
}
console.log("Verified the exact @opencode/cli@2.6.6 compatibility baseline remains available.");

// The standalone compatibility test intentionally pins the supported 2.6.6 host below.
// Newer hosts need an explicit compatibility-matrix entry and their own activation test.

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

  for (const entry of ["src", "gui", "agents", "README.md", "README.ru.md", "CHANGELOG.md", "RELEASE.md", "COMPATIBILITY.md", "TROUBLESHOOTING.md"]) {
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

  const installed = join(consumer, "node_modules", "opencode-super-tools")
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

  await writeFile(join(consumer, "smoke.mjs"), `import path from "node:path"
import server from "opencode-super-tools"
import tui from "opencode-super-tools/tui"
import { SuperToolsRpc } from "opencode-super-tools/rpc"
import { Host } from "@opencode/plugin/host"

const entrypoints = Host.resolve({ directory: path.join(process.cwd(), "node_modules", "opencode-super-tools") })
if (!entrypoints.server || !entrypoints.tui || !entrypoints.rpc || entrypoints.gui?.format !== "psychoscript") {
  throw new Error("OpenCode SDK could not resolve all installed package parts: " + JSON.stringify(entrypoints))
}

if (server.id !== "super-tools" || typeof server.setup !== "function") {
  throw new Error("Server entry point did not load as an OpenCode plugin.")
}
if (tui.id !== "opencode.super-tools" || typeof tui.setup !== "function") {
  throw new Error("TUI entry point did not load as an OpenCode TUI plugin.")
}
if (SuperToolsRpc.id !== "super-tools" || !SuperToolsRpc.methods) {
  throw new Error("RPC contract did not load from the installed package.")
}
let commands = []
await tui.setup({
  client: { rpc: () => new Proxy({}, { get: () => async () => ({}) }) },
  ui: {
    dialog: { alert: async () => {}, prompt: async () => undefined, select: async () => undefined },
    toast: { show: () => {} },
  },
  keymap: { layer: (register) => { commands = register().commands } },
})
const manage = commands.find((command) => command.id === "super-tools.manage")
const approvals = commands.find((command) => command.id === "super-tools.approvals")
if (manage?.bind !== "ctrl+shift+t" || approvals?.bind !== "ctrl+alt+shift+a") {
  throw new Error("TUI setup did not register the expected commands and conflict-safe shortcuts.")
}
console.log("Standalone server, TUI setup, RPC and command registration loaded.")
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
    include: ["node_modules/opencode-super-tools/src/**/*.ts"],
  }, null, 2) + "\n")
  run("npx", ["tsc", "--noEmit", "-p", "tsconfig.super-tools.json"], consumer)
  run("npx", ["tsc", "--noEmit", "-p", "node_modules/opencode-super-tools/gui/tsconfig.json"], consumer)

  if (process.platform === "linux" || process.platform === "win32") {
    run("npm", ["install", "--no-audit", "--no-fund", "--no-save", "@opencode/cli@2.6.6"], consumer)
    const opencode = process.platform === "win32"
      ? join(consumer, "node_modules", "@opencode", `cli-windows-${process.arch}`, "bin", "opencode.exe")
      : join(consumer, "node_modules", "@opencode", "cli", "bin", "opencode.exe")
    const version = run(opencode, ["--version"], consumer).trim()
    if (!version.includes("2.6.6")) throw new Error(`Expected OpenCode 2.6.6, received: ${version}`)

    const home = join(temp, "opencode-home")
    const configDir = join(home, ".config", "opencode")
    await mkdir(configDir, { recursive: true })
    await writeFile(join(configDir, "opencode.json"), JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      plugins: [installed],
    }, null, 2) + "\n")

    const portProbe = createServer()
    await new Promise<void>((resolvePromise, reject) => {
      portProbe.once("error", reject)
      portProbe.listen(0, "127.0.0.1", resolvePromise)
    })
    const address = portProbe.address()
    if (!address || typeof address === "string") throw new Error("Could not allocate an OpenCode test port.")
    const port = address.port
    await new Promise<void>((resolvePromise, reject) => portProbe.close((error) => error ? reject(error) : resolvePromise()))

    const password = "super-tools-clean-profile"
    const host = spawn(
      opencode,
      ["--print-logs", "serve", "--hostname", "127.0.0.1", "--port", String(port)],
      {
        cwd: consumer,
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          XDG_CONFIG_HOME: join(home, ".config"),
          OPENCODE_CONFIG_DIR: configDir,
          OPENCODE_CONFIG: join(configDir, "opencode.json"),
          OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugins: [installed] }),
          XDG_DATA_HOME: join(home, ".local", "share"),
          XDG_CACHE_HOME: join(home, ".cache"),
          OPENCODE_PASSWORD: password,
          OPENCODE_LOG_LEVEL: "DEBUG",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    )
    let hostOutput = ""
    let hostSpawnError: Error | undefined
    host.on("error", (error) => { hostSpawnError = error })
    host.stdout.on("data", (chunk) => { hostOutput += String(chunk) })
    host.stderr.on("data", (chunk) => { hostOutput += String(chunk) })

    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
    const request = async (path: string) => fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { authorization },
      signal: AbortSignal.timeout(3000),
    })
    try {
      let ready = false
      const deadline = Date.now() + 60000
      while (Date.now() < deadline) {
        if (hostSpawnError) throw new Error(`Could not start OpenCode 2.6.6: ${hostSpawnError.message}.\n${hostOutput}`)
        if (host.exitCode !== null) throw new Error(`OpenCode exited before becoming ready (code ${host.exitCode}).\n${hostOutput}`)
        try {
          const response = await request("/api/info")
          if (response.ok) { ready = true; break }
        } catch {}
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 500))
      }
      if (!ready) throw new Error(`OpenCode 2.6.6 did not become ready.\n${hostOutput}`)

      const agentsResponse = await request("/api/agent")
      if (!agentsResponse.ok) throw new Error(`OpenCode agent API returned HTTP ${agentsResponse.status}.\\n${hostOutput}`)
      await agentsResponse.json()

      const configResponse = await request("/api/config")
      if (!configResponse.ok) throw new Error(`OpenCode config API returned HTTP ${configResponse.status}.\\n${hostOutput}`)
      const activeConfig = await configResponse.json()
      let plugins: unknown
      const pluginDeadline = Date.now() + 30000
      while (Date.now() < pluginDeadline) {
        const pluginsResponse = await request("/api/plugin")
        if (!pluginsResponse.ok) throw new Error(`OpenCode plugin API returned HTTP ${pluginsResponse.status}.\\n${hostOutput}`)
        plugins = await pluginsResponse.json()
        if (JSON.stringify(plugins).includes('"super-tools"')) break
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 500))
      }
      const pluginInfo = (plugins as { data?: Array<{ id?: string; features?: Record<string, boolean> }> }).data
        ?.find((plugin) => plugin.id === "super-tools")
      if (!pluginInfo?.features?.server || !pluginInfo.features.tui || !pluginInfo.features.rpc || !pluginInfo.features.gui) {
        throw new Error(`OpenCode 2.6.6 did not activate every Super Tools package part: ${JSON.stringify(plugins)}\\nConfig: ${JSON.stringify(activeConfig).slice(0, 5000)}\\n${hostOutput}`)
      }

      const guiResponse = await request("/api/plugin/gui?id=super-tools&include=files")
      if (!guiResponse.ok) throw new Error(`OpenCode GUI plugin API returned HTTP ${guiResponse.status}.\n${hostOutput}`)
      const gui = await guiResponse.json()
      const guiPayload = JSON.stringify(gui)
      if (!guiPayload.includes("1.22") || !guiPayload.includes("init.ts") || !guiPayload.includes("team.create")) {
        throw new Error(`OpenCode did not activate and expose the Super Tools GUI manifest and entry source: ${guiPayload.slice(0, 4000)}`)
      }
      if (process.platform === "linux") {
        const tuiClient = spawn("script", ["-q", "-e", "-c", `${JSON.stringify(opencode)} --print-logs --server http://127.0.0.1:${port}`, "/dev/null"], {
          cwd: consumer,
          env: {
            ...process.env,
            HOME: home,
            XDG_CONFIG_HOME: join(home, ".config"),
            OPENCODE_CONFIG_DIR: configDir,
            OPENCODE_CONFIG: join(configDir, "opencode.json"),
            OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugins: [installed] }),
            XDG_DATA_HOME: join(home, ".local", "share"),
            XDG_CACHE_HOME: join(home, ".cache"),
            OPENCODE_PASSWORD: password,
            OPENCODE_LOG_LEVEL: "DEBUG",
            TERM: "xterm-256color",
            COLUMNS: "120",
            LINES: "40",
          },
          stdio: ["pipe", "pipe", "pipe"],
        })
        let tuiOutput = ""
        tuiClient.stdout.on("data", (chunk) => { tuiOutput += String(chunk) })
        tuiClient.stderr.on("data", (chunk) => { tuiOutput += String(chunk) })
        const tuiDeadline = Date.now() + 10000
        while (Date.now() < tuiDeadline && !tuiOutput.includes("opencode.super-tools")) {
          if (tuiClient.exitCode !== null) break
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 250))
        }
        tuiClient.stdin.write("\x03")
        await new Promise<void>((resolvePromise) => {
          if (tuiClient.exitCode !== null) return resolvePromise()
          tuiClient.once("exit", () => resolvePromise())
          setTimeout(() => { tuiClient.kill("SIGKILL"); resolvePromise() }, 5000)
        })
        if (!tuiOutput.includes("opencode.super-tools") || !tuiOutput.includes("plugin operation completed")) {
          throw new Error(`OpenCode TUI did not activate the installed Super Tools TUI part: ${tuiOutput.slice(-8000)}`)
        }
      }
      console.log(`OpenCode 2.6.6 clean-profile activation passed on ${process.platform}: server and GUI package parts are active.`)
    } finally {
      const hasExited = () => hostSpawnError !== undefined || host.exitCode !== null || host.signalCode !== null
      let windowsKillError = ""
      if (process.platform === "win32" && host.pid) {
        if (!hasExited()) {
          const killed = spawnSync("taskkill", ["/pid", String(host.pid), "/T", "/F"], { encoding: "utf8", windowsHide: true })
          if (killed.status !== 0) {
            windowsKillError = [killed.stdout, killed.stderr].filter(Boolean).join("\n")
          }
        }
      } else if (!hasExited()) {
        host.kill("SIGTERM")
      }
      if (!hasExited()) {
        await new Promise<void>((resolvePromise, reject) => {
          const fail = () => reject(new Error([
            `OpenCode server process did not exit after cleanup within 10 seconds (pid ${host.pid ?? "unknown"}).`,
            windowsKillError,
            hostOutput,
          ].filter(Boolean).join("\n")))
          let timeout = setTimeout(() => {
            if (hasExited()) return resolvePromise()
            if (process.platform !== "win32") {
              host.kill("SIGKILL")
              timeout = setTimeout(() => {
                if (hasExited()) resolvePromise()
                else fail()
              }, 5000)
              return
            }
            fail()
          }, 5000)
          host.once("exit", () => {
            clearTimeout(timeout)
            resolvePromise()
          })
        })
      }

      if (process.platform === "win32") {
        const listenerIsOpen = () => new Promise<boolean>((resolvePromise, reject) => {
          const socket = createConnection({ host: "127.0.0.1", port })
          let settled = false
          const finish = (open: boolean) => {
            if (settled) return
            settled = true
            socket.destroy()
            resolvePromise(open)
          }
          socket.once("connect", () => finish(true))
          socket.once("error", (error: NodeJS.ErrnoException) => {
            if (error.code === "ECONNREFUSED") finish(false)
            else {
              if (settled) return
              settled = true
              socket.destroy()
              reject(error)
            }
          })
          socket.setTimeout(1000, () => finish(true))
        })

        const deadline = Date.now() + 10000
        let listenerOpen = await listenerIsOpen()
        while (listenerOpen && Date.now() < deadline) {
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 250))
          listenerOpen = await listenerIsOpen()
        }
        if (listenerOpen) {
          throw new Error([
            `OpenCode server port ${port} is still accepting connections after Windows process-tree cleanup.`,
            windowsKillError,
            hostOutput,
          ].filter(Boolean).join("\n"))
        }
      }
    }
  }

  console.log("Clean npm install verified with @opencode/plugin@2.6.6; server, TUI, RPC and GUI types passed.")
} finally {
  await rm(temp, { recursive: true, force: true })
}
