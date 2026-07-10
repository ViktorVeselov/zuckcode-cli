import { $ } from "bun"
import semver from "semver"
import path from "path"

const rootPkgPath = path.resolve(import.meta.dir, "../../../package.json")
const rootPkg = await Bun.file(rootPkgPath).json()
const expectedBunVersion = rootPkg.packageManager?.split("@")[1]

if (!expectedBunVersion) {
  throw new Error("packageManager field not found in root package.json")
}

// relax version requirement
const expectedBunVersionRange = `^${expectedBunVersion}`

if (!semver.satisfies(process.versions.bun, expectedBunVersionRange)) {
  throw new Error(`This script requires bun@${expectedBunVersionRange}, but you are using bun@${process.versions.bun}`)
}

const env = {
  ZUCKCLI_CHANNEL: process.env["ZUCKCLI_CHANNEL"],
  ZUCKCLI_BUMP: process.env["ZUCKCLI_BUMP"],
  ZUCKCLI_VERSION: process.env["ZUCKCLI_VERSION"],
  ZUCKCLI_RELEASE: process.env["ZUCKCLI_RELEASE"],
}
const CHANNEL = await (async () => {
  if (env.ZUCKCLI_CHANNEL) return env.ZUCKCLI_CHANNEL
  if (env.ZUCKCLI_BUMP) return "latest"
  if (env.ZUCKCLI_VERSION && !env.ZUCKCLI_VERSION.startsWith("0.0.0-")) return "latest"
  return await $`git branch --show-current`.text().then((x) => x.trim())
})()
const IS_PREVIEW = CHANNEL !== "latest"

const VERSION = await (async () => {
  if (env.ZUCKCLI_VERSION) return env.ZUCKCLI_VERSION
  if (IS_PREVIEW) return `0.0.1-${CHANNEL}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "")}`
  const version = await fetch("https://registry.npmjs.org/zuckcode-cli/latest")
    .then((res) => {
      if (!res.ok) throw new Error(res.statusText)
      return res.json()
    })
    .then((data: any) => data.version)
  const [major, minor, patch] = version.split(".").map((x: string) => Number(x) || 0)
  const t = env.ZUCKCLI_BUMP?.toLowerCase()
  if (t === "major") return `${major + 1}.0.0`
  if (t === "minor") return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
})()

const bot = ["actions-user", "zuckcli", "zuckcli-agent[bot]"]

export const Script = {
  get channel() {
    return CHANNEL
  },
  get version() {
    return VERSION
  },
  get preview() {
    return IS_PREVIEW
  },
  get release(): boolean {
    return !!env.ZUCKCLI_RELEASE
  },
  get team() {
    return bot
  },
}
console.log(`zuckcli script`, JSON.stringify(Script, null, 2))
