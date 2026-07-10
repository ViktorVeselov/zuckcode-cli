import { describe, expect, test, beforeAll, afterAll } from "bun:test"
import { Effect } from "effect"
import { getModelSuggestions, type HardwareProfile } from "../../src/util/hardware"

const mockModels = [
  { id: "Qwen/Qwen3-Coder-30B-A3B-Instruct" },
  { id: "Qwen/Qwen2.5-Coder-14B-Instruct" },
  { id: "Qwen/Qwen2.5-Coder-7B-Instruct" },
  { id: "Qwen/Qwen2.5-Coder-1.5B-Instruct" },
]

const originalFetch = global.fetch

describe("util.hardware", () => {
  beforeAll(() => {
    global.fetch = (async () => {
      return {
        ok: true,
        json: async () => mockModels,
      } as Response
    }) as any
  })

  afterAll(() => {
    global.fetch = originalFetch
  })

  test("suggests 30B model for 24GB VRAM and 32GB RAM", async () => {
    const profile: HardwareProfile = {
      totalMemGB: 32,
      cpuModel: "Intel Core i9",
      platform: "win32",
      gpuName: "NVIDIA GeForce RTX 4090",
      vramGB: 24,
    }
    const suggestions = await Effect.runPromise(getModelSuggestions(profile))
    expect(suggestions.length).toBeGreaterThan(0)
    // 30B fits under 40B local params limit
    expect(suggestions[0]!.modelID).toBe("Qwen/Qwen3-Coder-30B-A3B-Instruct")
  })

  test("suggests 30B model for 32GB VRAM Apple Silicon", async () => {
    const profile: HardwareProfile = {
      totalMemGB: 32,
      cpuModel: "Apple M3 Max",
      platform: "darwin",
      gpuName: "Apple M3 Max",
      vramGB: 32,
    }
    const suggestions = await Effect.runPromise(getModelSuggestions(profile))
    expect(suggestions.length).toBeGreaterThan(0)
    expect(suggestions[0]!.modelID).toBe("Qwen/Qwen3-Coder-30B-A3B-Instruct")
  })

  test("suggests 14B model for 12GB VRAM RTX 3060", async () => {
    const profile: HardwareProfile = {
      totalMemGB: 16,
      cpuModel: "AMD Ryzen 5",
      platform: "win32",
      gpuName: "NVIDIA GeForce RTX 3060",
      vramGB: 12, // Max local params = 17.5B, so 30B doesn't fit but 14B does!
    }
    const suggestions = await Effect.runPromise(getModelSuggestions(profile))
    expect(suggestions.length).toBeGreaterThan(0)
    expect(suggestions[0]!.modelID).toBe("Qwen/Qwen2.5-Coder-14B-Instruct")
  })

  test("suggests 14B model for 16GB RAM CPU and 4GB VRAM", async () => {
    const profile: HardwareProfile = {
      totalMemGB: 16,
      cpuModel: "AMD Ryzen 5",
      platform: "win32",
      gpuName: "NVIDIA GeForce RTX 3050",
      vramGB: 4, // Max local params = 17.1B, so 14B fits!
    }
    const suggestions = await Effect.runPromise(getModelSuggestions(profile, "cpu"))
    expect(suggestions.length).toBeGreaterThan(0)
    expect(suggestions[0]!.modelID).toBe("Qwen/Qwen2.5-Coder-14B-Instruct")
  })

  test("suggests 1.5B model for 8GB RAM CPU only spec", async () => {
    const profile: HardwareProfile = {
      totalMemGB: 8,
      cpuModel: "Intel Core i3",
      platform: "win32",
      gpuName: "Intel UHD Graphics",
      vramGB: 0, // Max local params = 5.7B, so 7B/14B/30B don't fit but 1.5B does!
    }
    const suggestions = await Effect.runPromise(getModelSuggestions(profile, "cpu"))
    expect(suggestions.length).toBeGreaterThan(0)
    expect(suggestions[0]!.modelID).toBe("Qwen/Qwen2.5-Coder-1.5B-Instruct")
  })
})
