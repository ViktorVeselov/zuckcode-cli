import { Flag } from "@zuckcli/core/flag/flag"
import { Effect } from "effect"
import path from "path"

const preserveExerciseGlobalRoot = !!process.env.ZUCKCLI_HTTPAPI_EXERCISE_GLOBAL
export const exerciseGlobalRoot =
  process.env.ZUCKCLI_HTTPAPI_EXERCISE_GLOBAL ??
  path.join(process.env.TMPDIR ?? "/tmp", `zuckcli-httpapi-global-${process.pid}`)
process.env.XDG_DATA_HOME = path.join(exerciseGlobalRoot, "data")
process.env.XDG_CONFIG_HOME = path.join(exerciseGlobalRoot, "config")
process.env.XDG_STATE_HOME = path.join(exerciseGlobalRoot, "state")
process.env.XDG_CACHE_HOME = path.join(exerciseGlobalRoot, "cache")
process.env.ZUCKCLI_DISABLE_SHARE = "true"
export const exerciseConfigDirectory = path.join(exerciseGlobalRoot, "config", "zuckcli")
export const exerciseDataDirectory = path.join(exerciseGlobalRoot, "data", "zuckcli")

const preserveExerciseDatabase = !!process.env.ZUCKCLI_HTTPAPI_EXERCISE_DB
export const exerciseDatabasePath =
  process.env.ZUCKCLI_HTTPAPI_EXERCISE_DB ??
  path.join(process.env.TMPDIR ?? "/tmp", `zuckcli-httpapi-exercise-${process.pid}.db`)
process.env.ZUCKCLI_DB = exerciseDatabasePath
Flag.ZUCKCLI_DB = exerciseDatabasePath

export const original = {
  ZUCKCLI_SERVER_PASSWORD: Flag.ZUCKCLI_SERVER_PASSWORD,
  ZUCKCLI_SERVER_USERNAME: Flag.ZUCKCLI_SERVER_USERNAME,
}

export const cleanupExercisePaths = Effect.promise(async () => {
  const fs = await import("fs/promises")
  if (!preserveExerciseDatabase) {
    await Promise.all(
      [exerciseDatabasePath, `${exerciseDatabasePath}-wal`, `${exerciseDatabasePath}-shm`].map((file) =>
        fs.rm(file, { force: true }).catch(() => undefined),
      ),
    )
  }
  if (!preserveExerciseGlobalRoot)
    await fs.rm(exerciseGlobalRoot, { recursive: true, force: true }).catch(() => undefined)
})
