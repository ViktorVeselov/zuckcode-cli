import { LayerNode } from "@zuckcli/core/effect/layer-node"
import path from "path"
import { InstanceState } from "@/effect/instance-state"
import { EffectBridge } from "@/effect/bridge"
import type { InstanceContext } from "@/project/instance-context"
import { Effect, Layer, Context, Schema, Deferred, Scope } from "effect"
import { Config } from "@/config/config"
import { MCP } from "../mcp"
import { Skill } from "../skill"
import PROMPT_INITIALIZE from "./template/initialize.txt"
import PROMPT_REVIEW from "./template/review.txt"
import { LegacyEvent } from "@zuckcli/schema/legacy-event"
import { Catalog } from "@zuckcli/schema/catalog"
import { EventV2Bridge } from "@/event-v2-bridge"

type State = {
  commands: Record<string, Info>
  deferred: Deferred.Deferred<void>
}

export const Event = {
  Executed: LegacyEvent.CommandExecuted,
}

export const Info = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  source: Schema.optional(Schema.Literals(["command", "mcp", "skill"])),
  // Some command templates are lazy promises from MCP prompt resolution.
  template: Schema.Unknown,
  subtask: Schema.optional(Schema.Boolean),
  hints: Schema.Array(Schema.String),
}).annotate({ identifier: "Command" })

export type Info = Omit<Schema.Schema.Type<typeof Info>, "template"> & { template: Promise<string> | string }

export function hints(template: string) {
  const result: string[] = []
  const numbered = template.match(/\$\d+/g)
  if (numbered) {
    for (const match of [...new Set(numbered)].sort()) result.push(match)
  }
  if (template.includes("$ARGUMENTS")) result.push("$ARGUMENTS")
  return result
}

export const Default = {
  INIT: "init",
  REVIEW: "review",
} as const

export interface Interface {
  readonly get: (name: string) => Effect.Effect<Info | undefined>
  readonly list: () => Effect.Effect<Info[]>
}

export class Service extends Context.Service<Service, Interface>()("@zuckcli/Command") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const scope = yield* Scope.Scope
    const config = yield* Config.Service
    const mcp = yield* MCP.Service
    const skill = yield* Skill.Service
    const events = yield* EventV2Bridge.Service

    const init = Effect.fn("Command.state")(function* (ctx: InstanceContext) {
      const cfg = yield* config.get()
      const bridge = yield* EffectBridge.make()
      const commands: Record<string, Info> = {}

      commands[Default.INIT] = {
        name: Default.INIT,
        description: "guided AGENTS.md setup",
        source: "command",
        get template() {
          return PROMPT_INITIALIZE.replace("${path}", ctx.worktree)
        },
        hints: hints(PROMPT_INITIALIZE),
      }
      commands[Default.REVIEW] = {
        name: Default.REVIEW,
        description: "review changes [commit|branch|pr], defaults to uncommitted",
        source: "command",
        get template() {
          return PROMPT_REVIEW.replace("${path}", ctx.worktree)
        },
        subtask: true,
        hints: hints(PROMPT_REVIEW),
      }
      commands["goal"] = {
        name: "goal",
        description: "run a goal autonomously until it is verified",
        source: "command",
        get template() {
          return "$ARGUMENTS"
        },
        hints: ["$ARGUMENTS"],
      }
      commands["loop"] = {
        name: "loop",
        description: "run a goal or instruction periodically in the background",
        source: "command",
        get template() {
          return "$ARGUMENTS"
        },
        hints: ["$ARGUMENTS"],
      }
      commands["local-llm"] = {
        name: "local-llm",
        description: "configure local LLM provider (Ollama, HuggingFace, etc.)",
        source: "command",
        get template() {
          return "/local-llm"
        },
        hints: [],
      }
      commands["local-llm-manager"] = {
        name: "local-llm-manager",
        description: "manage local LLMs (status, start, stop)",
        source: "command",
        get template() {
          return "/local-llm-manager"
        },
        hints: [],
      }

      for (const [name, command] of Object.entries(cfg.command ?? {})) {
        commands[name] = {
          name,
          agent: command.agent,
          model: command.model,
          description: command.description,
          source: "command",
          get template() {
            return command.template
          },
          subtask: command.subtask,
          hints: hints(command.template),
        }
      }

      const deferred = yield* Deferred.make<void>()

      Effect.gen(function* () {
        const [mcpCmds, skillItems] = yield* Effect.all(
          [
            mcp.prompts().pipe(
              Effect.catchCause((error) => {
                console.error("[command] failed to load MCP prompts", error)
                return Effect.succeed({} as Record<string, { client: string; name: string; description?: string; arguments?: Array<{ name: string; description?: string }> }>)
              }),
            ),
            skill.all().pipe(
              Effect.catchCause((error) => {
                console.error("[command] failed to load skills", error)
                return Effect.succeed([] as never[])
              }),
            ),
          ],
          { concurrency: "unbounded" },
        )

        for (const [name, prompt] of Object.entries(mcpCmds)) {
          commands[name] = {
            name,
            source: "mcp",
            description: prompt.description,
            get template() {
              return bridge.promise(
                mcp
                  .getPrompt(
                    prompt.client,
                    prompt.name,
                    prompt.arguments
                      ? Object.fromEntries(prompt.arguments.map((argument, i) => [argument.name, `$${i + 1}`]))
                      : {},
                  )
                  .pipe(
                    Effect.map(
                      (template) =>
                        template?.messages
                          .map((message) => (message.content.type === "text" ? message.content.text : ""))
                          .join("\n") || "",
                    ),
                  ),
              )
            },
            hints: prompt.arguments?.map((_, i) => `$${i + 1}`) ?? [],
          }
        }

        for (const item of skillItems) {
          if (commands[item.name]) continue
          const dir = item.location === "<built-in>" ? undefined : path.dirname(item.location)
          commands[item.name] = {
            name: item.name,
            description: item.description,
            source: "skill",
            get template() {
              if (!dir) return item.content
              return [
                item.content,
                "",
                `Base directory for this skill: ${dir}`,
                "Relative paths in this skill (e.g., scripts/, references/) are relative to this base directory.",
              ].join("\n")
            },
            hints: [],
          }
        }

        yield* Deferred.succeed(deferred, undefined)
        yield* events.publish(Catalog.Event.Updated, {}).pipe(Effect.catchAll(() => Effect.void))
      }).pipe(
        Effect.catchCause((error) => {
          console.error("[command] background command loading error", error)
          return Deferred.succeed(deferred, undefined)
        }),
        Effect.forkIn(scope),
      )

      return {
        commands,
        deferred,
      }
    })

    const state = yield* InstanceState.make<State>((ctx) => init(ctx))

    const get = Effect.fn("Command.get")(function* (name: string) {
      const s = yield* InstanceState.get(state)
      if (s.commands[name]) return s.commands[name]
      yield* Deferred.await(s.deferred)
      return s.commands[name]
    })

    const list = Effect.fn("Command.list")(function* () {
      const s = yield* InstanceState.get(state)
      return Object.values(s.commands)
    })

    return Service.of({ get, list })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [Config.node, MCP.node, Skill.node, EventV2Bridge.node],
})

export * as Command from "."

