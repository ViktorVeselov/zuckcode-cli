import { run as runTui, type TuiInput } from "@zuckcli/tui"
import { Global } from "@zuckcli/core/global"
import { AppNodeBuilder } from "@zuckcli/core/effect/app-node-builder"
import { Effect } from "effect"

export function run(input: TuiInput) {
  return runTui(input).pipe(Effect.provide(AppNodeBuilder.build(Global.node)))
}
