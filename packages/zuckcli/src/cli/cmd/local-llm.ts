import type { Argv } from "yargs"
import * as prompts from "@clack/prompts"
import { modify, applyEdits } from "jsonc-parser"
import path from "path"
import { Effect, Option } from "effect"
import { cmd } from "./cmd"
import { effectCmd } from "../effect-cmd"
import { UI } from "../ui"
import { Filesystem } from "@/util/filesystem"
import { Auth } from "../../auth"
import { scanHardware, getModelSuggestions, fetchModelLimits, fetchOllamaModels, findMatchingOllamaModel } from "../../util/hardware"
import { LocalLlmManager } from "@/session/local-llm-manager"

function inferStartCommand(url: string, modelID: string): string[] {
  const lower = url.toLowerCase()
  if (lower.includes("11434") || lower.includes("ollama")) return ["ollama", "run", modelID]
  if (lower.includes("8080")) return ["llama-cli", "--model", modelID]
  if (lower.includes("1234") || lower.includes("lmstudio")) return []
  return []
}

const promptValue = <Value>(value: Option.Option<Value>) => {
  if (Option.isNone(value)) return Effect.die(new UI.CancelledError())
  return Effect.succeed(value.value)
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

export const LocalLlmListCommand = effectCmd({
  command: ["list", "ls"],
  describe: "list managed local LLMs and their status",
  handler: Effect.fn("Cli.local-llm.list")(function* () {
    const manager = yield* LocalLlmManager.Service
    const entries = yield* manager.list
    if (entries.length === 0) {
      UI.empty()
      prompts.log.info("No managed local LLMs configured. Run `zuckcli local-llm wizard` to add one.")
      return
    }
    UI.empty()
    prompts.log.info("Managed Local LLMs:")
    for (const e of entries) {
      const status = e.status === "running" ? "🟢 running" : "🔴 stopped"
      const pid = e.pid ? ` (pid ${e.pid})` : ""
      prompts.log.info(`  ${e.key} — ${status}${pid}  [${e.serverType}]`)
    }
  }),
})

export const LocalLlmStartCommand = effectCmd({
  command: "start",
  describe: "start a managed local LLM",
  handler: Effect.fn("Cli.local-llm.start")(function* () {
    const manager = yield* LocalLlmManager.Service
    const entries = yield* manager.list
    const stopped = entries.filter((e) => e.status !== "running")
    if (stopped.length === 0) {
      prompts.log.info("All managed models are already running.")
      return
    }
    const options = stopped.map((e) => ({ value: e.key, label: e.key }))
    const choiceValue = yield* Effect.promise(() =>
      prompts.select({
        message: "Select a model to start:",
        options,
      }),
    ).pipe(Effect.map((res) => (prompts.isCancel(res) ? undefined : (res as string))))
    if (!choiceValue) return
    const s = prompts.spinner()
    s.start(`Starting ${choiceValue}...`)
    yield* manager.start(choiceValue)
    s.stop(`Started ${choiceValue}`)
  }),
})

export const LocalLlmStopCommand = effectCmd({
  command: "stop",
  describe: "stop a running managed local LLM",
  handler: Effect.fn("Cli.local-llm.stop")(function* () {
    const manager = yield* LocalLlmManager.Service
    const entries = yield* manager.list
    const running = entries.filter((e) => e.status === "running")
    if (running.length === 0) {
      prompts.log.info("No running managed models to stop.")
      return
    }
    const options = running.map((e) => ({ value: e.key, label: e.key }))
    const choiceValue = yield* Effect.promise(() =>
      prompts.select({
        message: "Select a model to stop:",
        options,
      }),
    ).pipe(Effect.map((res) => (prompts.isCancel(res) ? undefined : (res as string))))
    if (!choiceValue) return
    const s = prompts.spinner()
    s.start(`Stopping ${choiceValue}...`)
    yield* manager.stop(choiceValue)
    s.stop(`Stopped ${choiceValue}`)
  }),
})

export const LocalLlmStartAllCommand = effectCmd({
  command: "start-all",
  describe: "start all stopped managed local LLMs",
  handler: Effect.fn("Cli.local-llm.start-all")(function* () {
    const manager = yield* LocalLlmManager.Service
    const entries = yield* manager.list
    const stopped = entries.filter((e) => e.status !== "running")
    if (stopped.length === 0) {
      prompts.log.info("All managed models are already running.")
      return
    }
    for (const entry of stopped) {
      const s = prompts.spinner()
      s.start(`Starting ${entry.key}...`)
      yield* manager.start(entry.key)
      s.stop(`Started ${entry.key}`)
    }
  }),
})

export const LocalLlmCleanupCommand = effectCmd({
  command: "cleanup",
  describe: "stop all running managed local LLMs and clean up state",
  handler: Effect.fn("Cli.local-llm.cleanup")(function* () {
    const s = prompts.spinner()
    s.start("Cleaning up managed local LLMs...")
    const manager = yield* LocalLlmManager.Service
    yield* manager.cleanup
    s.stop("All managed local LLMs stopped.")
  }),
})

export const LocalLlmCommand = cmd({
  command: "local-llm",
  describe: "configure and manage local LLM providers",
  builder: (yargs: Argv) =>
    yargs
      .command(LocalLlmWizardCommand)
      .command(LocalLlmListCommand)
      .command(LocalLlmStartCommand)
      .command(LocalLlmStopCommand)
      .command(LocalLlmStartAllCommand)
      .command(LocalLlmCleanupCommand)
      .demandCommand(),
  async handler() {},
})

export const LocalLlmWizardCommand = effectCmd({
  command: ["wizard", "$0"],
  describe: "configure local LLM provider (Ollama, HuggingFace, etc.)",
  // No instance required to boot simple wizard
  instance: false,
  handler: Effect.fn("Cli.local-llm.wizard")(function* () {
    const authSvc = yield* Auth.Service

    UI.empty()
    prompts.intro("Configure Local / Custom LLM")

    // 1. Connection Type
    const typeValue = yield* Effect.promise(() =>
      prompts.select({
        message: "How would you like to run/connect your local LLM?",
        options: [
          {
            value: "huggingface",
            label: "Hugging Face (Serverless Inference API or download & run)",
            hint: "Access thousands of open weights models",
          },
          {
            value: "custom",
            label: "Custom Local Endpoint (Ollama, llama.cpp, LM Studio, etc.)",
            hint: "Connect to a running local server",
          },
        ],
      }),
    ).pipe(Effect.map((res) => (prompts.isCancel(res) ? Option.none<string>() : Option.some(res as string))))
    const type = yield* promptValue(typeValue)

    let providerName = ""
    let modelName = ""
    let providerConfig: any = null

    if (type === "custom") {
      // 2. Custom Endpoint Configuration
      const urlValue = yield* Effect.promise(() =>
        prompts.text({
          message: "Enter the base URL of your local LLM server:",
          placeholder: "http://localhost:11434/v1",
          defaultValue: "http://localhost:11434/v1",
          validate: (v) => (v ? undefined : "Required"),
        }),
      ).pipe(Effect.map((res) => (prompts.isCancel(res) ? Option.none<string>() : Option.some(res as string))))
      const baseUrl = yield* promptValue(urlValue)

      // Scan local models from Ollama
      const s = prompts.spinner()
      s.start("Scanning local server for installed models...")
      const localModels = yield* fetchOllamaModels(baseUrl)
      s.stop(localModels.length > 0 ? `Detected ${localModels.length} local models!` : "No local models detected.")

      let modelId = ""
      if (localModels.length > 0) {
        const modelSelectValue = yield* Effect.promise(() =>
          prompts.select({
            message: "Select one of the detected local models or choose custom:",
            options: [
              ...localModels.map((m) => ({ value: m.name, label: m.name, hint: "Installed locally" })),
              { value: "custom_model", label: "Choose a custom model name", hint: "Type your own model ID" },
            ],
          }),
        ).pipe(Effect.map((res) => (prompts.isCancel(res) ? Option.none<string>() : Option.some(res as string))))
        modelId = yield* promptValue(modelSelectValue)

        if (modelId === "custom_model") {
          const customModelValue = yield* Effect.promise(() =>
            prompts.text({
              message: "Enter custom Model ID:",
              placeholder: "e.g. qwen3-coder:latest",
              validate: (v) => (v ? undefined : "Required"),
            }),
          ).pipe(Effect.map((res) => (prompts.isCancel(res) ? Option.none<string>() : Option.some(res as string))))
          modelId = yield* promptValue(customModelValue)
        }
      } else {
        const modelIdValue = yield* Effect.promise(() =>
          prompts.text({
            message: "Enter the Model ID:",
            placeholder: "e.g. qwen3-coder:latest",
            validate: (v) => (v ? undefined : "Required"),
          }),
        ).pipe(Effect.map((res) => (prompts.isCancel(res) ? Option.none<string>() : Option.some(res as string))))
        modelId = yield* promptValue(modelIdValue)
      }

      providerName = "local-llm"
      modelName = modelId

      const limits = yield* fetchModelLimits(modelId, baseUrl)
      const matchedModel = localModels.find((m) => m.name === modelId)
      const supportsTools = matchedModel ? matchedModel.capabilities.includes("tools") : false

      providerConfig = {
        name: "Local LLM",
        npm: "@ai-sdk/openai-compatible",
        api: baseUrl,
        models: {
          [modelId]: {
            name: modelId,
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
          },
        },
      }
    } else {
      // Hugging Face Connection Flow
      const hfKeyValue = yield* Effect.promise(() =>
        prompts.password({
          message: "Enter your Hugging Face API key (optional, press Enter to skip):",
        }),
      ).pipe(Effect.map((res) => (prompts.isCancel(res) ? Option.none<string>() : Option.some(res as string))))
      const hfKey = yield* promptValue(hfKeyValue)

      if (hfKey) {
        yield* Effect.orDie(authSvc.set("huggingface", { type: "api", key: hfKey }))
        prompts.log.success("Hugging Face API key saved successfully!")
      }

      // Scanning hardware
      const s = prompts.spinner()
      s.start("Scanning your hardware (CPU, RAM, GPU) for recommendations...")
      const profile = yield* scanHardware()
      s.stop(`Hardware scan complete! Detected: ${profile.cpuModel} | ${profile.totalMemGB}GB RAM | ${profile.gpuName} (${profile.vramGB}GB VRAM)`)

      const suggestions = yield* getModelSuggestions(profile)
      let chosenModel = ""

      if (suggestions.length > 0) {
        const options = [
          ...suggestions.map((s) => ({
            value: s.modelID,
            label: s.label,
            hint: s.description,
          })),
          {
            value: "custom_hf",
            label: "Choose a custom Hugging Face model",
            hint: "Type any other model ID from the Hugging Face Hub",
          },
        ]

        const modelSelectValue = yield* Effect.promise(() =>
          prompts.select({
            message: "Select a coding model tailored to your hardware:",
            options,
          }),
        ).pipe(Effect.map((res) => (prompts.isCancel(res) ? Option.none<string>() : Option.some(res as string))))
        chosenModel = yield* promptValue(modelSelectValue)
      } else {
        chosenModel = "custom_hf"
      }

      if (chosenModel === "custom_hf") {
        const customModelValue = yield* Effect.promise(() =>
          prompts.text({
            message: "Enter Hugging Face Model ID (e.g. Qwen/Qwen3-Coder-30B-A3B-Instruct):",
            validate: (v) => (v ? undefined : "Required"),
          }),
        ).pipe(Effect.map((res) => (prompts.isCancel(res) ? Option.none<string>() : Option.some(res as string))))
        chosenModel = yield* promptValue(customModelValue)
      }

      // Cloud vs Local runner for HuggingFace
      const runLocationValue = yield* Effect.promise(() =>
        prompts.select({
          message: `How would you like to execute ${chosenModel}?`,
          options: [
            {
              value: "cloud",
              label: "Hugging Face Serverless (Cloud)",
              hint: "Runs on Hugging Face remote servers using your API key",
            },
            {
              value: "local",
              label: "Run locally via Ollama / llama.cpp",
              hint: "We will configure ZuckCLI to connect to a local port",
            },
          ],
        }),
      ).pipe(Effect.map((res) => (prompts.isCancel(res) ? Option.none<string>() : Option.some(res as string))))
      const runLocation = yield* promptValue(runLocationValue)

      const limits = yield* fetchModelLimits(chosenModel)

      if (runLocation === "cloud") {
        providerName = "huggingface"
        modelName = chosenModel
        providerConfig = {
          name: "Hugging Face",
          npm: "@ai-sdk/openai-compatible",
          api: "https://router.huggingface.co/v1",
          models: {
            [chosenModel]: {
              name: chosenModel.split("/").pop() || chosenModel,
              limit: {
                context: limits.context,
                output: limits.output,
              },
            },
          },
        }
      } else {
        // Local execution
        providerName = "local-llm"
        modelName = chosenModel

        const localUrl = "http://localhost:11434/v1"
        const installedOllamaModels = yield* fetchOllamaModels(localUrl)
        
        let ollamaModelID = chosenModel.toLowerCase().split("/").pop() || chosenModel.toLowerCase()
        const matched = findMatchingOllamaModel(installedOllamaModels.map((m) => m.name), chosenModel)
        
        if (matched) {
          ollamaModelID = matched
        } else if (installedOllamaModels.length > 0) {
          const options = [
            ...installedOllamaModels.map((m) => ({ value: m.name, label: m.name })),
            { value: "custom", label: "Use custom/different model name", hint: "Type any other Ollama model name" },
          ]
          const mappedValue = yield* Effect.promise(() =>
            prompts.select({
              message: `Which local Ollama model corresponds to ${chosenModel}?`,
              options,
            }),
          ).pipe(Effect.map((res) => (prompts.isCancel(res) ? Option.none<string>() : Option.some(res as string))))
          const selected = yield* promptValue(mappedValue)
          if (selected === "custom") {
            const customMappedValue = yield* Effect.promise(() =>
              prompts.text({
                message: "Enter the local Ollama model name (e.g. smollm2:135m):",
                validate: (v) => (v ? undefined : "Required"),
              }),
            ).pipe(Effect.map((res) => (prompts.isCancel(res) ? Option.none<string>() : Option.some(res as string))))
            ollamaModelID = yield* promptValue(customMappedValue)
          } else {
            ollamaModelID = selected
          }
        }

        prompts.log.info("To run Hugging Face models locally, make sure Ollama is installed and running:")
        prompts.log.info(`  ollama run ${ollamaModelID}`)

        const localLimits = yield* fetchModelLimits(ollamaModelID, localUrl)
        const selectedModelInfo = installedOllamaModels.find((m) => m.name === ollamaModelID)
        const supportsTools = selectedModelInfo ? selectedModelInfo.capabilities.includes("tools") : false

        providerConfig = {
          name: "Local LLM",
          npm: "@ai-sdk/openai-compatible",
          api: localUrl,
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
            },
          },
        }
      }
    }

    // Write to zuckcli.json
    const configPath = yield* Effect.promise(() => resolveConfigPath(process.cwd(), false))
    let text = "{}"
    if (yield* Effect.promise(() => Filesystem.exists(configPath))) {
      text = yield* Effect.promise(() => Filesystem.readText(configPath))
    }

    let providerKey = "provider"
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === "object" && "providers" in parsed) {
        providerKey = "providers"
      }
      const existingModels = parsed[providerKey]?.[providerName]?.models
      if (existingModels && typeof existingModels === "object") {
        providerConfig.models = {
          ...existingModels,
          ...providerConfig.models,
        }
      }
    } catch {}

    const formattingOptions = { tabSize: 2, insertSpaces: true }
    let edits = modify(text, [providerKey, providerName], providerConfig, { formattingOptions })
    text = applyEdits(text, edits)

    edits = modify(text, ["model"], `${providerName}/${modelName}`, { formattingOptions })
    text = applyEdits(text, edits)

    yield* Effect.promise(() => Filesystem.write(configPath, text))
    prompts.log.success(`Configuration saved successfully to ${configPath}!`)
    prompts.log.success(`Default model set to: ${providerName}/${modelName}`)

    prompts.outro("Wizard complete! Start ZuckCLI to chat with your local model.")
  }),
})
