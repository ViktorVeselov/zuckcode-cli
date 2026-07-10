import { Effect, Option } from "effect"
import { modify, applyEdits } from "jsonc-parser"
import path from "path"
import fs from "fs/promises"
import { SessionID, MessageID } from "./schema"
import { Question } from "@/question"
import { Auth } from "@/auth"
import { Session } from "./session"
import { LocalLlmManager } from "@/session/local-llm-manager"
import { scanHardware, getModelSuggestions, fetchModelLimits, fetchOllamaModels, findMatchingOllamaModel } from "../util/hardware"
import { Filesystem } from "@/util/filesystem"

function inferStartCommand(url: string, modelID: string): string[] {
  const lower = url.toLowerCase()
  if (lower.includes("11434") || lower.includes("ollama")) return ["ollama", "run", modelID]
  if (lower.includes("8080")) return ["llama-cli", "--model", modelID]
  if (lower.includes("1234") || lower.includes("lmstudio")) return []
  return []
}

async function resolveConfigPath(baseDir: string, global = false) {
  const candidates = [path.join(baseDir, "zuckcli.json"), path.join(baseDir, "zuckcli.jsonc")]
  if (!global) {
    candidates.push(path.join(baseDir, ".zuckcli", "zuckcli.json"), path.join(baseDir, ".zuckcli", "zuckcli.jsonc"))
  }
  for (const candidate of candidates) {
    if (await Filesystem.exists(candidate)) {
      return candidate
    }
  }
  return candidates[0]
}

export const runLocalLlmWizard = Effect.fn("SessionPrompt.runLocalLlmWizard")(function* (sessionID: SessionID) {
  const question = yield* Question.Service
  const authSvc = yield* Auth.Service
  const sessions = yield* Session.Service

  const session = yield* sessions.get(sessionID).pipe(Effect.orDie)
  const hardware = yield* scanHardware()

  // 1. Connection Type
  const connAnswers = yield* question.ask({
    sessionID,
    questions: [
      {
        question: "How would you like to run/connect your local LLM?",
        header: "LLM Connection Type",
        options: [
          {
            label: "huggingface",
            description: "Hugging Face (Serverless Inference API or download & run)",
          },
          {
            label: "custom",
            description: "Custom Local Endpoint (Ollama, llama.cpp, LM Studio, etc.)",
          },
        ],
        custom: false,
      },
    ],
  })

  const type = connAnswers[0]?.[0] || "custom"

  let providerName = ""
  let modelName = ""
  let providerConfig: any = null

  if (type === "custom") {
    // 2. Custom Endpoint Configuration
    const urlAnswers = yield* question.ask({
      sessionID,
      questions: [
        {
          question: "Enter the base URL of your local LLM server:",
          header: "Server Base URL",
          options: [
            {
              label: "http://localhost:11434/v1",
              description: "Default Ollama Endpoint",
            },
            {
              label: "http://localhost:8080/v1",
              description: "Default llama.cpp Endpoint",
            },
            {
              label: "http://localhost:1234/v1",
              description: "Default LM Studio Endpoint",
            },
          ],
          custom: true,
        },
      ],
    })

    const baseUrl = urlAnswers[0]?.[0] || "http://localhost:11434/v1"

    // Scan for local models via the Ollama tags endpoint
    const localModels = yield* fetchOllamaModels(baseUrl)
    let modelId = ""

    if (localModels.length > 0) {
      const modelAnswers = yield* question.ask({
        sessionID,
        questions: [
          {
            question: "Select one of the detected local models or choose custom to type your own:",
            header: "Detected Models",
            options: [
              ...localModels.map((m) => ({ label: m.name, description: `Installed locally` })),
              { label: "custom_model", description: "Type a custom model ID" },
            ],
            custom: false,
          },
        ],
      })
      modelId = modelAnswers[0]?.[0] || localModels[0]?.name
      if (modelId === "custom_model") {
        const customModelAnswers = yield* question.ask({
          sessionID,
          questions: [
            {
              question: "Enter the Model ID (e.g. qwen3-coder:latest):",
              header: "Model ID",
              options: [],
              custom: true,
            },
          ],
        })
        modelId = customModelAnswers[0]?.[0] || "qwen3-coder:latest"
      }
    } else {
      const modelAnswers = yield* question.ask({
        sessionID,
        questions: [
          {
            question: "Enter the Model ID (e.g. qwen3-coder:latest):",
            header: "Model ID",
            options: [],
            custom: true,
          },
        ],
      })
      modelId = modelAnswers[0]?.[0] || "qwen3-coder:latest"
    }

    providerName = "local-llm"
    modelName = modelId

    const limits = yield* fetchModelLimits(modelId, baseUrl)

    // Generation params
    const genAnswers = yield* question.ask({
      sessionID,
      questions: [
        {
          question: "Set temperature (0.0 - 2.0, default 0.001 for deterministic output):",
          header: "Temperature",
          options: [],
          custom: true,
        },
        {
          question: "Set topP (0.0 - 1.0, default 1.0 to disable):",
          header: "Top P",
          options: [],
          custom: true,
        },
        {
          question: "Set topK (default 40):",
          header: "Top K",
          options: [],
          custom: true,
        },
      ],
    })

    const temperature = parseFloat(genAnswers[0]?.[0]) || 0.001
    const topP = parseFloat(genAnswers[1]?.[0]) || 1.0
    const topK = parseInt(genAnswers[2]?.[0]) || 40

    const matchedModel = localModels.find((m) => m.name === modelId)
    const supportsTools = matchedModel ? matchedModel.capabilities.includes("tools") : false

    providerConfig = {
      name: "Local LLM",
      api: {
        type: "aisdk",
        package: "@ai-sdk/openai-compatible",
        url: baseUrl,
      },
      models: {
        [modelId]: {
          name: modelId,
          id: modelId,
          managed: true,
          startCommand: inferStartCommand(baseUrl, modelId),
          capabilities: {
            tools: supportsTools,
            input: ["text"],
            output: ["text"],
            reasoning: modelId.toLowerCase().includes("r1") || modelId.toLowerCase().includes("qwq") || modelId.toLowerCase().includes("reasoning") || modelId.toLowerCase().includes("thinking"),
            weak: limits.weak,
          },
          limit: {
            context: limits.context,
            output: limits.output,
          },
          options: {
            temperature,
            topP,
            topK,
          },
        },
      },
    }
  } else {
    // Hugging Face Connection Flow
    const apiKeyAnswers = yield* question.ask({
      sessionID,
      questions: [
        {
          question: "Enter your Hugging Face API key (optional, leave blank to skip):",
          header: "Hugging Face Key",
          options: [],
          custom: true,
        },
      ],
    })

    const hfKey = apiKeyAnswers[0]?.[0]
    if (hfKey) {
      yield* Effect.orDie(authSvc.set("huggingface", { type: "api", key: hfKey }))
    }

    let target: "gpu" | "cpu" = "cpu"
    if (hardware.vramGB > 0) {
      const targetAnswers = yield* question.ask({
        sessionID,
        questions: [
          {
            question: "Which hardware would you prefer to use for running the model?",
            header: "Hardware Target",
            options: [
              {
                label: "gpu",
                description: `GPU (${hardware.gpuName} [${hardware.vramGB}GB VRAM]) - Runs fast`,
              },
              {
                label: "cpu",
                description: `CPU (${hardware.totalMemGB}GB System RAM) - Slower, but supports larger models`,
              },
            ],
            custom: false,
          },
        ],
      })
      target = (targetAnswers[0]?.[0] as "gpu" | "cpu") || "gpu"
    }

    const suggestions = yield* getModelSuggestions(hardware, target)

    let chosenModel = ""
    if (suggestions.length > 0) {
      const modelSelectAnswers = yield* question.ask({
        sessionID,
        questions: [
          {
            question: `Select a coding model tailored to your hardware (Target: ${target.toUpperCase()} | Detected: ${hardware.cpuModel} | ${hardware.totalMemGB}GB RAM | ${hardware.gpuName} [${hardware.vramGB}GB VRAM]):`,
            header: "Select Model",
            options: suggestions.map((s) => ({
              label: s.modelID,
              description: s.description,
            })),
            custom: true,
          },
        ],
      })
      chosenModel = modelSelectAnswers[0]?.[0] || suggestions[0]?.modelID || "Qwen/Qwen3-Coder-30B-A3B-Instruct"
    } else {
      const customModelAnswers = yield* question.ask({
        sessionID,
        questions: [
          {
            question: "Could not fetch recommendations (offline). Please type a Hug Face Model ID (e.g. Qwen/Qwen3-Coder-30B-A3B-Instruct):",
            header: "Enter Model ID",
            options: [],
            custom: true,
          },
        ],
      })
      chosenModel = customModelAnswers[0]?.[0] || "Qwen/Qwen3-Coder-30B-A3B-Instruct"
    }

    // Cloud vs Local execution
    const runLocationAnswers = yield* question.ask({
      sessionID,
      questions: [
        {
          question: `How would you like to execute ${chosenModel}?`,
          header: "Execution Location",
          options: [
            {
              label: "local",
              description: "Run locally via Ollama / llama.cpp - runs on your PC",
            },
            {
              label: "cloud",
              description: "Hugging Face Serverless (Cloud) - runs on remote GPUs",
            },
          ],
          custom: false,
        },
      ],
    })

    const runLocation = runLocationAnswers[0]?.[0] || "local"
    const limits = yield* fetchModelLimits(
      chosenModel,
      runLocation === "local" ? "http://localhost:11434/v1" : undefined,
    )

    // Generation params
    const genAnswers = yield* question.ask({
      sessionID,
      questions: [
        {
          question: "Set temperature (0.0 - 2.0, default 0.001 for deterministic output):",
          header: "Temperature",
          options: [],
          custom: true,
        },
        {
          question: "Set topP (0.0 - 1.0, default 1.0 to disable):",
          header: "Top P",
          options: [],
          custom: true,
        },
        {
          question: "Set topK (default 40):",
          header: "Top K",
          options: [],
          custom: true,
        },
      ],
    })

    const temperature = parseFloat(genAnswers[0]?.[0]) || 0.001
    const topP = parseFloat(genAnswers[1]?.[0]) || 1.0
    const topK = parseInt(genAnswers[2]?.[0]) || 40

    if (runLocation === "cloud") {
      providerName = "huggingface"
      modelName = chosenModel
      providerConfig = {
        name: "Hugging Face",
        api: {
          type: "aisdk",
          package: "@ai-sdk/openai-compatible",
          url: "https://router.huggingface.co/v1",
        },
        models: {
          [chosenModel]: {
            name: chosenModel.split("/").pop() || chosenModel,
            limit: {
              context: limits.context,
              output: limits.output,
            },
            options: {
              temperature,
              topP,
              topK,
            },
          },
        },
      }
    } else {
      providerName = "local-llm"
      modelName = chosenModel
      const localUrl = "http://localhost:11434/v1"
      
      const installedOllamaModels = yield* fetchOllamaModels(localUrl)
      let ollamaModelID = chosenModel.toLowerCase().split("/").pop() || chosenModel.toLowerCase()
      const matched = findMatchingOllamaModel(installedOllamaModels.map((m) => m.name), chosenModel)
      
      if (matched) {
        ollamaModelID = matched
      } else if (installedOllamaModels.length > 0) {
        const modelAnswers = yield* question.ask({
          sessionID,
          questions: [
            {
              question: `Which local Ollama model corresponds to ${chosenModel}?`,
              header: "Map Local Model",
              options: [
                ...installedOllamaModels.map((m) => ({ label: m.name, description: `Installed locally` })),
                { label: "custom_model", description: "Type a custom model ID" },
              ],
              custom: false,
            },
          ],
        })
        const selected = modelAnswers[0]?.[0] || installedOllamaModels[0]?.name
        if (selected === "custom_model") {
          const customModelAnswers = yield* question.ask({
            sessionID,
            questions: [
              {
                question: "Enter the local Ollama model name (e.g. smollm2:135m):",
                header: "Model Name",
                options: [],
                custom: true,
              },
            ],
          })
          ollamaModelID = customModelAnswers[0]?.[0] || "smollm2:135m"
        } else {
          ollamaModelID = selected
        }
      }

      const localLimits = yield* fetchModelLimits(ollamaModelID, localUrl)

      const selectedModelInfo = installedOllamaModels.find((m) => m.name === ollamaModelID)
      const supportsTools = selectedModelInfo ? selectedModelInfo.capabilities.includes("tools") : false

      providerConfig = {
        name: "Local LLM",
        api: {
          type: "aisdk",
          package: "@ai-sdk/openai-compatible",
          url: localUrl,
        },
        models: {
          [chosenModel]: {
            id: ollamaModelID,
            name: chosenModel.split("/").pop() || chosenModel,
            managed: true,
            api: {
              id: ollamaModelID,
            },
            startCommand: inferStartCommand(localUrl, ollamaModelID),
            capabilities: {
              tools: supportsTools,
              input: ["text"],
              output: ["text"],
              reasoning: ollamaModelID.toLowerCase().includes("r1") || ollamaModelID.toLowerCase().includes("qwq") || ollamaModelID.toLowerCase().includes("reasoning") || ollamaModelID.toLowerCase().includes("thinking"),
              weak: localLimits.weak ?? limits.weak,
            },
            limit: {
              context: localLimits.context || limits.context,
              output: localLimits.output || limits.output,
            },
            options: {
              temperature,
              topP,
              topK,
            },
          },
        },
      }
    }
  }

  // Write config
  const configPath = yield* Effect.promise(() => resolveConfigPath(session.directory, false))
  let text = "{}"
  if (yield* Effect.promise(() => Filesystem.exists(configPath))) {
    text = yield* Effect.promise(() => fs.readFile(configPath, "utf-8"))
  }

  // Merge with existing models to prevent overwriting other models
  try {
    const parsed = JSON.parse(text)
    const existingModels = parsed.providers?.[providerName]?.models
    if (existingModels && typeof existingModels === "object") {
      providerConfig.models = {
        ...existingModels,
        ...providerConfig.models,
      }
    }
  } catch {}

  const formattingOptions = { tabSize: 2, insertSpaces: true }
  let edits = modify(text, ["providers", providerName], providerConfig, { formattingOptions })
  text = applyEdits(text, edits)

  edits = modify(text, ["model"], `${providerName}/${modelName}`, { formattingOptions })
  text = applyEdits(text, edits)

  yield* Effect.promise(() => fs.writeFile(configPath, text))

  yield* question.ask({
    sessionID,
    questions: [
      {
        question: `Setup Complete - Default model set to: ${providerName}/${modelName}

Detected Hardware Specs:
- CPU: ${hardware.cpuModel}
- RAM: ${hardware.totalMemGB} GB
- GPU: ${hardware.gpuName} (${hardware.vramGB} GB VRAM)

${providerName === "local-llm" ? "Model weights will be downloaded automatically on first start via Ollama.\nMake sure Ollama is installed (https://ollama.ai).\n" : ""}Execution Advice:
Ollama / local runners automatically offload model layers to your GPU by default. If you ever need to force CPU execution, start your local server (e.g. Ollama) with the environment variable: OLLAMA_CUDA_VISIBLE_DEVICES=""`,
        header: "Setup Complete",
        options: [
          {
            label: "Finish",
            description: "Save configuration and return to chat",
          },
        ],
        custom: false,
      },
    ],
  })
})

export const runLocalLlmManager = Effect.fn("SessionPrompt.runLocalLlmManager")(function* (sessionID: SessionID) {
  yield* Effect.logInfo("runLocalLlmManager entered", { sessionID })
  const question = yield* Question.Service

  const run = Effect.gen(function* () {
    const managerOpt = yield* Effect.serviceOption(LocalLlmManager.Service)
    const manager = Option.getOrNull(managerOpt)
    
    if (manager) {
      yield* Effect.logInfo("LocalLlmManager.Service resolved")
    } else {
      yield* Effect.logWarning("LocalLlmManager.Service not available")
    }

    const entries = yield* (manager
      ? manager.list.pipe(Effect.catchCause(() => Effect.succeed([] as LocalLlmManager.ManagedModelInfo[])))
      : Effect.succeed([] as LocalLlmManager.ManagedModelInfo[]))
    yield* Effect.logInfo("manager.list completed", { count: entries.length })

    if (entries.length === 0) {
      const msg = "No managed local LLMs configured. Run `/local-llm` to set one up."
      yield* question.ask({
        sessionID,
        questions: [{
          question: msg,
          header: "Local LLM Manager",
          options: [{ label: "OK", description: "Return to chat" }],
          custom: false,
        }],
      })
      return {
        info: { id: MessageID.make("msg_dummy"), sessionID, role: "assistant", createdAt: Date.now() },
        parts: [{ type: "text" as const, text: msg }],
      } as any
    }

    const options: import("@/question").Question.Option[] = []
    for (const entry of entries) {
      if (entry.status === "stopped") {
        options.push({ label: `start:${entry.key}`, description: `Start ${entry.key}` })
      } else {
        const pidInfo = entry.pid ? ` (pid ${entry.pid})` : ""
        options.push({ label: `stop:${entry.key}`, description: `Stop ${entry.key}${pidInfo}` })
      }
    }
    if (entries.some((e) => e.status === "stopped")) {
      options.push({ label: "start-all", description: "Start all stopped models" })
    }
    if (entries.some((e) => e.status === "running")) {
      options.push({ label: "cleanup", description: "Stop all running models" })
    }

    if (!manager) {
      const msg = "Local LLM Manager is not available."
      yield* question.ask({
        sessionID,
        questions: [{
          question: msg,
          header: "Local LLM Manager",
          options: [{ label: "OK", description: "Return to chat" }],
          custom: false,
        }],
      })
      return {
        info: { id: MessageID.make("msg_dummy"), sessionID, role: "assistant", createdAt: Date.now() },
        parts: [{ type: "text" as const, text: msg }],
      } as any
    }

    const answers = yield* question.ask({
      sessionID,
      questions: [
        {
          question: `Select an action for ${entries.length} managed model${entries.length > 1 ? "s" : ""}:`,
          header: "Local LLM Manager",
          options,
          custom: false,
        },
      ],
    })

    const action = answers[0]?.[0]
    let resultText = "No action selected."

    if (action === "start-all") {
      yield* manager.startAll.pipe(Effect.catchCause(() => Effect.void))
      resultText = "Started all stopped managed models."
    } else if (action === "cleanup") {
      yield* manager.cleanup.pipe(Effect.catchCause(() => Effect.void))
      resultText = "Stopped all running managed models."
    } else if (action?.startsWith("start:")) {
      const key = action.slice(6)
      yield* manager.start(key).pipe(Effect.catchCause(() => Effect.void))
      resultText = `Started ${key}.`
    } else if (action?.startsWith("stop:")) {
      const key = action.slice(5)
      yield* manager.stop(key).pipe(Effect.catchCause(() => Effect.void))
      resultText = `Stopped ${key}.`
    }

    yield* question.ask({
      sessionID,
      questions: [{
        question: resultText,
        header: "Local LLM Manager",
        options: [{ label: "OK", description: "Return to chat" }],
        custom: false,
      }],
    })
    return {
      info: { id: MessageID.make("msg_dummy"), sessionID, role: "assistant", createdAt: Date.now() },
      parts: [{ type: "text" as const, text: resultText }],
    } as any
  })

  return yield* run.pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        const errorMsg = `Error in Local LLM Manager: ${cause.toString()}`
        yield* Effect.logError(errorMsg)
        yield* question.ask({
          sessionID,
          questions: [{
            question: errorMsg,
            header: "Local LLM Manager Error",
            options: [{ label: "OK", description: "Return to chat" }],
            custom: false,
          }],
        })
        return {
          info: { id: MessageID.make("msg_dummy"), sessionID, role: "assistant", createdAt: Date.now() },
          parts: [{ type: "text" as const, text: errorMsg }],
        } as any
      })
    )
  )
})
