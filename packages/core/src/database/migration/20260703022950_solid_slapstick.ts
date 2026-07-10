import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260703022950_solid_slapstick",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`session\` ADD \`mode\` text;`)
    })
  },
} satisfies DatabaseMigration.Migration
