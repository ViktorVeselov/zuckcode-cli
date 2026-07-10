import { Effect, Option, Schema } from "effect"
import fs from "fs/promises"
import path from "path"
import { Global } from "@zuckcli/core/global"

const stateFileName = "local-llms.json"

export const ManagedModelEntry = Schema.Struct({
  key: Schema.String,
  providerID: Schema.String,
  modelID: Schema.String,
  serverType: Schema.String,
  startCommand: Schema.mutable(Schema.Array(Schema.String)),
  port: Schema.Number,
  pid: Schema.optional(Schema.Number),
  status: Schema.Union([Schema.Literal("running"), Schema.Literal("stopped")]),
})
export type ManagedModelEntry = Schema.Schema.Type<typeof ManagedModelEntry>

export const StateFile = Schema.Struct({
  models: Schema.Record(Schema.String, ManagedModelEntry),
})
export type StateFile = Schema.Schema.Type<typeof StateFile>

const decodeStateFile = Schema.decodeUnknownOption(StateFile)

function stateFilePath(): string {
  return path.join(Global.Path.state, stateFileName)
}

export function load(): Effect.Effect<StateFile> {
  return Effect.promise(async () => {
    const filePath = stateFilePath()
    try {
      const text = await fs.readFile(filePath, "utf-8")
      const parsed = JSON.parse(text)
      const decoded = decodeStateFile(parsed)
      return Option.getOrElse(decoded, () => ({ models: {} }) as StateFile)
    } catch {
      return { models: {} } as StateFile
    }
  })
}

export function save(state: StateFile): Effect.Effect<void> {
  return Effect.gen(function* () {
    const filePath = stateFilePath()
    const dir = path.dirname(filePath)
    yield* Effect.promise(() => fs.mkdir(dir, { recursive: true }))
    const text = JSON.stringify(state, null, 2)
    const tmpPath = filePath + ".tmp"
    yield* Effect.promise(() => fs.writeFile(tmpPath, text, "utf-8"))
    yield* Effect.promise(() => fs.rename(tmpPath, filePath))
  })
}

export function getManagedModel(state: StateFile, key: string): ManagedModelEntry | undefined {
  return state.models[key]
}

export function setManagedModel(state: StateFile, entry: ManagedModelEntry): StateFile {
  return {
    ...state,
    models: { ...state.models, [entry.key]: entry },
  }
}

export function removeManagedModel(state: StateFile, key: string): StateFile {
  const { [key]: _, ...rest } = state.models
  return { ...state, models: rest }
}

export function updatePid(state: StateFile, key: string, pid: number): StateFile {
  const entry = state.models[key]
  if (!entry) return state
  return setManagedModel(state, { ...entry, pid, status: "running" })
}

export function clearPid(state: StateFile, key: string): StateFile {
  const entry = state.models[key]
  if (!entry) return state
  return setManagedModel(state, { ...entry, pid: undefined, status: "stopped" })
}

export function makeManagedModelKey(providerID: string, modelID: string): string {
  return `${providerID}/${modelID}`
}

export * as LocalLlmState from "./local-llm-state"
