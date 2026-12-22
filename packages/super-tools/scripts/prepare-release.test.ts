import { spawnSync } from "node:child_process"
import { cp, mkdtemp, mkdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { describe, expect, it } from "bun:test"

const root = resolve(import.meta.dir, "..")

describe("standalone release preparation", () => {
  it("updates the standalone version and moves Unreleased notes into a dated section", async () => {
    const temp = await mkdtemp(join(tmpdir(), "super-tools-release-test-"))
    try {
      await mkdir(join(temp, "scripts"), { recursive: true })
      await cp(join(root, "package.standalone.json"), join(temp, "package.standalone.json"))
      await cp(join(root, "CHANGELOG.md"), join(temp, "CHANGELOG.md"))
      await cp(join(import.meta.dir, "prepare-release.ts"), join(temp, "scripts", "prepare-release.ts"))

      const result = spawnSync(process.execPath, ["run", join(temp, "scripts", "prepare-release.ts"), "0.2.0-beta.1"], {
        cwd: temp,
        encoding: "utf8",
      })
      expect(result.status).toBe(0)

      const manifest = JSON.parse(await readFile(join(temp, "package.standalone.json"), "utf8"))
      expect(manifest.version).toBe("0.2.0-beta.1")

      const changelog = await readFile(join(temp, "CHANGELOG.md"), "utf8")
      const unreleasedStart = changelog.indexOf("## [Unreleased]") + "## [Unreleased]".length
      const releaseStart = changelog.indexOf("## [0.2.0-beta.1] - ")
      expect(releaseStart).toBeGreaterThan(unreleasedStart)
      expect(changelog.slice(unreleasedStart, releaseStart).trim()).toBe("")
      expect(changelog.indexOf("- Preserve durable team/task/audit state")).toBeGreaterThan(releaseStart)
      expect(changelog.indexOf("## Release notes")).toBeGreaterThan(releaseStart)
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  })
})
