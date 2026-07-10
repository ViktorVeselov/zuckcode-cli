import os from "os"
import { Effect } from "effect"
import { Process } from "./process"

export interface HardwareProfile {
  totalMemGB: number
  cpuModel: string
  platform: string
  gpuName: string
  vramGB: number
}

export function scanHardware() {
  return Effect.gen(function* () {
    const totalMemBytes = os.totalmem()
    const totalMemGB = Math.round(totalMemBytes / (1024 * 1024 * 1024))
    const cpus = os.cpus()
    const cpuModel = cpus.length > 0 ? cpus[0].model : "Unknown CPU"
    const platform = os.platform() // 'win32', 'darwin', 'linux'

    let gpuName = "Unknown GPU"
    let vramBytes = 0

    if (platform === "win32") {
      // Try querying Registry first to bypass the WMI 32-bit AdapterRAM overflow limitation
      const regResult = yield* Effect.promise(() =>
        Process.run(
          [
            "powershell",
            "-Command",
            `Get-ItemProperty -Path "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\*" -Name "HardwareInformation.qwMemorySize", "DriverDesc" -ErrorAction SilentlyContinue | Select-Object DriverDesc, HardwareInformation.qwMemorySize | ConvertTo-Json`,
          ],
          { nothrow: true },
        ),
      )
      let found = false
      if (regResult.stdout) {
        try {
          const json = JSON.parse(regResult.stdout.toString())
          const controllers = Array.isArray(json) ? json : [json]
          const active = controllers
            .filter((c) => c && c.DriverDesc)
            .sort((a, b) => (b["HardwareInformation.qwMemorySize"] || 0) - (a["HardwareInformation.qwMemorySize"] || 0))
          if (active.length > 0) {
            gpuName = active[0].DriverDesc
            vramBytes = active[0]["HardwareInformation.qwMemorySize"] || 0
            found = true
          }
        } catch (_) {}
      }
      if (!found) {
        // Fallback to WMI / CIM Instance
        const result = yield* Effect.promise(() =>
          Process.run(
            [
              "powershell",
              "-Command",
              "Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM | ConvertTo-Json",
            ],
            { nothrow: true },
          ),
        )
        if (result.code === 0 && result.stdout) {
          try {
            const json = JSON.parse(result.stdout.toString())
            const controllers = Array.isArray(json) ? json : [json]
            if (controllers.length > 0) {
              gpuName = controllers[0].Name || "Unknown GPU"
              vramBytes = controllers[0].AdapterRAM || 0
            }
          } catch (_) {}
        }
      }
    } else if (platform === "darwin") {
      // macOS system_profiler
      const result = yield* Effect.promise(() =>
        Process.run(["system_profiler", "SPDisplaysDataType", "-json"], { nothrow: true }),
      )
      if (result.code === 0 && result.stdout) {
        try {
          const json = JSON.parse(result.stdout.toString())
          const gpus = json.SPDisplaysDataType || []
          if (gpus.length > 0) {
            gpuName = gpus[0].spsets_gpulist?.[0]?.spsets_gpu_name || gpus[0]._name || "Unknown GPU"
            vramBytes = totalMemBytes // Apple Silicon shares memory
          }
        } catch (_) {}
      }
    } else if (platform === "linux") {
      // nvidia-smi
      const result = yield* Effect.promise(() =>
        Process.run(["nvidia-smi", "--query-gpu=gpu_name,memory.total", "--format=csv,noheader,nounits"], {
          nothrow: true,
        }),
      )
      if (result.code === 0 && result.stdout) {
        const parts = result.stdout.toString().split(",")
        if (parts.length >= 2) {
          gpuName = parts[0].trim()
          vramBytes = parseInt(parts[1].trim(), 10) * 1024 * 1024
        }
      }
    }

    return {
      totalMemGB,
      cpuModel,
      platform,
      gpuName,
      vramGB: vramBytes ? Math.round(vramBytes / (1024 * 1024 * 1024)) : 0,
    } as HardwareProfile
  })
}

export interface ModelSuggestion {
  label: string
  description: string
  modelID: string
  size: string
}

export function getModelSuggestions(profile: HardwareProfile, target: "gpu" | "cpu" = "gpu") {
  return Effect.gen(function* () {
    const vram = profile.vramGB
    const ram = profile.totalMemGB

    // Determine max parameter size (Billion parameters) that can run locally.
    // 4-bit quant takes ~0.6GB per 1B parameters, plus ~1.5GB overhead.
    const maxGpuParams = vram > 0 ? Math.max(0, (vram - 1.5) / 0.6) : 0
    // CPU takes ~0.7GB per 1B parameters, leaving 4GB for OS.
    const maxCpuParams = Math.max(0, (ram - 4) / 0.7)
    const maxLocalParamsB = target === "gpu" && vram > 0 ? maxGpuParams : maxCpuParams

    try {
      const response = yield* Effect.promise(() =>
        fetch("https://huggingface.co/api/models?search=coder&pipeline_tag=text-generation&sort=downloads&direction=-1&limit=40"),
      )
      if (response.ok) {
        const models = (yield* Effect.promise(() => response.json())) as Array<{ id: string }>
        const filtered = models.filter((m) => {
          const id = m.id.toLowerCase()
          if (id.includes("mlx") && profile.platform !== "darwin") {
            return false
          }
          // Must not be a quantized variant/file type
          if (
            id.includes("awq") ||
            id.includes("gptq") ||
            id.includes("gguf") ||
            id.includes("fp8") ||
            id.includes("quantized")
          ) {
            return false
          }
          // Must look like an instruct/chat/next variant rather than base/pre-trained
          const isInstruct =
            id.includes("instruct") ||
            id.includes("chat") ||
            id.includes("next") ||
            id.includes("-it")
          return isInstruct
        })

        const matched: ModelSuggestion[] = []

        for (const m of filtered) {
          const sizeMatch = m.id.match(/(\d+(?:\.\d+)?)[bB]/)
          if (!sizeMatch) continue

          const size = parseFloat(sizeMatch[1])
          
          // Suggest models that fit into calculated local capabilities
          if (size <= maxLocalParamsB) {
            const shortName = m.id.split("/").pop() || m.id
            matched.push({
              label: shortName,
              description: `Hugging Face model ID: ${m.id} | Size: ${sizeMatch[0].toUpperCase()}`,
              modelID: m.id,
              size: sizeMatch[0].toUpperCase(),
            })
          }
        }

        // Sort matched suggestions by size descending to put the most capable model first
        matched.sort((a, b) => {
          const aSize = parseFloat(a.size) || 0
          const bSize = parseFloat(b.size) || 0
          return bSize - aSize
        })

        if (matched.length > 0) {
          matched[0].label = `(Recommended) ${matched[0].label}`
        }

        // Always suggest Hugging Face cloud serverless as a free alternative if local limit is < 30B
        if (maxLocalParamsB < 30) {
          const topCloudModel = filtered.find((m) => m.id.includes("32B") || m.id.includes("30B"))?.id
          if (topCloudModel) {
            matched.push({
              label: "Hugging Face Serverless (Cloud)",
              description: `Use Hugging Face free cloud API to run ${topCloudModel} at zero local hardware cost`,
              modelID: topCloudModel,
              size: "Serverless Cloud",
            })
          }
        }

        if (matched.length > 0) {
          return matched.slice(0, 4)
        }
      }
    } catch (_) {
      // Ignore network errors
    }

    return []
  })
}

function estimateParameters(config: any): number {
  const layers = config.num_hidden_layers ?? config.n_layer ?? config.num_layers ?? 0
  const hidden = config.hidden_size ?? config.n_embd ?? config.d_model ?? 0
  const intermediate = config.intermediate_size ?? config.feed_forward_size ?? (hidden * 4)
  const vocab = config.vocab_size ?? 50000

  if (layers > 0 && hidden > 0) {
    const attentionParams = 4 * hidden * hidden
    const mlpParams = 3 * hidden * intermediate
    return layers * (attentionParams + mlpParams) + vocab * hidden
  }
  return 0
}

export function fetchModelLimits(modelID: string, baseUrl?: string) {
  return Effect.gen(function* () {
    let weak = false

    // 1. Try local Ollama /api/show if applicable
    if (baseUrl) {
      try {
        const showUrl = baseUrl.endsWith("/v1")
          ? baseUrl.replace(/\/v1$/, "/api/show")
          : baseUrl.endsWith("/v1/")
            ? baseUrl.replace(/\/v1\/$/, "/api/show")
            : `${baseUrl}/show`
        const response = yield* Effect.promise(() =>
          fetch(showUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ model: modelID }),
          }),
        )
        if (response.ok) {
          const data = (yield* Effect.promise(() => response.json())) as any
          let context = 0
          if (data.model_info) {
            for (const key of Object.keys(data.model_info)) {
              if (key.endsWith(".context_length")) {
                const val = data.model_info[key]
                if (typeof val === "number") {
                  context = val
                  break
                }
              }
            }
          }
          if (data.details?.parameter_size) {
            const sizeStr = data.details.parameter_size.toLowerCase()
            if (sizeStr.endsWith("m")) {
              weak = true
            } else if (sizeStr.endsWith("b")) {
              const val = parseFloat(sizeStr)
              if (!isNaN(val) && val < 1.0) {
                weak = true
              }
            }
          }
          if (context > 0) {
            return {
              context,
              output: context,
              weak,
            }
          }
        }
      } catch (_) {}
    }

    // 2. Try Hugging Face
    try {
      const response = yield* Effect.promise(() =>
        fetch(`https://huggingface.co/${modelID}/raw/main/config.json`),
      )
      if (response.ok) {
        const config = (yield* Effect.promise(() => response.json())) as any
        const context = config.max_position_embeddings || config.sliding_window || 0
        const estimatedParams = estimateParameters(config)
        if (estimatedParams > 0 && estimatedParams < 1_000_000_000) {
          weak = true
        }
        return {
          context: typeof context === "number" ? context : 0,
          output: typeof context === "number" ? context : 0,
          weak,
        }
      }
    } catch (_) {}

    // 3. Fallback defaults
    if (modelID.toLowerCase().includes("smollm2") || modelID.toLowerCase().includes("135m")) {
      return { context: 8192, output: 8192, weak: true }
    }
    return { context: 4096, output: 4096, weak: false }
  })
}

export interface OllamaModelInfo {
  name: string
  capabilities: string[]
}

export function fetchOllamaModels(baseUrl: string): Effect.Effect<OllamaModelInfo[]> {
  return Effect.gen(function* () {
    try {
      const url = baseUrl.endsWith("/v1")
        ? baseUrl.replace(/\/v1$/, "/api/tags")
        : baseUrl.endsWith("/v1/")
          ? baseUrl.replace(/\/v1\/$/, "/api/tags")
          : `${baseUrl}/tags`
      const response = yield* Effect.promise(() => fetch(url))
      if (response.ok) {
        const data = (yield* Effect.promise(() => response.json())) as any
        const list = (data.models || []).map((m: any) => ({
          name: m.name as string,
          capabilities: (m.capabilities || []) as string[],
        })) as OllamaModelInfo[]
        return list
      }
    } catch (_) {}
    return []
  })
}

export function findMatchingOllamaModel(ollamaModels: string[], hfModelID: string): string | undefined {
  const normalizedHf = hfModelID.toLowerCase()
  const hfBase = normalizedHf.split("/").pop() || normalizedHf
  const hfBaseNoHyphens = hfBase.replace(/[-_]/g, "")
  
  for (const model of ollamaModels) {
    const normalizedModel = model.toLowerCase()
    const modelBase = normalizedModel.split(":")[0]
    const modelBaseNoHyphens = modelBase.replace(/[-_]/g, "")
    
    if (normalizedModel === normalizedHf || modelBase === hfBase) {
      return model
    }
    if (normalizedModel.includes(modelBase) && hfBase.includes(modelBase)) {
      return model
    }
    if (hfBaseNoHyphens.includes(modelBaseNoHyphens) || modelBaseNoHyphens.includes(hfBaseNoHyphens)) {
      return model
    }
  }
  return undefined
}
