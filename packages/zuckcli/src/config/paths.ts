export * as ConfigPaths from "./paths"

import path from "path"
import { Flag } from "@zuckcli/core/flag/flag"
import { Global } from "@zuckcli/core/global"
import { unique } from "remeda"
import * as Effect from "effect/Effect"
import { FSUtil } from "@zuckcli/core/fs-util"

export const files = Effect.fn("ConfigPaths.projectFiles")(function* (
  name: string,
  directory: string,
  worktree?: string,
) {
  const afs = yield* FSUtil.Service
  return (yield* afs.up({
    targets: [`${name}.jsonc`, `${name}.json`],
    start: directory,
    stop: worktree,
  })).toReversed()
})

export const directories = Effect.fn("ConfigPaths.directories")(function* (directory: string, worktree?: string) {
  const afs = yield* FSUtil.Service
  return unique([
    Global.Path.config,
    ...(!Flag.ZUCKCLI_DISABLE_PROJECT_CONFIG
      ? yield* afs.up({
          targets: [".zuckcli"],
          start: directory,
          stop: worktree,
        })
      : []),
    ...(yield* afs.up({
      targets: [".zuckcli"],
      start: Global.Path.home,
      stop: Global.Path.home,
    })),
    ...(Flag.ZUCKCLI_CONFIG_DIR ? [Flag.ZUCKCLI_CONFIG_DIR] : []),
  ])
})

export function fileInDirectory(dir: string, name: string) {
  return [path.join(dir, `${name}.json`), path.join(dir, `${name}.jsonc`)]
}
