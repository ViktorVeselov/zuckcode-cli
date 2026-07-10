import { Effect, Context, Layer } from "effect"
import { Config } from "@/config/config"
import { ConfigV1 } from "@zuckcli/core/v1/config/config"
import * as State from "./local-llm-state"
import { Process } from "@/util/process"
import { LayerNode } from "@zuckcli/core/effect/layer-node"

export class Service extends Context.Service<Service, Interface>()("@zuckcli/LocalLlmManager") {}

export interface ManagedModelInfo {
  readonly key: string
  readonly providerID: string
  readonly modelID: string
  readonly modelName?: string
  readonly modelId?: string
  readonly serverType: string
  readonly startCommand: string[]
  readonly port: number
  readonly pid?: number
  readonly status: "running" | "stopped"
  readonly managed?: boolean
  readonly source?: "config" | "discovered"
  readonly capabilities?: string[]
}

export interface Interface {
  readonly list: Effect.Effect<ManagedModelInfo[]>
  readonly start: (key: string) => Effect.Effect<void>
  readonly stop: (key: string) => Effect.Effect<void>
  readonly startAll: Effect.Effect<void>
  readonly cleanup: Effect.Effect<void>
}

function inferServerType(url: string): string {
  const lower = url.toLowerCase()
  if (lower.includes("11434") || lower.includes("ollama")) return "ollama"
  if (lower.includes("8080")) return "llamacpp"
  if (lower.includes("1234") || lower.includes("lmstudio")) return "lmstudio"
  return "custom"
}

function inferPort(url: string): number {
  const match = url.match(/:(\d+)/)
  if (match) return parseInt(match[1], 10)
  return 11434
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const ALLOWED_COMMANDS = new Set([
  "ollama", "ollama.exe",
  "llama-cli", "llama-cli.exe", "llama-server", "llama-server.exe",
  "lmstudio", "lmstudio.exe",
])

function validateUrl(url: string): { valid: boolean; host: string; port: number } {
  try {
    const u = new URL(url)
    if (!["http:", "https:"].includes(u.protocol)) return { valid: false, host: "", port: 0 }
    const port = u.port ? parseInt(u.port, 10) : (u.protocol === "https:" ? 443 : 80)
    if (port < 1 || port > 65535) return { valid: false, host: "", port: 0 }
    return { valid: true, host: u.hostname, port }
  } catch { return { valid: false, host: "", port: 0 } }
}

async function discoverOllamaModels(baseUrl: string): Promise<Array<{ name: string; size: number; capabilities?: string[] }>> {
  try {
    let cleanUrl = baseUrl.replace(/\/+$/, "")
    if (cleanUrl.endsWith("/v1")) {
      cleanUrl = cleanUrl.slice(0, -3).replace(/\/+$/, "")
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    try {
      const res = await fetch(`${cleanUrl}/api/tags`, { signal: controller.signal })
      if (!res.ok) return []
      const data = await res.json() as { models?: Array<{ name: string; size: number; capabilities?: string[] }> }
      return (data.models ?? []).map((m) => ({ name: m.name, size: m.size, capabilities: m.capabilities }))
    } finally {
      clearTimeout(timer)
    }
  } catch { return [] }
}

function findManagedModels(cfg: ConfigV1.Info): Array<{
  providerID: string
  modelID: string
  modelName?: string
  modelId?: string
  startCommand: string[]
  port: number
  serverType: string
  url: string
}> {
  const result: Array<{
    providerID: string
    modelID: string
    modelName?: string
    modelId?: string
    startCommand: string[]
    port: number
    serverType: string
    url: string
  }> = []

  const providers = cfg.provider ?? cfg.providers ?? {}
  for (const [providerID, provider] of Object.entries(providers)) {
    const models = (provider as any).models ?? {}
    const rawApi = (provider as any).api
    const url = typeof rawApi === "string" ? rawApi : (rawApi as any)?.url ?? ""
    for (const [modelID, model] of Object.entries(models)) {
      const m = model as any
      if (m.managed) {
        const serverType = inferServerType(url)
        const ollamaModelName = serverType === "ollama" ? (m.id ?? m.name ?? modelID) : modelID
        const startCmd = Array.isArray(m.startCommand) && m.startCommand.length > 0
          ? m.startCommand
          : serverType === "ollama"
            ? ["ollama", "run", ollamaModelName]
            : serverType === "llamacpp"
              ? ["llama-cli", "--model", modelID]
              : []
        result.push({
          providerID,
          modelID,
          modelName: m.name,
          modelId: m.id,
          startCommand: startCmd,
          port: inferPort(url),
          serverType,
          url,
        })
      }
    }
  }

  return result
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service

    const waitForServer = (apiUrl: string, key: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (!apiUrl) {
          yield* Effect.logWarning(`no API URL for ${key}, skipping health check`)
          return yield* Effect.void
        }
        let baseUrl = apiUrl.replace(/\/+$/, "")
        if (baseUrl.endsWith("/v1")) {
          baseUrl = baseUrl.slice(0, -3).replace(/\/+$/, "")
        }
        const healthUrls = [
          `${baseUrl}/v1/models`,
          `${baseUrl}/api/tags`,
          `${baseUrl}/health`,
          `${baseUrl}/ready`,
          `${baseUrl}/v1/health`,
          baseUrl,
        ]

        const checkOnce = Effect.gen(function* () {
          for (const endpoint of healthUrls) {
            const ok = yield* Effect.promise<boolean>(async () => {
              const controller = new AbortController()
              const timer = setTimeout(() => controller.abort(), 5000)
              try {
                const res = await fetch(endpoint, { signal: controller.signal, method: "GET" })
                return res.ok
              } catch {
                return false
              } finally {
                clearTimeout(timer)
              }
            })
            if (ok) return true
          }
          return false
        })

        const maxAttempts = 60
        for (let i = 0; i < maxAttempts; i++) {
          const ok = yield* checkOnce
          if (ok) {
            yield* Effect.logInfo(`server ready: ${key}`)
            return yield* Effect.void
          }
          if (i === 0) yield* Effect.logInfo(`waiting for ${key} server to start...`)
          yield* Effect.sleep("2 seconds")
        }
        yield* Effect.logError(`${key} server not ready after ${maxAttempts * 2}s`)
        return yield* Effect.void
      })

    const startOne = (
      providerID: string,
      modelID: string,
      startCmd: string[],
      apiUrl: string,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        // Validate URL
        const urlValidation = validateUrl(apiUrl)
        if (!urlValidation.valid) {
          yield* Effect.logError(`Invalid API URL: ${apiUrl}`)
          return
        }

        // Validate command allowlist
        const cmdName = startCmd[0]?.toLowerCase().replace(/\.exe$/, "")
        if (!ALLOWED_COMMANDS.has(cmdName)) {
          yield* Effect.logError(`Blocked unallowed command: ${cmdName}. Allowed: ${[...ALLOWED_COMMANDS].join(", ")}`)
          return
        }

        const key = State.makeManagedModelKey(providerID, modelID)
        let state = yield* State.load()
        const existing = State.getManagedModel(state, key)
        if (existing?.status === "running" && existing.pid) return

        const child = yield* Effect.try({
          try: () => Process.spawn(startCmd, { stdin: "ignore", timeout: 0 }),
          catch: (e) => new Error(`failed to spawn ${key}: ${String(e)}`),
        })
        state = State.updatePid(state, key, child.pid!)
        yield* State.save(state)
        yield* Effect.logInfo(`started managed model: ${key} (pid ${child.pid})`)

        yield* waitForServer(apiUrl, key).pipe(Effect.catch((e) => Effect.logWarning(String(e))))
      }).pipe(Effect.catch((e) => Effect.logError(String(e))))

    const list = Effect.gen(function* () {
      yield* config.invalidate()
      const cfg = yield* config.get()
      const state = yield* State.load()
      const managed = findManagedModels(cfg)

      // Auto-discover Ollama models from running servers
      const ollamaUrls = [...new Set(managed
        .filter(m => m.serverType === "ollama")
        .map(m => m.url))]

      const discoveredModels: Array<{ name: string; size: number; capabilities?: string[] }> = []
      for (const url of ollamaUrls) {
        const models = yield* Effect.promise(() => discoverOllamaModels(url))
          .pipe(Effect.catch(() => Effect.succeed([] as Array<{ name: string; size: number; capabilities?: string[] }>)))
        discoveredModels.push(...models)
      }

      // Merge: show all discovered, mark managed ones
      const allModels = new Map<string, Record<string, unknown>>()
      for (const m of managed) {
        allModels.set(m.modelID, { ...m, managed: true, source: "config" })
      }
      for (const d of discoveredModels) {
        if (!allModels.has(d.name)) {
          allModels.set(d.name, {
            providerID: "ollama",
            modelID: d.name,
            serverType: "ollama",
            startCommand: ["ollama", "run", d.name],
            port: 11434,
            managed: false,
            source: "discovered",
            capabilities: d.capabilities,
          })
        } else {
          const existing = allModels.get(d.name)!
          allModels.set(d.name, {
            ...existing,
            capabilities: d.capabilities,
          })
        }
      }

      return Array.from(allModels.values()).map(m => {
        const key = State.makeManagedModelKey(m.providerID as string, m.modelID as string)
        const entry = State.getManagedModel(state, key)
        return {
          key,
          providerID: m.providerID as string,
          modelID: m.modelID as string,
          modelName: m.modelName as string | undefined,
          modelId: m.modelId as string | undefined,
          serverType: (m.serverType as string) ?? "ollama",
          startCommand: m.startCommand as string[],
          port: (m.port as number) ?? 11434,
          status: (entry?.status ?? "stopped") as "running" | "stopped",
          pid: entry?.pid,
          managed: (m.managed as boolean) ?? false,
          source: m.source as "config" | "discovered" | undefined,
          capabilities: m.capabilities as string[] | undefined,
        } satisfies ManagedModelInfo
      })
    })

    const start: Interface["start"] = (key: string) =>
      Effect.gen(function* () {
        const cfg = yield* config.get()
        const managed = findManagedModels(cfg)
        const match = managed.find((m) => State.makeManagedModelKey(m.providerID, m.modelID) === key)
        if (!match) {
          yield* Effect.logWarning(`managed model not found: ${key}`)
          return
        }
        if (match.startCommand.length === 0) {
          yield* Effect.logWarning(`no start command for managed model: ${key}`)
          return
        }
        yield* startOne(match.providerID, match.modelID, match.startCommand, match.url)
      })

    const stop: Interface["stop"] = (key: string) =>
      Effect.gen(function* () {
        let state = yield* State.load()
        const entry = State.getManagedModel(state, key)
        if (!entry || entry.status !== "running" || !entry.pid) {
          yield* Effect.logInfo(`model not running: ${key}`)
          return
        }

        yield* Effect.promise(async () => {
          const proc = { pid: entry.pid!, exitCode: null, signalCode: null } as import("child_process").ChildProcess
          await Process.stop(proc)
        })

        state = State.clearPid(state, key)
        yield* State.save(state)
        yield* Effect.logInfo(`stopped managed model: ${key}`)
      })

    const startAll: Interface["startAll"] = Effect.gen(function* () {
      const cfg = yield* config.get()
      const state = yield* State.load()
      const managed = findManagedModels(cfg)
      for (const m of managed) {
        const key = State.makeManagedModelKey(m.providerID, m.modelID)
        const entry = State.getManagedModel(state, key)
        if (entry?.status !== "running" && m.startCommand.length > 0) {
          yield* startOne(m.providerID, m.modelID, m.startCommand, m.url)
        }
      }
    }).pipe(Effect.catch((e) => Effect.logWarning(String(e))))

    const cleanup: Interface["cleanup"] = Effect.gen(function* () {
      const state = yield* State.load()
      const running = Object.values(state.models).filter((m) => m.status === "running" && m.pid)
      for (const entry of running) {
        yield* stop(entry.key).pipe(Effect.ignore)
      }
    })

    // Orphan cleanup: mark stale PIDs from previous sessions
    let state = yield* State.load()
    let dirty = false
    for (const [key, entry] of Object.entries(state.models)) {
      if (entry.status === "running" && entry.pid && !isPidAlive(entry.pid)) {
        state = State.clearPid(state, key)
        dirty = true
        yield* Effect.logWarning(`cleaned up stale PID ${entry.pid} for ${key}`)
      }
    }
    if (dirty) yield* State.save(state)

    // Register cleanup finalizer so managed processes are killed on shutdown
    yield* Effect.addFinalizer(() => cleanup.pipe(Effect.ignore))

    const svc: Interface = { list, start, stop, startAll, cleanup }
    return Service.of(svc)
  }),
)

export const node = LayerNode.make({ service: Service, layer, deps: [Config.node] })

export * as LocalLlmManager from "./local-llm-manager"
