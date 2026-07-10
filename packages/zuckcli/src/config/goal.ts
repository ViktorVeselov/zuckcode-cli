import path from "path"
import { Glob } from "@zuckcli/core/util/glob"
import { configEntryNameFromPath } from "./entry-name"
import * as ConfigMarkdown from "./markdown"
import { ConfigParse } from "./parse"
import { GoalConfig, LoopConfig } from "@zuckcli/core/v1/config/config"

export async function loadGoals(dir: string) {
  const result: Record<string, typeof GoalConfig.Type> = {}
  for (const item of await Glob.scan("{goal,goals}/**/*.md", {
    cwd: dir,
    absolute: true,
    dot: true,
    symlink: true,
  })) {
    const md = await ConfigMarkdown.parse(item).catch(() => undefined)
    if (!md) continue

    const name = configEntryNameFromPath(path.relative(dir, item), ["goal/", "goals/"])

    const config = {
      ...md.data,
      prompt: md.content.trim(),
    }
    result[name] = ConfigParse.schema(GoalConfig, config, item)
  }
  return result
}

export async function loadLoops(dir: string) {
  const result: Record<string, typeof LoopConfig.Type> = {}
  for (const item of await Glob.scan("{loop,loops}/**/*.md", {
    cwd: dir,
    absolute: true,
    dot: true,
    symlink: true,
  })) {
    const md = await ConfigMarkdown.parse(item).catch(() => undefined)
    if (!md) continue

    const name = configEntryNameFromPath(path.relative(dir, item), ["loop/", "loops/"])

    const config = {
      ...md.data,
      goal: md.content.trim(),
    }
    result[name] = ConfigParse.schema(LoopConfig, config, item)
  }
  return result
}
