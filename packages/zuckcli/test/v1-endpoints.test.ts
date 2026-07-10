import { afterEach, describe, expect } from "bun:test"
import { LayerNode } from "@zuckcli/core/effect/layer-node"
import { Effect, Layer } from "effect"
import { Agent } from "../src/agent/agent"
import { Auth } from "../src/auth"
import { Config } from "../src/config/config"
import { Command } from "../src/command"
import { RuntimeFlags } from "../src/effect/runtime-flags"
import { MCP } from "../src/mcp"
import { Plugin } from "../src/plugin"
import { Provider } from "../src/provider/provider"
import { Skill } from "../src/skill"
import { disposeAllInstances } from "./fixture/fixture"
import { testEffect } from "./lib/effect"

const serviceLayer = (flags: Partial<RuntimeFlags.Info> = {}) =>
  LayerNode.compile(
    LayerNode.group([
      Agent.node,
      Command.node,
      Plugin.node,
      Provider.node,
      Auth.node,
      Config.node,
      RuntimeFlags.node,
      Skill.node,
      MCP.node,
    ]),
    [[RuntimeFlags.node, RuntimeFlags.layer(flags)]],
  )

const it = testEffect(serviceLayer())

afterEach(async () => {
  await disposeAllInstances()
})

describe("V1 Command Service", () => {
  it.instance("returns init, review, goal, loop, local-llm commands", () =>
    Effect.gen(function* () {
      const cmds = yield* Command.Service.use((svc) => svc.list())
      const names = cmds.map((c) => c.name)
      expect(names).toContain("init")
      expect(names).toContain("review")
      expect(names).toContain("goal")
      expect(names).toContain("loop")
      expect(names).toContain("local-llm")
    }),
  )

  it.instance("returns at least 5 built-in commands", () =>
    Effect.gen(function* () {
      const cmds = yield* Command.Service.use((svc) => svc.list())
      expect(cmds.length).toBeGreaterThanOrEqual(5)
    }),
  )

  it.instance("each command has required fields", () =>
    Effect.gen(function* () {
      const cmds = yield* Command.Service.use((svc) => svc.list())
      for (const cmd of cmds) {
        expect(cmd.name).toBeDefined()
        expect(typeof cmd.name).toBe("string")
        expect(cmd.description).toBeDefined()
        if (cmd.source === "command") {
          expect(cmd.template).toBeDefined()
        }
      }
    }),
  )

  it.instance("goal command has correct metadata", () =>
    Effect.gen(function* () {
      const goal = yield* Command.Service.use((svc) => svc.get("goal"))
      expect(goal).toBeDefined()
      expect(goal!.source).toBe("command")
      expect(goal!.description).toContain("goal")
    }),
  )

  it.instance("loop command has correct metadata", () =>
    Effect.gen(function* () {
      const loop = yield* Command.Service.use((svc) => svc.get("loop"))
      expect(loop).toBeDefined()
      expect(loop!.source).toBe("command")
      expect(loop!.description).toContain("periodically")
    }),
  )

  it.instance("local-llm command has correct metadata", () =>
    Effect.gen(function* () {
      const local = yield* Command.Service.use((svc) => svc.get("local-llm"))
      expect(local).toBeDefined()
      expect(local!.source).toBe("command")
      expect(local!.description).toContain("local LLM")
    }),
  )

  it.instance("init command has correct metadata", () =>
    Effect.gen(function* () {
      const init = yield* Command.Service.use((svc) => svc.get("init"))
      expect(init).toBeDefined()
      expect(init!.source).toBe("command")
      expect(init!.description).toContain("AGENTS.md")
    }),
  )
})

describe("V1 Agent Service", () => {
  it.instance("returns default built-in agents", () =>
    Effect.gen(function* () {
      const agents = yield* Agent.Service.use((svc) => svc.list())
      const names = agents.map((a) => a.name)
      expect(names).toContain("primary")
      expect(names).toContain("general")
      expect(names).toContain("explore")
    }),
  )

  it.instance("each agent has required fields", () =>
    Effect.gen(function* () {
      const agents = yield* Agent.Service.use((svc) => svc.list())
      for (const agent of agents) {
        expect(agent.name).toBeDefined()
        expect(typeof agent.name).toBe("string")
        expect(agent.mode).toBeDefined()
        expect(agent.native).toBeDefined()
      }
    }),
  )
})

describe("V1 Provider Service", () => {
  it.instance("list() returns a record even when no providers configured", () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service.use((svc) => svc.list())
      expect(providers).toBeDefined()
      expect(typeof providers).toBe("object")
    }),
  )

  it.instance("list() has providers from ModelsDev database", () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service.use((svc) => svc.list())
      const providerIDs = Object.keys(providers)
      // Should have at least some known providers from the models-dev database
      expect(providerIDs.length).toBeGreaterThanOrEqual(1)
    }),
  )

  it.instance("ConfigProvidersResult shape is correct", () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service.use((svc) => svc.list())
      const result = {
        providers: Object.values(providers).map(Provider.toPublicInfo),
        default: Provider.defaultModelIDs(providers),
      }
      expect(Array.isArray(result.providers)).toBe(true)
      expect(typeof result.default).toBe("object")
    }),
  )

  it.instance("toPublicInfo preserves provider ID and name", () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service.use((svc) => svc.list())
      for (const [id, info] of Object.entries(providers)) {
        const pub = Provider.toPublicInfo(info)
        expect(pub.id).toBe(id)
        expect(pub.name).toBeDefined()
      }
    }),
  )
})
