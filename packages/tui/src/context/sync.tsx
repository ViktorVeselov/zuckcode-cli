import type {
  Message,
  Agent,
  Provider,
  Session,
  Part,
  Config,
  Todo,
  Command,
  PermissionRequest,
  QuestionRequest,
  LspStatus,
  McpStatus,
  McpResource,
  FormatterStatus,
  SessionStatus,
  ProviderListResponse,
  ProviderAuthMethod,
  VcsInfo,
  SnapshotFileDiff,
  ConsoleState,
} from "@zuckcli/sdk/v2"
import { createStore, produce, reconcile } from "solid-js/store"
import { useProject } from "./project"
import { useEvent } from "./event"
import { useSDK } from "./sdk"
import { useTuiStartup } from "./runtime"
import { createSimpleContext } from "./helper"
import { useArgs } from "./args"
import { batch, onMount } from "solid-js"
import path from "path"
import { useKV } from "./kv"
import { usePermission } from "./permission"

const emptyConsoleState: ConsoleState = {
  consoleManagedProviders: [],
  switchableOrgCount: 0,
}

function search<T>(items: T[], target: string, key: (item: T) => string) {
  let left = 0
  let right = items.length - 1
  while (left <= right) {
    const middle = Math.floor((left + right) / 2)
    const value = key(items[middle])
    if (value === target) return { found: true, index: middle }
    if (value < target) left = middle + 1
    else right = middle - 1
  }
  return { found: false, index: left }
}

export const {
  context: SyncContext,
  use: useSync,
  provider: SyncProvider,
} = createSimpleContext({
  name: "Sync",
  init: () => {
    const startup = useTuiStartup()
    const kv = useKV()
    const permission = usePermission()
    const [store, setStore] = createStore<{
      status: "loading" | "partial" | "complete"
      provider: Provider[]
      provider_default: Record<string, string>
      provider_next: ProviderListResponse
      console_state: ConsoleState
      capabilities: {
        experimentalBackgroundSubagents: boolean
      }
      provider_auth: Record<string, ProviderAuthMethod[]>
      agent: Agent[]
      command: Command[]
      permission: {
        [sessionID: string]: PermissionRequest[]
      }
      question: {
        [sessionID: string]: QuestionRequest[]
      }
      config: Config
      session: Session[]
      session_status: {
        [sessionID: string]: SessionStatus
      }
      session_diff: {
        [sessionID: string]: SnapshotFileDiff[]
      }
      todo: {
        [sessionID: string]: Todo[]
      }
      message: {
        [sessionID: string]: Message[]
      }
      part: {
        [messageID: string]: Part[]
      }
      lsp: LspStatus[]
      mcp: {
        [key: string]: McpStatus
      }
      mcp_resource: {
        [key: string]: McpResource
      }
      formatter: FormatterStatus[]
      vcs: VcsInfo | undefined
      diagnostics: Record<string, { ok: boolean; status?: number; error?: string }>
    }>({
      provider_next: {
        all: [],
        default: {},
        connected: [],
      },
      console_state: emptyConsoleState,
      capabilities: {
        experimentalBackgroundSubagents: false,
      },
      provider_auth: {},
      config: {},
      status: "loading",
      agent: [],
      permission: {},
      question: {},
      command: [
        { name: "init", description: "guided AGENTS.md setup", source: "command", hints: [] },
        { name: "review", description: "review changes [commit|branch|pr], defaults to uncommitted", source: "command", hints: [] },
        { name: "goal", description: "run a goal autonomously until it is verified", source: "command", hints: [] },
        { name: "loop", description: "run a goal or instruction periodically in the background", source: "command", hints: [] },
        { name: "local-llm", description: "configure local LLM provider (Ollama, HuggingFace, etc.)", source: "command", hints: [] },
        { name: "local-llm-manager", description: "manage local LLMs (status, start, stop)", source: "command", hints: [] },
      ],
      provider: [],
      provider_default: {},
      session: [],
      session_status: {},
      session_diff: {},
      todo: {},
      message: {},
      part: {},
      lsp: [],
      mcp: {},
      mcp_resource: {},
      formatter: [],
      vcs: undefined,
      diagnostics: {},
    })

    const event = useEvent()
    const project = useProject()
    const sdk = useSDK()

    const fullSyncedSessions = new Set<string>()
    const syncingSessions = new Map<string, Promise<void>>()
    const hydratingSessions = new Map<string, { messages: Set<string>; parts: Set<string> }>()
    const touchMessage = (sessionID: string, messageID: string) => {
      hydratingSessions.get(sessionID)?.messages.add(messageID)
    }
    const touchPart = (sessionID: string, partID: string) => {
      hydratingSessions.get(sessionID)?.parts.add(partID)
    }

    function sessionListQuery(): { scope?: "project"; path?: string } {
      if (!kv.get("session_directory_filter_enabled", true)) return { scope: "project" }
      if (!project.data.instance.path.worktree || !project.data.instance.path.directory) return { scope: "project" }
      return {
        path: path
          .relative(path.resolve(project.data.instance.path.worktree), project.data.instance.path.directory)
          .replaceAll("\\", "/"),
      }
    }

    function listSessions() {
      return sdk.client.session
        .list({ start: Date.now() - 30 * 24 * 60 * 60 * 1000, ...sessionListQuery() })
        .then((x) => (x.data ?? []).toSorted((a, b) => a.id.localeCompare(b.id)))
    }

    event.subscribe((event, { directory, workspace }) => {
      switch (event.type) {
        case "catalog.updated": {
          void sdk.client.command.list({ workspace }).then((x) => {
            const builtins: Command[] = [
              { name: "init", description: "guided AGENTS.md setup", source: "command", hints: [] },
              { name: "review", description: "review changes [commit|branch|pr], defaults to uncommitted", source: "command", hints: [] },
              { name: "goal", description: "run a goal autonomously until it is verified", source: "command", hints: [] },
              { name: "loop", description: "run a goal or instruction periodically in the background", source: "command", hints: [] },
              { name: "local-llm", description: "configure local LLM provider (Ollama, HuggingFace, etc.)", source: "command", hints: [] },
              { name: "local-llm-manager", description: "manage local LLMs (status, start, stop)", source: "command", hints: [] },
            ]
            const merged = [...builtins]
            for (const item of x.data ?? []) {
              if (!merged.some((b) => b.name === item.name)) {
                merged.push(item)
              }
            }
            setStore("command", reconcile(merged))
          })
          break
        }
        case "server.instance.disposed":
          void bootstrap()
          break
        case "permission.v2.replied":
        case "permission.replied": {
          const requests = store.permission[event.properties.sessionID]
          if (!requests) break
          const match = search(requests, event.properties.requestID, (r) => r.id)
          if (!match.found) break
          setStore(
            "permission",
            event.properties.sessionID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          break
        }

        case "permission.v2.asked":
        case "permission.asked": {
          const request = event.properties
          if (permission.mode === "auto") {
            void sdk.client.permission.reply({
              requestID: request.id,
              reply: "once",
              directory,
              workspace,
            })
            break
          }
          const requests = store.permission[request.sessionID]
          if (!requests) {
            setStore("permission", request.sessionID, [request])
            break
          }
          const match = search(requests, request.id, (r) => r.id)
          if (match.found) {
            setStore("permission", request.sessionID, match.index, reconcile(request))
            break
          }
          setStore(
            "permission",
            request.sessionID,
            produce((draft) => {
              draft.splice(match.index, 0, request)
            }),
          )
          break
        }

        case "question.v2.replied":
        case "question.v2.rejected":
        case "question.replied":
        case "question.rejected": {
          const requests = store.question[event.properties.sessionID]
          if (!requests) break
          const match = search(requests, event.properties.requestID, (r) => r.id)
          if (!match.found) break
          setStore(
            "question",
            event.properties.sessionID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          break
        }

        case "question.v2.asked":
        case "question.asked": {
          console.log("[sync] question.asked event received", JSON.stringify({ type: event.type, id: event.properties?.id, sessionID: event.properties?.sessionID }))
          const request = event.properties
          const requests = store.question[request.sessionID]
          if (!requests) {
            setStore("question", request.sessionID, [request])
            break
          }
          const match = search(requests, request.id, (r) => r.id)
          if (match.found) {
            setStore("question", request.sessionID, match.index, reconcile(request))
            break
          }
          setStore(
            "question",
            request.sessionID,
            produce((draft) => {
              draft.splice(match.index, 0, request)
            }),
          )
          break
        }

        case "todo.updated":
          setStore("todo", event.properties.sessionID, event.properties.todos)
          break

        case "session.diff":
          setStore("session_diff", event.properties.sessionID, event.properties.diff)
          break

        case "session.deleted": {
          const result = search(store.session, event.properties.info.id, (s) => s.id)
          if (result.found) {
            setStore(
              "session",
              produce((draft) => {
                draft.splice(result.index, 1)
              }),
            )
          }
          break
        }
        case "session.updated": {
          const result = search(store.session, event.properties.info.id, (s) => s.id)
          if (result.found) {
            setStore("session", result.index, reconcile(event.properties.info))
            break
          }
          setStore(
            "session",
            produce((draft) => {
              draft.splice(result.index, 0, event.properties.info)
            }),
          )
          break
        }

        case "session.next.moved": {
          const result = search(store.session, event.properties.sessionID, (s) => s.id)
          if (!result.found) break
          setStore(
            "session",
            result.index,
            produce((session) => {
              session.directory = event.properties.location.directory
              session.path = event.properties.subdirectory
              session.workspaceID = event.properties.location.workspaceID
              session.time.updated = event.properties.timestamp
            }),
          )
          break
        }

        case "session.status": {
          setStore("session_status", event.properties.sessionID, event.properties.status)
          break
        }

        case "message.updated": {
          touchMessage(event.properties.info.sessionID, event.properties.info.id)
          const messages = store.message[event.properties.info.sessionID]
          if (!messages) {
            setStore("message", event.properties.info.sessionID, [event.properties.info])
            break
          }
          const result = search(messages, event.properties.info.id, (m) => m.id)
          if (result.found) {
            setStore("message", event.properties.info.sessionID, result.index, reconcile(event.properties.info))
            break
          }
          setStore(
            "message",
            event.properties.info.sessionID,
            produce((draft) => {
              draft.splice(result.index, 0, event.properties.info)
            }),
          )
          const updated = store.message[event.properties.info.sessionID]
          if (updated.length > 100) {
            const oldest = updated[0]
            batch(() => {
              setStore(
                "message",
                event.properties.info.sessionID,
                produce((draft) => {
                  draft.shift()
                }),
              )
              setStore(
                "part",
                produce((draft) => {
                  delete draft[oldest.id]
                }),
              )
            })
          }
          break
        }
        case "message.removed": {
          touchMessage(event.properties.sessionID, event.properties.messageID)
          const messages = store.message[event.properties.sessionID]
          const result = search(messages, event.properties.messageID, (m) => m.id)
          if (result.found) {
            setStore(
              "message",
              event.properties.sessionID,
              produce((draft) => {
                draft.splice(result.index, 1)
              }),
            )
          }
          break
        }
        case "message.part.updated": {
          touchPart(event.properties.part.sessionID, event.properties.part.id)
          const parts = store.part[event.properties.part.messageID]
          if (!parts) {
            setStore("part", event.properties.part.messageID, [event.properties.part])
            break
          }
          const result = search(parts, event.properties.part.id, (p) => p.id)
          if (result.found) {
            setStore("part", event.properties.part.messageID, result.index, reconcile(event.properties.part))
            break
          }
          setStore(
            "part",
            event.properties.part.messageID,
            produce((draft) => {
              draft.splice(result.index, 0, event.properties.part)
            }),
          )
          break
        }

        case "message.part.delta": {
          const parts = store.part[event.properties.messageID]
          if (!parts) break
          const result = search(parts, event.properties.partID, (p) => p.id)
          if (!result.found) break
          touchPart(event.properties.sessionID, event.properties.partID)
          setStore(
            "part",
            event.properties.messageID,
            produce((draft) => {
              const part = draft[result.index]
              const field = event.properties.field as keyof typeof part
              const existing = part[field] as string | undefined
              ;(part[field] as string) = (existing ?? "") + event.properties.delta
            }),
          )
          break
        }

        case "message.part.removed": {
          touchPart(event.properties.sessionID, event.properties.partID)
          const parts = store.part[event.properties.messageID]
          const result = search(parts, event.properties.partID, (p) => p.id)
          if (result.found) {
            setStore(
              "part",
              event.properties.messageID,
              produce((draft) => {
                draft.splice(result.index, 1)
              }),
            )
          }
          break
        }

        case "lsp.updated": {
          const workspace = project.workspace.current()
          void sdk.client.lsp.status({ workspace }).then((x) => setStore("lsp", x.data ?? []))
          break
        }

        case "vcs.branch.updated": {
          if (workspace === project.workspace.current()) {
            setStore("vcs", { branch: event.properties.branch })
          }
          break
        }
      }
    })

    const args = useArgs()

    async function bootstrap(options?: { fatal?: boolean }) {
      const workspace = project.workspace.current()

      const diagnostics: Record<string, { ok: boolean; status?: number; error?: string }> = {}
      const logError = (label: string) => (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        const status = (err as any)?.cause?.status ?? 500
        diagnostics[label] = { ok: false, status, error: message }
        console.error(`[sync] ${label} failed (${status}): ${message}`)
      }
      const logOk = (label: string, status: number) => {
        diagnostics[label] = { ok: true, status }
      }

      console.log(`[sync] bootstrap workspace=${workspace ?? "(none)"}`)
      const projectPromise = project.sync()
      const sessionListPromise = projectPromise.then(() => listSessions())

      // blocking — all promises catch errors so the TUI never crashes on startup
      const providersPromise = sdk.client.config
        .providers({ workspace }, { throwOnError: true })
        .then((x) => { logOk("config.providers", x.response?.status ?? 200); return x.data! })
        .catch((err) => {
          logError("config.providers")(err)
          return { providers: [], default: {} }
        })
      const providerListPromise = sdk.client.provider
        .list({ workspace }, { throwOnError: true })
        .then((x) => { logOk("provider.list", x.response?.status ?? 200); return x.data! })
        .catch((err) => {
          logError("provider.list")(err)
          return { all: [], default: {}, connected: [] }
        })
      const capabilitiesPromise = sdk.client.experimental.capabilities
        .get({ workspace }, { throwOnError: true })
        .then((x) => { logOk("capabilities.get", x.response?.status ?? 200); return x.data })
        .catch((err) => {
          logError("capabilities.get")(err)
          return undefined
        })
      const consoleStatePromise = sdk.client.experimental.console
        .get({ workspace }, { throwOnError: true })
        .then((x) => { logOk("console.get", x.response?.status ?? 200); return x.data })
        .catch((err) => {
          logError("console.get")(err)
          return emptyConsoleState
        })
      const agentsPromise = sdk.client.app.agents({ workspace }, { throwOnError: true }).then((x) => {
        logOk("app.agents", x.response?.status ?? 200)
        return x
      }).catch((err) => {
        logError("app.agents")(err)
        return { data: [] }
      })
      const configPromise = sdk.client.config.get({ workspace }, { throwOnError: true }).then((x) => {
        logOk("config.get", x.response?.status ?? 200)
        return x
      }).catch((err) => {
        logError("config.get")(err)
        return { data: {} }
      })
      const commandPromise = sdk.client.command.list({ workspace }, { throwOnError: true }).then((x) => {
        logOk("command.list", x.response?.status ?? 200)
        return x.data ?? []
      }).catch((err) => {
        logError("command.list")(err)
        return []
      })
      const [providers, providerList, capabilities, consoleState, agents, config, commandList, sessions] = await Promise.all([
        providersPromise,
        providerListPromise,
        capabilitiesPromise,
        consoleStatePromise,
        agentsPromise.then((x) => (x as any)?.data ?? []),
        configPromise.then((x) => (x as any)?.data!),
        commandPromise,
        ...(args.continue ? [sessionListPromise] : []),
      ])

      const builtins: Command[] = [
        { name: "init", description: "guided AGENTS.md setup", source: "command", hints: [] },
        { name: "review", description: "review changes [commit|branch|pr], defaults to uncommitted", source: "command", hints: [] },
        { name: "goal", description: "run a goal autonomously until it is verified", source: "command", hints: [] },
        { name: "loop", description: "run a goal or instruction periodically in the background", source: "command", hints: [] },
        { name: "local-llm", description: "configure local LLM provider (Ollama, HuggingFace, etc.)", source: "command", hints: [] },
        { name: "local-llm-manager", description: "manage local LLMs (status, start, stop)", source: "command", hints: [] },
      ]
      const mergedCommands = [...builtins]
      for (const item of commandList) {
        if (!mergedCommands.some((b) => b.name === item.name)) {
          mergedCommands.push(item)
        }
      }

      batch(() => {
        setStore("provider", reconcile(providers.providers ?? []))
        setStore("provider_default", reconcile(providers.default ?? {}))
        setStore("provider_next", reconcile(providerList))
        if (capabilities) setStore("capabilities", "experimentalBackgroundSubagents", capabilities.backgroundSubagents === true)
        setStore("console_state", reconcile(consoleState))
        setStore("agent", reconcile(agents))
        setStore("config", reconcile(config))
        setStore("command", reconcile(mergedCommands))
        if (sessions !== undefined) setStore("session", reconcile(sessions))
      })

      if (store.status !== "complete") setStore("status", "partial")

      // non-blocking
      void Promise.all([
        ...(args.continue ? [] : [sessionListPromise.then((sessions) => setStore("session", reconcile(sessions)))]),
        consoleStatePromise.then((consoleState) => setStore("console_state", reconcile(consoleState))),
        sdk.client.lsp.status({ workspace }, { throwOnError: true }).then((x) => {
          logOk("lsp.status", 200)
          setStore("lsp", reconcile(x.data ?? []))
        }).catch((err) => {
          logError("lsp.status")(err)
          setStore("lsp", reconcile([]))
        }),
        sdk.client.mcp.status({ workspace }, { throwOnError: true }).then((x) => {
          logOk("mcp.status", 200)
          setStore("mcp", reconcile(x.data ?? {}))
        }).catch((err) => {
          logError("mcp.status")(err)
          setStore("mcp", reconcile({}))
        }),
        sdk.client.experimental.resource
          .list({ workspace }, { throwOnError: true })
          .then((x) => {
            logOk("resource.list", 200)
            setStore("mcp_resource", reconcile(x.data ?? {}))
          })
          .catch((err) => {
            logError("resource.list")(err)
            setStore("mcp_resource", reconcile({}))
          }),
        sdk.client.formatter.status({ workspace }, { throwOnError: true }).then((x) => {
          logOk("formatter.status", 200)
          setStore("formatter", reconcile(x.data ?? []))
        }).catch((err) => {
          logError("formatter.status")(err)
          setStore("formatter", reconcile([]))
        }),
        sdk.client.session.status({ workspace }, { throwOnError: true }).then((x) => {
          logOk("session.status", 200)
          setStore("session_status", reconcile(x.data ?? {}))
        }).catch((err) => {
          logError("session.status")(err)
          setStore("session_status", reconcile({}))
        }),
        sdk.client.provider.auth({ workspace }, { throwOnError: true }).then((x) => {
          logOk("provider.auth", 200)
          setStore("provider_auth", reconcile(x.data ?? {}))
        }).catch((err) => {
          logError("provider.auth")(err)
          setStore("provider_auth", reconcile({}))
        }),
        sdk.client.vcs.get({ workspace }, { throwOnError: true }).then((x) => {
          logOk("vcs.get", 200)
          setStore("vcs", reconcile(x.data))
        }).catch((err) => {
          logError("vcs.get")(err)
          setStore("vcs", reconcile(undefined))
        }),
        project.workspace.sync(),
      ]).then(() => {
        setStore("diagnostics", diagnostics)
        const failed = Object.entries(diagnostics).filter(([, d]) => !d.ok)
        const ok = Object.entries(diagnostics).filter(([, d]) => d.ok)
        console.log(`[sync] bootstrap complete — ${ok.length} ok, ${failed.length} failed`)
        if (failed.length > 0) {
          for (const [label, d] of failed) console.error(`[sync]   FAIL ${label}: ${d.status} ${d.error}`)
        }
        setStore("status", "complete")
      }).catch((err) => {
        logError("bootstrap.nonBlocking")(err)
        setStore("status", "complete")
      })
    }

    onMount(() => {
      void bootstrap()
    })

    const result = {
      data: store,
      set: setStore,
      get status() {
        return store.status
      },
      get ready() {
        if (startup.skipInitialLoading) return true
        return store.status !== "loading"
      },
      get path() {
        return project.instance.path()
      },
      session: {
        get(sessionID: string) {
          const match = search(store.session, sessionID, (s) => s.id)
          if (match.found) return store.session[match.index]
          return undefined
        },
        query() {
          return sessionListQuery()
        },
        async refresh() {
          const list = await listSessions()
          setStore("session", reconcile(list))
        },
        status(sessionID: string) {
          const session = result.session.get(sessionID)
          if (!session) return "idle"
          if (session.time.compacting) return "compacting"
          const messages = store.message[sessionID] ?? []
          const last = messages.at(-1)
          if (!last) return "idle"
          if (last.role === "user") return "working"
          return last.time.completed ? "idle" : "working"
        },
        async sync(sessionID: string) {
          if (fullSyncedSessions.has(sessionID)) return
          const syncing = syncingSessions.get(sessionID)
          if (syncing) return syncing
          const tracker = { messages: new Set<string>(), parts: new Set<string>() }
          hydratingSessions.set(sessionID, tracker)
          const task = (async () => {
            const [session, messages, todo, diff] = await Promise.all([
              sdk.client.session.get({ sessionID }, { throwOnError: true }),
              sdk.client.session.messages({ sessionID, limit: 100 }),
              sdk.client.session.todo({ sessionID }),
              sdk.client.session.diff({ sessionID }),
            ])
            setStore(
              produce((draft) => {
                const match = search(draft.session, sessionID, (s) => s.id)
                if (match.found) draft.session[match.index] = session.data!
                if (!match.found) draft.session.splice(match.index, 0, session.data!)
                draft.todo[sessionID] = todo.data ?? []
                const currentMessages = draft.message[sessionID] ?? []
                const infos = (messages.data ?? []).flatMap((message) => {
                  if (!tracker.messages.has(message.info.id)) return [message.info]
                  const current = currentMessages.find((item) => item.id === message.info.id)
                  return current ? [current] : []
                })
                infos.push(
                  ...currentMessages.filter(
                    (message) => tracker.messages.has(message.id) && !infos.some((item) => item.id === message.id),
                  ),
                )
                const removed = infos.slice(0, -100)
                const visible = infos.slice(-100)
                const visibleIDs = new Set(visible.map((message) => message.id))
                for (const message of messages.data ?? []) {
                  if (!visibleIDs.has(message.info.id)) {
                    delete draft.part[message.info.id]
                    continue
                  }
                  const currentParts = draft.part[message.info.id] ?? []
                  const parts = message.parts.flatMap((part) => {
                    const current = currentParts.find((item) => item.id === part.id)
                    if (tracker.parts.has(part.id)) return current ? [current] : []
                    if (
                      current &&
                      (part.type === "text" || part.type === "reasoning") &&
                      (current.type === "text" || current.type === "reasoning") &&
                      part.text.length === 0 &&
                      current.text.length > 0
                    ) {
                      return [current]
                    }
                    return [part]
                  })
                  parts.push(
                    ...currentParts.filter(
                      (part) => tracker.parts.has(part.id) && !parts.some((item) => item.id === part.id),
                    ),
                  )
                  draft.part[message.info.id] = parts
                }
                for (const message of removed) delete draft.part[message.id]
                draft.message[sessionID] = visible
                draft.session_diff[sessionID] = diff.data ?? []
              }),
            )
            fullSyncedSessions.add(sessionID)
          })().finally(() => {
            syncingSessions.delete(sessionID)
            hydratingSessions.delete(sessionID)
          })
          syncingSessions.set(sessionID, task)
          return task
        },
      },
      bootstrap,
    }
    return result
  },
})
