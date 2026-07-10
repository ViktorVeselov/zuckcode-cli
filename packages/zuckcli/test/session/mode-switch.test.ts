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

describe("Session Mode Switching", () => {
  it.instance("can switch session modes and publishes v1 updated event containing mode", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const events = yield* EventV2Bridge.Service
      const instance = yield* TestInstance

      // 1. Create a session
      const created = yield* session.create({})
      expect(created.mode).toBe("execute")

      // 2. Setup event listener for SessionV1.Event.Updated
      const updatedDeferred = yield* Deferred.make<never, SessionV1.SessionInfo>()
      const unsubscribe = yield* events.listen((event) =>
        Effect.gen(function* () {
          if (event.type === "session.updated") {
            const info = event.data.info as any
            yield* Deferred.succeed(updatedDeferred, info)
          }
        })
      )

      try {
        // 3. Switch mode to plan
        yield* session.setMode({
          sessionID: created.id,
          mode: "plan",
        })

        // 4. Verify database state
        const retrieved = yield* session.get(created.id)
        expect(retrieved.mode).toBe("plan")

        // 5. Verify published event payload contains mode
        const eventPayload = yield* Deferred.await(updatedDeferred)
        expect(eventPayload.mode).toBe("plan")
      } finally {
        yield* unsubscribe
      }
    })
  )
})
