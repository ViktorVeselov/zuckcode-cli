import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3DoGenerateResult,
  LanguageModelV3DoStreamResult,
  LanguageModelV3StreamPart,
} from "@ai-sdk/provider"

export class MetaAILanguageModel implements LanguageModelV3 {
  readonly specificationVersion = "v3"
  readonly provider = "meta"
  readonly supportsStructuredOutputs = false

  constructor(
    readonly modelId: string,
    private readonly apiKey: string,
    private readonly baseURL: string = "https://api.meta.ai/v1"
  ) {}

  private convertMessages(prompt: LanguageModelV3CallOptions["prompt"]): any[] {
    const result: any[] = []
    for (const msg of prompt) {
      const contentParts: any[] = []
      if (msg.role === "system") {
        contentParts.push({
          type: "input_text" as const,
          text: msg.content,
        })
        result.push({
          role: "system" as const,
          content: contentParts,
        })
      } else if (msg.role === "user") {
        for (const part of msg.content) {
          if (part.type === "text") {
            contentParts.push({
              type: "input_text" as const,
              text: part.text,
            })
          }
        }
        result.push({
          role: "user" as const,
          content: contentParts,
        })
      } else if (msg.role === "assistant") {
        const text = msg.content
          .filter((p): p is { type: "text"; text: string } => p.type === "text")
          .map((p) => p.text)
          .join("")
        result.push({
          role: "assistant" as const,
          content: text,
        })
      }
    }
    return result
  }

  async doGenerate(options: LanguageModelV3CallOptions): Promise<LanguageModelV3DoGenerateResult> {
    const input = this.convertMessages(options.prompt)
    const payload = {
      model: this.modelId,
      input,
      stream: false,
    }

    const response = await fetch(`${this.baseURL}/responses`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: options.abortSignal,
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Meta AI API error: ${response.status} - ${errorText}`)
    }

    const data = await response.json() as any
    const text =
      data.output_text ??
      data.output?.[0]?.content?.[0]?.text ??
      data.output?.[0]?.text ??
      data.choices?.[0]?.message?.content ??
      ""

    return {
      text,
      finishReason: "stop",
      usage: {
        inputTokens: {
          total: data.usage?.prompt_tokens ?? 0,
          noCache: undefined,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: {
          total: data.usage?.completion_tokens ?? 0,
          text: undefined,
          reasoning: undefined,
        },
      },
      rawCall: { rawPrompt: input, rawSettings: { model: this.modelId } },
      rawResponse: { headers: {} },
    }
  }

  async doStream(options: LanguageModelV3CallOptions): Promise<LanguageModelV3DoStreamResult> {
    const input = this.convertMessages(options.prompt)
    const payload = {
      model: this.modelId,
      input,
      stream: true,
    }

    const response = await fetch(`${this.baseURL}/responses`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: options.abortSignal,
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Meta AI API error: ${response.status} - ${errorText}`)
    }

    const reader = response.body?.getReader()
    if (!reader) {
      throw new Error("No response body reader available")
    }

    const stream = new ReadableStream<LanguageModelV3StreamPart>({
      async start(controller) {
        const decoder = new TextDecoder()
        let buffer = ""
        let textId = 0
        let textStarted = false
        const currentTextId = () => `text-${textId}`
        let usage: { inputTokens?: number; outputTokens?: number } = {}

        function startText(controller: ReadableStreamDefaultController<LanguageModelV3StreamPart>) {
          if (!textStarted) {
            textStarted = true
            controller.enqueue({ type: "text-start", id: currentTextId() })
          }
        }

        function endText(controller: ReadableStreamDefaultController<LanguageModelV3StreamPart>) {
          if (textStarted) {
            textStarted = false
            controller.enqueue({ type: "text-end", id: currentTextId() })
            textId++
          }
        }

        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break

            buffer += decoder.decode(value, { stream: true })
            const lines = buffer.split("\n")
            buffer = lines.pop() ?? ""

            for (const line of lines) {
              const cleaned = line.trim()
              if (!cleaned) continue
              if (cleaned.startsWith("data: ")) {
                const dataStr = cleaned.slice(6)
                if (dataStr === "[DONE]") continue
                try {
                  const data = JSON.parse(dataStr)

                  if (data.type === "response.completed" || data.type === "response.incomplete") {
                    endText(controller)
                    const u = data.response?.usage
                    if (u) {
                      usage = {
                        inputTokens: u.input_tokens,
                        outputTokens: u.output_tokens,
                      }
                    }
                    continue
                  }

                  const textDelta =
                    data.delta ??
                    data.output_text ??
                    data.output?.[0]?.content?.[0]?.text ??
                    data.output?.[0]?.text ??
                    data.choices?.[0]?.delta?.content

                  if (textDelta) {
                    startText(controller)
                    controller.enqueue({ type: "text-delta", id: currentTextId(), delta: textDelta })
                  }
                } catch (e) {
                  // Ignore parsing errors for empty/heartbeat lines
                }
              }
            }
          }
          endText(controller)
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: {
              inputTokens: {
                total: usage.inputTokens ?? 0,
                noCache: undefined,
                cacheRead: undefined,
                cacheWrite: undefined,
              },
              outputTokens: {
                total: usage.outputTokens ?? 0,
                text: undefined,
                reasoning: undefined,
              },
            },
          })
          controller.close()
        } catch (error) {
          controller.error(error)
        }
      },
    })

    return {
      stream,
      rawCall: { rawPrompt: input, rawSettings: { model: this.modelId } },
      rawResponse: { headers: {} },
    }
  }
}
