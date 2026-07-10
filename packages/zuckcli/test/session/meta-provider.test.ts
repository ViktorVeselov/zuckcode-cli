import { describe, expect, test, mock } from "bun:test"
import { MetaAILanguageModel } from "../../src/provider/meta"

describe("MetaAILanguageModel", () => {
  test("instantiation", () => {
    const model = new MetaAILanguageModel("muse-spark-1.1", "test-key")
    expect(model.modelId).toBe("muse-spark-1.1")
    expect(model.provider).toBe("meta")
  })

  test("doGenerate", async () => {
    const model = new MetaAILanguageModel("muse-spark-1.1", "test-key")
    
    const mockFetch = mock((url: string, init?: RequestInit) => {
      expect(url).toBe("https://api.meta.ai/v1/responses")
      expect(init?.method).toBe("POST")
      expect(init?.headers).toEqual({
        "Authorization": "Bearer test-key",
        "Content-Type": "application/json",
      })
      const body = JSON.parse(init?.body as string)
      expect(body.model).toBe("muse-spark-1.1")
      expect(body.stream).toBe(false)
      expect(body.input).toEqual([
        {
          role: "user",
          content: [{ type: "input_text", text: "Hello" }]
        }
      ])

      return Promise.resolve(new Response(JSON.stringify({
        output_text: "Hello from Meta AI",
        usage: { prompt_tokens: 10, completion_tokens: 20 }
      })))
    })

    const originalFetch = globalThis.fetch
    globalThis.fetch = mockFetch as any

    try {
      const result = await model.doGenerate({
        prompt: [
          { role: "user", content: [{ type: "text", text: "Hello" }] }
        ],
        mode: { type: "regular" }
      })

      expect(result.text).toBe("Hello from Meta AI")
      expect(result.finishReason).toBe("stop")
      expect(result.usage.promptTokens).toBe(10)
      expect(result.usage.completionTokens).toBe(20)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("doStream", async () => {
    const model = new MetaAILanguageModel("muse-spark-1.1", "test-key")

    const mockFetch = mock((url: string, init?: RequestInit) => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("data: {\"output_text\": \"Hello\"}\n"))
          controller.enqueue(new TextEncoder().encode("data: {\"output_text\": \" World\"}\n"))
          controller.enqueue(new TextEncoder().encode("data: [DONE]\n"))
          controller.close()
        }
      })
      return Promise.resolve(new Response(stream, {
        headers: { "Content-Type": "text/event-stream" }
      }))
    })

    const originalFetch = globalThis.fetch
    globalThis.fetch = mockFetch as any

    try {
      const result = await model.doStream({
        prompt: [
          { role: "user", content: [{ type: "text", text: "Hello" }] }
        ],
        mode: { type: "regular" }
      })

      const reader = result.stream.getReader()
      const chunks: any[] = []
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
      }

      expect(chunks).toEqual([
        { type: "text-delta", textDelta: "Hello" },
        { type: "text-delta", textDelta: " World" },
        { type: "finish", finishReason: "stop", usage: { promptTokens: 0, completionTokens: 0 } }
      ])
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
