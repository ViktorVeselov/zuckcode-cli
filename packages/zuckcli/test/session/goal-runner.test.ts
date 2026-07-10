import { describe, expect } from "bun:test"
import { SessionV1 } from "@zuckcli/core/v1/session"
import { Deferred, Effect, Exit, Layer } from "effect"
import { Database } from "@zuckcli/core/database/database"
import { Session as SessionNs } from "@/session/session"
import { SessionPrompt } from "@/session/prompt"
import { MessageID, PartID, type SessionID } from "../../src/session/schema"
import { CrossSpawnSpawner } from "@zuckcli/core/cross-spawn-spawner"
import { provideInstance, tmpdirScoped, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { AppNodeBuilder } from "@zuckcli/core/effect/app-node-builder"
import { LayerNode } from "@zuckcli/core/effect/layer-node"
import { InstanceStore } from "@/project/instance-store"
import { SessionProjector } from "@zuckcli/core/session/projector"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { Config } from "@/config/config"
import { MCP } from "../../src/mcp"
import { Skill } from "../../src/skill"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import { Image } from "../../src/image/image"
import { LSP } from "@/lsp/lsp"
import { LLM } from "../../src/session/llm"
import { SessionCompaction } from "../../src/session/compaction"
import { FSUtil } from "@zuckcli/core/fs-util"
import { SessionProcessor } from "../../src/session/processor"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { SessionStatus } from "../../src/session/status"
import { SystemPrompt } from "../../src/session/system"
import { Provider as ProviderSvc } from "@/provider/provider"
import path from "path"
import { TestLLMServer, reply } from "../lib/llm-server"

const testLLMServerNode = LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] })

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      SessionNs.node,
      SessionPrompt.node,
      EventV2Bridge.node,
      CrossSpawnSpawner.node,
      Database.node,
      InstanceStore.node,
      SessionProjector.node,
      AgentSvc.node,
      Config.node,
      FSUtil.node,
      ProviderSvc.node,
      MCP.node,
      Skill.node,
      ToolRegistry.node,
      Truncate.node,
      Image.node,
      LSP.node,
      LLM.node,
      SessionCompaction.node,
      SessionProcessor.node,
      SessionRevert.node,
      SessionRunState.node,
      SessionStatus.node,
      SystemPrompt.node,
      testLLMServerNode,
    ]),
    [
      [RuntimeFlags.node, RuntimeFlags.layer({ experimentalWorkspaces: false })],
      [
        InstanceBootstrap.node,
        Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void })),
      ],
    ],
  ),
)

const providerBaseCfg = {
  provider: {
    test: {
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "test-model": {
          id: "test-model",
          name: "Test Model",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: {
        apiKey: "test-key",
        baseURL: "http://localhost:1/v1",
      },
    },
  },
}

function providerCfg(url: string) {
  return {
    ...providerBaseCfg,
    provider: {
      ...providerBaseCfg.provider,
      test: {
        ...providerBaseCfg.provider.test,
        options: {
          ...providerBaseCfg.provider.test.options,
          baseURL: url,
        },
      },
    },
  }
}

describe("Goal Runner", () => {
  it.instance(
    "runs and verifies a goal successfully",
    () =>
      Effect.gen(function* () {
        const session = yield* SessionNs.Service
        const promptSvc = yield* SessionPrompt.Service

        const { directory: dir } = yield* TestInstance
        const server = yield* TestLLMServer
        yield* server.text("I am executing the task. I will make a file write to solve the issue.")

        const fs = yield* FSUtil.Service
        yield* fs.writeWithDirs(
          path.join(dir, "zuckcli.json"),
          JSON.stringify({
            $schema: "https://zuckcli.ai/config.json",
            ...providerCfg(server.url),
          })
        )

        // Reload config after writing
        const config = yield* Config.Service
        const cfg = yield* config.get()

        const info = yield* session.create({})
        console.log("CREATED SESSION ID:", info.id)
        const fetched = yield* session.get(info.id)
        console.log("FETCHED SESSION ID:", fetched.id)

        // Let's configure a mock goal on the config!
        cfg.goals = {
          "mock-goal": {
            prompt: "Verify and achieve mock goal",
            verify: "echo Success",
            max_turns: 2,
          }
        }

        const result = yield* promptSvc.command({
          sessionID: info.id,
          command: "goal",
          arguments: "mock-goal",
          agent: "primary",
          model: "test/test-model",
        })

        expect(result.info.role).toBe("assistant")
        // Check that the assistant replied with the success indicator
        const msgs = yield* session.messages({ sessionID: info.id })
        const lastMsg = msgs[msgs.length - 1]
        const textPart = lastMsg.parts.find((p) => p.type === "text")
        const text = textPart?.type === "text" ? textPart.text : ""
        expect(text).toContain("Goal successfully achieved and verified")

        yield* session.remove(info.id)
      }),
    30000,
  )
})
