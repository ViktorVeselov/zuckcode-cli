import type { Config } from "@/config/config"
import { ConfigV1 } from "@zuckcli/core/v1/config/config"
import { SessionV1 } from "@zuckcli/core/v1/session"
import type { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import type { MessageV2 } from "./message-v2"

const COMPACTION_BUFFER = 20_000

export function usable(input: { cfg: ConfigV1.Info; model: Provider.Model; outputTokenMax?: number }) {
  const context = input.model.limit.context
  if (context === 0) return 0

  const outputMax = ProviderTransform.maxOutputTokens(input.model, input.outputTokenMax)
  const cappedOutputMax = outputMax !== undefined ? Math.min(outputMax, Math.floor(context * 0.5)) : undefined
  const reserved =
    input.cfg.compaction?.reserved ??
    (cappedOutputMax !== undefined ? Math.min(COMPACTION_BUFFER, cappedOutputMax) : COMPACTION_BUFFER)
  return input.model.limit.input
    ? Math.max(0, input.model.limit.input - reserved)
    : Math.max(0, context - (cappedOutputMax ?? COMPACTION_BUFFER))
}

export function isOverflow(input: {
  cfg: ConfigV1.Info
  tokens: SessionV1.Assistant["tokens"]
  model: Provider.Model
  outputTokenMax?: number
}) {
  if (input.cfg.compaction?.auto === false) return false
  if (input.model.limit.context === 0) return false

  const count =
    input.tokens.total || input.tokens.input + input.tokens.output + input.tokens.cache.read + input.tokens.cache.write
  return count >= usable(input)
}
