import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { AppNodeBuilder } from "@zuckcli/core/effect/app-node-builder"
import { SkillPlugin } from "@zuckcli/core/plugin/skill"
import { SkillV2 } from "@zuckcli/core/skill"
import { testEffect } from "../lib/effect"
import { host } from "./host"

const it = testEffect(AppNodeBuilder.build(SkillV2.node))

describe("SkillPlugin.Plugin", () => {
  it.effect("registers the built-in customize-zuckcli skill", () =>
    Effect.gen(function* () {
      const skill = yield* SkillV2.Service
      yield* SkillPlugin.Plugin.effect(host({ skill: { ...skill, reload: skill.reload } }))

      expect(yield* skill.list()).toContainEqual(
        expect.objectContaining({
          name: "customize-zuckcli",
          description: expect.stringContaining("zuckcli's own configuration"),
        }),
      )
    }),
  )
})
