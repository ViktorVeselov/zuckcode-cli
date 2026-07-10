import { Effect } from "effect"
import os from "os"
import path from "path"
import fs from "fs/promises"
import { Process } from "./process"

export function isOllamaInstalled() {
  return Effect.gen(function* () {
    const checkResult = yield* Effect.promise(() =>
      Process.run(["ollama", "--version"], { nothrow: true }),
    )
    return checkResult.code === 0
  })
}

export function installOllama(onStatus: (header: string, msg: string) => Effect.Effect<void>) {
  return Effect.gen(function* () {
    const platform = process.platform

    if (platform === "win32") {
      yield* onStatus("Downloading...", "Downloading Ollama installer (OllamaSetup.exe)...")

      const tempDir = os.tmpdir()
      const tempFilePath = path.join(tempDir, "OllamaSetup.exe")

      const downloadOk = yield* Effect.promise(async () => {
        try {
          const res = await fetch("https://ollama.com/download/OllamaSetup.exe")
          if (!res.ok) return false
          const arrayBuffer = await res.arrayBuffer()
          await fs.writeFile(tempFilePath, Buffer.from(arrayBuffer))
          return true
        } catch {
          return false
        }
      })

      if (!downloadOk) {
        return yield* Effect.fail(new Error("Failed to download Ollama installer. Please download and install it manually from https://ollama.com."))
      }

      yield* onStatus("Installing...", "Installing Ollama silently... A background installation dialog may briefly appear.")

      const installResult = yield* Effect.promise(() =>
        Process.run([tempFilePath, "/VERYSILENT", "/NORESTART", "/SP-"], { nothrow: true }),
      )

      if (installResult.code !== 0) {
        return yield* Effect.fail(new Error(`Ollama installation failed with code ${installResult.code}: ${installResult.stderr.toString()}`))
      }
    } else {
      // macOS or Linux
      yield* onStatus("Installing...", "Running Ollama installation script: curl -fsSL https://ollama.com/install.sh | sh")

      const installResult = yield* Effect.promise(() =>
        Process.run(["sh", "-c", "curl -fsSL https://ollama.com/install.sh | sh"], { nothrow: true }),
      )

      if (installResult.code !== 0) {
        return yield* Effect.fail(new Error(`Ollama installation failed with code ${installResult.code}: ${installResult.stderr.toString()}`))
      }
    }

    yield* onStatus("Complete", "Ollama has been successfully installed!")
  })
}
