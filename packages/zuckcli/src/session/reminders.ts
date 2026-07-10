import path from "path"
import { SessionV1 } from "@zuckcli/core/v1/session"
import { Effect } from "effect"
import { Agent } from "@/agent/agent"
import { FSUtil } from "@zuckcli/core/fs-util"
import { InstanceState } from "@/effect/instance-state"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { PartID } from "./schema"
import { MessageV2 } from "./message-v2"
import { Session } from "./session"
import PROMPT_PLAN from "./prompt/plan.txt"
import EXECUTE_SWITCH from "./prompt/execute-switch.txt"
import PLAN_MODE from "./prompt/plan-mode.txt"

const PROMPT_ASK = `You are a research and analysis assistant. Your role is to help the user understand code, answer questions, and research topics.

You CAN:
- Read files and search the codebase thoroughly
- Use internet search to verify assumptions and find up-to-date information
- Answer questions about code, architecture, and concepts
- Explain how things work

You CANNOT:
- Make any changes to files or the codebase
- Create new files or directories
- Execute commands that modify the system
- Write or edit code

Always verify your assumptions with internet search when you are unsure. Provide thorough, well-researched answers.`

export const apply = Effect.fn("SessionReminders.apply")(function* (input: {
  messages: SessionV1.WithParts[]
  agent: Agent.Info
  session: Session.Info
}) {
  const flags = yield* RuntimeFlags.Service
  const fsys = yield* FSUtil.Service
  const sessions = yield* Session.Service
  const userMessage = input.messages.findLast((msg) => msg.info.role === "user")
  if (!userMessage) return input.messages

  const isPlanMode = input.session.mode === "plan"
  const isAskMode = input.session.mode === "ask"

  if (isPlanMode) {
    if (!flags.experimentalPlanMode) {
      userMessage.parts.push({
        id: PartID.ascending(),
        messageID: userMessage.info.id,
        sessionID: userMessage.info.sessionID,
        type: "text",
        text: PROMPT_PLAN,
        synthetic: true,
      })
    } else {
      const ctx = yield* InstanceState.context
      const plan = Session.plan(input.session, ctx)
      const exists = yield* fsys.existsSafe(plan)
      if (!exists) yield* fsys.ensureDir(path.dirname(plan)).pipe(Effect.catch(Effect.die))
      const part = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: userMessage.info.id,
        sessionID: userMessage.info.sessionID,
        type: "text",
        text: PLAN_MODE.replace("${planInfo}", () =>
          exists
            ? `A plan file already exists at ${plan}. You can read it and make incremental edits using the edit tool.`
            : `No plan file exists yet. You should create your plan at ${plan} using the write tool.`,
        ),
        synthetic: true,
      })
      userMessage.parts.push(part)
    }
    return input.messages
  }

  if (isAskMode) {
    userMessage.parts.push({
      id: PartID.ascending(),
      messageID: userMessage.info.id,
      sessionID: userMessage.info.sessionID,
      type: "text",
      text: PROMPT_ASK,
      synthetic: true,
    })
    return input.messages
  }

  // We are in execute/default mode
  // Check if we previously had plan mode in the conversation
  const wasPlan = input.messages.some((msg) =>
    msg.parts.some((p) => p.type === "text" && (p.text.includes("Plan Mode") || p.text === PROMPT_PLAN)),
  )
  if (wasPlan) {
    if (!flags.experimentalPlanMode) {
      userMessage.parts.push({
        id: PartID.ascending(),
        messageID: userMessage.info.id,
        sessionID: userMessage.info.sessionID,
        type: "text",
        text: EXECUTE_SWITCH,
        synthetic: true,
      })
    } else {
      const ctx = yield* InstanceState.context
      const plan = Session.plan(input.session, ctx)
      const exists = yield* fsys.existsSafe(plan)
      const part = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: userMessage.info.id,
        sessionID: userMessage.info.sessionID,
        type: "text",
        text: exists
          ? `${EXECUTE_SWITCH}\n\nA plan file exists at ${plan}. You should execute on the plan defined within it`
          : EXECUTE_SWITCH,
        synthetic: true,
      })
      userMessage.parts.push(part)
    }
  }

  return input.messages
})

export * as SessionReminders from "./reminders"
