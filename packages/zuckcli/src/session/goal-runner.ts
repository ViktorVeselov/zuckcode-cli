import { Effect, Option, Exit } from "effect"
import { SessionID, MessageID, PartID } from "./schema"
import { SessionV1 } from "@zuckcli/core/v1/session"
import { Session } from "./session"
import { SessionPrompt } from "./prompt"
import { Config } from "@/config/config"
import { Process } from "@/util/process"
import { Shell } from "@zuckcli/core/shell"
import { FSUtil } from "@zuckcli/core/fs-util"
import { Agent } from "../agent/agent"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Permission } from "@/permission"
import { Provider } from "@/provider/provider"
import * as ConfigMarkdown from "../config/markdown"
import { Database } from "@zuckcli/core/database/database"
import { SessionTable } from "@zuckcli/core/session/sql"
import path from "path"

function parseInterval(every: string): number {
  const match = every.match(/^(\d+)(s|m|h)$/)
  if (match) {
    const val = parseInt(match[1])
    const unit = match[2]
    if (unit === "s") return val * 1000
    if (unit === "m") return val * 60 * 1000
    if (unit === "h") return val * 60 * 60 * 1000
  }
  // If it's a cron like "*/5 * * * *", parse N minutes
  const cronMatch = every.match(/^\*\/(\d+)\s+\*\s+\*\s+\*\s+\*$/)
  if (cronMatch) {
    return parseInt(cronMatch[1]) * 60 * 1000
  }
  // Default to 1 minute if unrecognized
  return 60 * 1000
}

const lastAssistant = Effect.fnUntraced(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  const match = yield* sessions.findMessage(sessionID, (m) => m.info.role !== "user").pipe(Effect.orDie)
  if (Option.isSome(match)) return match.value
  const msgs = yield* sessions.messages({ sessionID, limit: 1 }).pipe(Effect.orDie)
  if (msgs.length > 0) return msgs[0]
  throw new Error("Impossible")
})

const resolveGoal = (sessionDir: string, arg: string) =>
  Effect.gen(function* () {
    const config = yield* Config.Service
    const fsys = yield* FSUtil.Service
    const cfg = yield* config.get()

    if (cfg.goals?.[arg]) {
      return cfg.goals[arg]
    }
    const file = path.join(sessionDir, ".zuckcli", "goals", `${arg}.md`)
    const exists = yield* fsys.existsSafe(file)
    if (exists) {
      const parsed = yield* Effect.promise(async () => ConfigMarkdown.parse(file))
      return {
        prompt: parsed.content.trim(),
        verify: parsed.data.verify,
        verifier_agent: parsed.data.verifier_agent,
        agent: parsed.data.agent,
        model: parsed.data.model,
        max_turns: parsed.data.max_turns,
        on_success: parsed.data.on_success,
        on_failure: parsed.data.on_failure,
        permissions: parsed.data.permissions,
      }
    }
    return {
      prompt: arg,
      verify: undefined,
      verifier_agent: undefined,
      agent: undefined,
      max_turns: 10,
    }
  })

export const runGoal = Effect.fn("GoalRunner.runGoal")(function* (input: {
  sessionID: SessionID
  arguments: string
  agent?: string
  model?: string
}) {
  const sessions = yield* Session.Service
  const promptSvc = yield* SessionPrompt.Service
  const config = yield* Config.Service
  const fsys = yield* FSUtil.Service
  const provider = yield* Provider.Service

  const { db } = yield* Database.Service
  const rows = yield* db.select().from(SessionTable).all().pipe(Effect.orDie)
  yield* Effect.logInfo(`[runGoal DB Debug] Existing Session IDs in DB: ${JSON.stringify(rows.map((r) => r.id))}. Querying: ${input.sessionID}`)

  const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
  const goal = yield* resolveGoal(session.directory, input.arguments)

  const promptText = goal.prompt
  const verifyCmds = goal.verify ? (Array.isArray(goal.verify) ? goal.verify : [goal.verify]) : []
  const maxTurns = goal.max_turns ?? 10
  const agentName = goal.agent ?? input.agent ?? "primary"
  const modelName = goal.model ?? input.model

  // If goal has permission overrides, apply them to the session!
  if (goal.permissions) {
    const merged = Permission.merge(session.permission ?? [], goal.permissions)
    yield* sessions.setPermission({ sessionID: session.id, permission: merged })
  }

  // Enter loop!
  let turns = 0
  let success = false
  let currentPrompt = promptText
  const cfg = yield* config.get()
  const sh = Shell.preferred(cfg.shell)

  while (turns < maxTurns) {
    turns++
    yield* Effect.logInfo(`Goal execution turn ${turns}/${maxTurns}`)

    // 1. Run a prompt turn
    const result = yield* promptSvc.prompt({
      sessionID: input.sessionID,
      parts: [{ type: "text", text: currentPrompt }],
      agent: agentName,
      model: modelName ? Provider.parseModel(modelName) : undefined,
    })

    // 2. Perform verification
    if (verifyCmds.length > 0) {
      yield* Effect.logInfo(`Running verification commands...`)
      let verifyPassed = true
      let lastOutput = ""

      for (const verifyCmd of verifyCmds) {
        const shellArgs = Shell.args(sh, verifyCmd, session.directory)
        const runRes = yield* Effect.promise(() =>
          Process.run([sh, ...shellArgs], { cwd: session.directory, nothrow: true })
        )
        if (runRes.code !== 0) {
          verifyPassed = false
          lastOutput = runRes.stderr.toString() || runRes.stdout.toString()
          break
        }
      }

      if (verifyPassed) {
        success = true
        yield* Effect.logInfo("Goal verification succeeded!")
        break
      } else {
        // Send failure output to agent as the next prompt to continue fixing!
        currentPrompt = `Verification failed. Output:\n${lastOutput}\nPlease resolve the issue and try again.`
      }
    } else if (goal.verifier_agent) {
      yield* Effect.logInfo(`Running verifier agent: ${goal.verifier_agent}`)
      const verifyPrompt = `Did the previous actions successfully achieve the goal: '${promptText}'? Reply only YES or NO.`
      const verifierResult = yield* promptSvc.prompt({
        sessionID: input.sessionID,
        parts: [{ type: "text", text: verifyPrompt }],
        agent: goal.verifier_agent,
        model: modelName ? Provider.parseModel(modelName) : undefined,
      })

      const lastPart = verifierResult.parts.findLast((p) => p.type === "text")
      if (lastPart?.type === "text" && lastPart.text.toUpperCase().includes("YES")) {
        success = true
        break
      } else {
        currentPrompt = `Verification failed. The verifier agent says the goal has not been met. Please continue working to achieve the goal: '${promptText}'`
      }
    } else {
      // No verifier configured: run a single turn and stop!
      success = true
      break
    }
  }

  // Execute lifecycle hooks
  const msgs = yield* sessions.messages({ sessionID: input.sessionID })
  const lastUser = msgs.findLast((m) => m.role === "user")
  const lastAssistantMsg = msgs.findLast((m) => m.role === "assistant")
  const defaultPath = { cwd: session.directory, root: session.directory }

  if (success) {
    if (goal.on_success) {
      const shellArgs = Shell.args(sh, goal.on_success!, session.directory)
      yield* Effect.promise(() =>
        Process.run([sh, ...shellArgs], { cwd: session.directory, nothrow: true })
      )
    }
    const successMsg: SessionV1.Assistant = {
      id: MessageID.ascending(),
      parentID: lastUser?.id ?? MessageID.ascending(),
      role: "assistant",
      sessionID: input.sessionID,
      agent: agentName,
      time: { created: Date.now(), completed: Date.now() },
      finish: "stop",
      mode: lastAssistantMsg?.mode ?? agentName,
      variant: lastAssistantMsg?.variant,
      path: lastAssistantMsg?.path ?? defaultPath,
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      modelID: lastAssistantMsg?.modelID ?? lastUser?.model?.modelID ?? "test-model",
      providerID: lastAssistantMsg?.providerID ?? lastUser?.model?.providerID ?? "test",
    }
    yield* sessions.updateMessage(successMsg)
    yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: successMsg.id,
      sessionID: input.sessionID,
      type: "text",
      text: `🎉 Goal successfully achieved and verified!\nGoal: "${promptText}"`,
    })
  } else {
    if (goal.on_failure) {
      const shellArgs = Shell.args(sh, goal.on_failure!, session.directory)
      yield* Effect.promise(() =>
        Process.run([sh, ...shellArgs], { cwd: session.directory, nothrow: true })
      )
    }
    const failureMsg: SessionV1.Assistant = {
      id: MessageID.ascending(),
      parentID: lastUser?.id ?? MessageID.ascending(),
      role: "assistant",
      sessionID: input.sessionID,
      agent: agentName,
      time: { created: Date.now(), completed: Date.now() },
      finish: "stop",
      mode: lastAssistantMsg?.mode ?? agentName,
      variant: lastAssistantMsg?.variant,
      path: lastAssistantMsg?.path ?? defaultPath,
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      modelID: lastAssistantMsg?.modelID ?? lastUser?.model?.modelID ?? "test-model",
      providerID: lastAssistantMsg?.providerID ?? lastUser?.model?.providerID ?? "test",
    }
    yield* sessions.updateMessage(failureMsg)
    yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: failureMsg.id,
      sessionID: input.sessionID,
      type: "text",
      text: `❌ Goal execution failed after reaching ${maxTurns} turns.\nGoal: "${promptText}"`,
    })
  }

  return yield* lastAssistant(input.sessionID)
})

export const runLoop = Effect.fn("GoalRunner.runLoop")(function* (input: {
  sessionID: SessionID
  arguments: string
  agent?: string
  model?: string
  every: string
}) {
  const sessions = yield* Session.Service
  const config = yield* Config.Service
  const fsys = yield* FSUtil.Service

  const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)

  // Resolve loop configuration
  const cfg = yield* config.get()
  let loopCfg: any = null

  if (cfg.loops?.[input.arguments]) {
    loopCfg = cfg.loops[input.arguments]
  } else {
    const file = path.join(session.directory, ".zuckcli", "loops", `${input.arguments}.md`)
    const exists = yield* fsys.existsSafe(file)
    if (exists) {
      const parsed = yield* Effect.promise(async () => ConfigMarkdown.parse(file))
      loopCfg = {
        goal: parsed.content.trim(),
        every: parsed.data.every ?? input.every,
        max_turns: parsed.data.max_turns,
        on_success: parsed.data.on_success,
        on_failure: parsed.data.on_failure,
      }
    } else {
      loopCfg = {
        goal: input.arguments,
        every: input.every,
        max_turns: 10,
      }
    }
  }

  const intervalMs = parseInterval(loopCfg.every)

  const runInterval = () =>
    Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(intervalMs)
        yield* Effect.logInfo(`Scheduled loop firing for session ${input.sessionID}`)
        yield* runGoal({
          sessionID: input.sessionID,
          arguments: loopCfg.goal,
          agent: input.agent,
          model: input.model,
        }).pipe(Effect.catch(() => Effect.void))
      }
    })

  yield* runInterval().pipe(Effect.forkDaemon)

  const successMsg: SessionV1.Message = {
    id: MessageID.ascending(),
    role: "assistant",
    sessionID: input.sessionID,
    agent: input.agent ?? "primary",
    time: { created: Date.now() },
    text: `🔄 Loop scheduled in the background!\nGoal: "${loopCfg.goal}"\nInterval: ${loopCfg.every}`,
    finish: "stop",
  }
  yield* sessions.updateMessage(successMsg)

  return yield* lastAssistant(input.sessionID)
})
