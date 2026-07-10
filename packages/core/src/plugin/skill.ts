/// <reference path="../markdown.d.ts" />

export * as SkillPlugin from "./skill"

import { define } from "./internal"
import { Effect } from "effect"
import { AbsolutePath } from "../schema"
import { SkillV2 } from "../skill"
import customizeZuckcliContent from "./skill/customize-zuckcli.md" with { type: "text" }

export const CustomizeZuckcliContent = customizeZuckcliContent

export const Plugin = define({
  id: "skill",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.skill.transform((draft) => {
      draft.source(
        SkillV2.EmbeddedSource.make({
          type: "embedded",
          skill: SkillV2.Info.make({
            name: "customize-zuckcli",
            description:
              "Use ONLY when the user is editing or creating zuckcli's own configuration: zuckcli.json, zuckcli.jsonc, files under .zuckcli/, or files under ~/.config/zuckcli/. Also use when creating or fixing zuckcli agents, subagents, commands, skills, plugins, MCP servers, or permission rules. Do not use for the user's own application code, or for any project that is not configuring zuckcli itself.",
            location: AbsolutePath.make("/builtin/customize-zuckcli.md"),
            content: CustomizeZuckcliContent,
          }),
        }),
      )
    })
  }),
})
