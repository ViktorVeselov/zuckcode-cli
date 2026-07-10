import { Effect } from "effect"
import type { Scope } from "effect"
import { define } from "@zuckcli/plugin/v2/effect/plugin"
import { Integration } from "../../integration"
import { ProviderV2 } from "../../provider"
import type { PluginInternal } from "../internal"

const BASE_URL = "https://api.llama.com/compat/v1/"

export const MetaPlugin = define({
  id: "meta",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.integration.transform((draft) => {
      draft.update("meta", (integration) => {
        integration.name = "Meta Llama"
      })
      draft.method.update({ integrationID: "meta", method: { type: "key", label: "API key" } })
      draft.method.update({ integrationID: "meta", method: { type: "env", names: ["LLAMA_API_KEY"] } })
    })

    yield* ctx.catalog.transform(
      Effect.fn(function* (evt) {
        const providerID = ProviderV2.ID.meta
        evt.provider.update(providerID, (provider) => {
          provider.name = "Meta Llama"
          provider.integrationID = Integration.ID.make("meta")
          provider.api = {
            type: "aisdk",
            package: "@ai-sdk/openai-compatible",
            url: BASE_URL,
          }
        })
      }),
    )
  }),
} satisfies PluginInternal.Plugin<PluginInternal.Requirements | Scope.Scope>)
