import { OpenAICompatiblePlugin } from "./provider/openai-compatible"
import { MetaPlugin } from "./provider/meta"
import type { PluginInternal } from "./internal"
import type { Scope } from "effect"

export const ProviderPlugins: PluginInternal.Plugin<PluginInternal.Requirements | Scope.Scope>[] = [
  OpenAICompatiblePlugin,
  MetaPlugin,
]

