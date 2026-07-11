#!/usr/bin/env bun
import { $ } from "bun"
import pkg from "../package.json"
import { Script } from "@zuckcli/script"
import { fileURLToPath } from "url"

const dir = fileURLToPath(new URL("..", import.meta.url))
process.chdir(dir)

async function published(name: string, version: string) {
  return (await $`npm view ${name}@${version} version`.nothrow()).exitCode === 0
}

async function publish(dir: string, name: string, version: string) {
  // GitHub artifact downloads can drop the executable bit, and Docker uses the
  // unpacked dist binaries directly rather than the packed tarball.
  if (process.platform !== "win32") await $`chmod -R 755 .`.cwd(dir)
  if (await published(name, version)) {
    console.log(`already published ${name}@${version}`)
    return
  }
  await $`rm -f *.tgz`.cwd(dir).nothrow()
  await $`npm pack --pack-destination /tmp`.cwd(dir)
  // Shell out through the system shell so npm inherits a real TTY and can
  // show its interactive "Press ENTER to open in the browser" publish-approval
  // prompt (Bun.spawn with stdio:["inherit"] does not always deliver a TTY).
  const publishCmd = `npm publish --access public --tag ${Script.channel}`
  const shellCmd =
    process.platform === "win32"
      ? ["cmd", "/c", publishCmd]
      : ["sh", "-c", publishCmd]

  let attempts = 3
  while (attempts > 0) {
    console.log(
      `\n>>> Publishing ${name}@${version} (Attempt ${4 - attempts}/3) — when npm prints "Press ENTER to open in the browser", press ENTER and approve in the browser.`,
    )
    const proc = Bun.spawn(shellCmd, {
      cwd: dir,
      stdio: ["inherit", "inherit", "inherit"],
    })
    const exitCode = await proc.exited
    if (exitCode === 0) {
      return
    }
    attempts--
    if (attempts > 0) {
      console.log(`Publish failed for ${name}. Waiting 30 seconds before retrying...`)
      await new Promise((resolve) => setTimeout(resolve, 30000))
    }
  }
  failures.push(name)
}

const failures: string[] = []

const binaries: Record<string, string> = {}
for (const filepath of new Bun.Glob("**/package.json").scanSync({ cwd: "./dist" })) {
  const itemPkg = await Bun.file(`./dist/${filepath}`).json()
  if (itemPkg.name === "zuck-cli") continue
  binaries[itemPkg.name] = itemPkg.version
}
console.log("binaries", binaries)
const version = process.env.ZUCKCLI_VERSION ?? Object.values(binaries)[0]

await $`mkdir -p ./dist/${pkg.name}`
await $`mkdir -p ./dist/${pkg.name}/bin`
await $`cp ./script/postinstall.mjs ./dist/${pkg.name}/postinstall.mjs`
await Bun.file(`./dist/${pkg.name}/LICENSE`).write(await Bun.file("../../LICENSE").text())
await Bun.file(`./dist/${pkg.name}/bin/zuck-cli.js`).write(
  `#!/usr/bin/env node
const { execFileSync } = require("child_process")
const path = require("path")
const bin = path.join(__dirname, process.platform === "win32" ? "ZuckCLI.exe" : "ZuckCLI")
try { execFileSync(bin, process.argv.slice(2), { stdio: "inherit" }) }
catch { process.exit(1) }
`,
)

await Bun.file(`./dist/${pkg.name}/package.json`).write(
  JSON.stringify(
    {
      name: "zuck-cli",
      bin: {
        "zuck-cli": "./bin/zuck-cli.js",
      },
      scripts: {
        postinstall: "node ./postinstall.mjs",
      },
      version: version,
      license: pkg.license,
      type: "commonjs",
      os: ["darwin", "linux", "win32"],
      cpu: ["arm64", "x64"],
      optionalDependencies: binaries,
    },
    null,
    2,
  ),
)

for (const [name] of Object.entries(binaries)) {
  await publish(`./dist/${name}`, name, binaries[name])
  await new Promise((resolve) => setTimeout(resolve, 10000))
}
await publish(`./dist/${pkg.name}`, "zuck-cli", version)

if (failures.length) {
  console.error(`\nPublish failed for ${failures.length} package(s):`)
  for (const name of failures) console.error(`  - ${name}`)
  process.exit(1)
}

const image = "ghcr.io/ViktorVeselov/zuck-cli"
const platforms = "linux/amd64,linux/arm64"
const tags = [`${image}:${version}`, `${image}:${Script.channel}`]
const tagFlags = tags.flatMap((t) => ["-t", t])

// registries (only in CI releases, not local publish)
if (Script.release) {
  await $`docker buildx build --platform ${platforms} ${tagFlags} --push .`
  // Calculate SHA values
  const arm64Sha = await $`sha256sum ./dist/zuck-cli-linux-arm64.tar.gz | cut -d' ' -f1`.text().then((x) => x.trim())
  const x64Sha = await $`sha256sum ./dist/zuck-cli-linux-x64.tar.gz | cut -d' ' -f1`.text().then((x) => x.trim())
  const macX64Sha = await $`sha256sum ./dist/zuck-cli-darwin-x64.zip | cut -d' ' -f1`.text().then((x) => x.trim())
  const macArm64Sha = await $`sha256sum ./dist/zuck-cli-darwin-arm64.zip | cut -d' ' -f1`.text().then((x) => x.trim())

  const [pkgver, _subver = ""] = Script.version.split(/(-.*)/, 2)

  // arch
  const binaryPkgbuild = [
    "# Maintainer: dax",
    "# Maintainer: adam",
    "",
    "pkgname='zuck-cli-bin'",
    `pkgver=${pkgver}`,
    `_subver=${_subver}`,
    "options=('!debug' '!strip')",
    "pkgrel=1",
    "pkgdesc='The AI coding agent built for the terminal.'",
    "url='https://github.com/ViktorVeselov/zuck-cli'",
    "arch=('aarch64' 'x86_64')",
    "license=('MIT')",
    "provides=('zuck-cli')",
    "conflicts=('zuck-cli')",
    "depends=('ripgrep')",
    "",
    `source_aarch64=("\${pkgname}_\${pkgver}_aarch64.tar.gz::https://github.com/ViktorVeselov/zuck-cli/releases/download/v\${pkgver}\${_subver}/zuck-cli-linux-arm64.tar.gz")`,
    `sha256sums_aarch64=('${arm64Sha}')`,

    `source_x86_64=("\${pkgname}_\${pkgver}_x86_64.tar.gz::https://github.com/ViktorVeselov/zuck-cli/releases/download/v\${pkgver}\${_subver}/zuck-cli-linux-x64.tar.gz")`,
    `sha256sums_x86_64=('${x64Sha}')`,
    "",
    "package() {",
    '  install -Dm755 ./zuck-cli "${pkgdir}/usr/bin/zuck-cli"',
    "}",
    "",
  ].join("\n")

  for (const [pkg, pkgbuild] of [["zuck-cli-bin", binaryPkgbuild]]) {
    for (let i = 0; i < 30; i++) {
      try {
        await $`rm -rf ./dist/aur-${pkg}`
        await $`git clone ssh://aur@aur.archlinux.org/${pkg}.git ./dist/aur-${pkg}`
        await $`cd ./dist/aur-${pkg} && git checkout master`
        await Bun.file(`./dist/aur-${pkg}/PKGBUILD`).write(pkgbuild)
        await $`cd ./dist/aur-${pkg} && makepkg --printsrcinfo > .SRCINFO`
        await $`cd ./dist/aur-${pkg} && git add PKGBUILD .SRCINFO`
        if ((await $`cd ./dist/aur-${pkg} && git diff --cached --quiet`.nothrow()).exitCode === 0) break
        await $`cd ./dist/aur-${pkg} && git commit -m "Update to v${Script.version}"`
        await $`cd ./dist/aur-${pkg} && git push`
        break
      } catch {
        continue
      }
    }
  }

  // Homebrew formula
  const homebrewFormula = [
    "# typed: false",
    "# frozen_string_literal: true",
    "",
    "# This file was generated by GoReleaser. DO NOT EDIT.",
    "class ZuckCli < Formula",
    `  desc "The AI coding agent built for the terminal."`,
    `  homepage "https://github.com/ViktorVeselov/zuck-cli"`,
    `  version "${Script.version.split("-")[0]}"`,
    "",
    `  depends_on "ripgrep"`,
    "",
    "  on_macos do",
    "    if Hardware::CPU.intel?",
    `      url "https://github.com/ViktorVeselov/zuck-cli/releases/download/v${Script.version}/zuck-cli-darwin-x64.zip"`,
    `      sha256 "${macX64Sha}"`,
    "",
    "      def install",
    '        bin.install "zuck-cli"',
    "      end",
    "    end",
    "    if Hardware::CPU.arm?",
    `      url "https://github.com/ViktorVeselov/zuck-cli/releases/download/v${Script.version}/zuck-cli-darwin-arm64.zip"`,
    `      sha256 "${macArm64Sha}"`,
    "",
    "      def install",
    '        bin.install "zuck-cli"',
    "      end",
    "    end",
    "  end",
    "",
    "  on_linux do",
    "    if Hardware::CPU.intel? and Hardware::CPU.is_64_bit?",
    `      url "https://github.com/ViktorVeselov/zuck-cli/releases/download/v${Script.version}/zuck-cli-linux-x64.tar.gz"`,
    `      sha256 "${x64Sha}"`,
    "      def install",
    '        bin.install "zuck-cli"',
    "      end",
    "    end",
    "    if Hardware::CPU.arm? and Hardware::CPU.is_64_bit?",
    `      url "https://github.com/ViktorVeselov/zuck-cli/releases/download/v${Script.version}/zuck-cli-linux-arm64.tar.gz"`,
    `      sha256 "${arm64Sha}"`,
    "      def install",
    '        bin.install "zuck-cli"',
    "      end",
    "    end",
    "  end",
    "end",
    "",
    "",
  ].join("\n")

  const token = process.env.GITHUB_TOKEN
  if (!token) {
    console.error("GITHUB_TOKEN is required to update homebrew tap")
    process.exit(1)
  }
  const tap = `https://x-access-token:${token}@github.com/ViktorVeselov/homebrew-tap.git`
  await $`rm -rf ./dist/homebrew-tap`
  await $`git clone ${tap} ./dist/homebrew-tap`
  await Bun.file("./dist/homebrew-tap/zuck-cli.rb").write(homebrewFormula)
  await $`cd ./dist/homebrew-tap && git add zuck-cli.rb`
  if ((await $`cd ./dist/homebrew-tap && git diff --cached --quiet`.nothrow()).exitCode !== 0) {
    await $`cd ./dist/homebrew-tap && git commit -m "Update to v${Script.version}"`
    await $`cd ./dist/homebrew-tap && git push`
  }
}
