# Local LLM Commands: Architecture & Dependency Guide

## Overview

ZuckCLI supports two slash commands for local LLM management:

| Command | Handler | Purpose |
|---------|---------|---------|
| `/local-llm` | `runLocalLlmWizard` | Interactive wizard to configure a new local LLM provider |
| `/local-llm-manager` | `runLocalLlmManager` | List, start, and stop managed local LLM models |

Both are defined in `local-llm-wizard.ts` and dispatched from `SessionPrompt.command()` in `prompt.ts`.

## How Slash Commands Work

```
User types /command in TUI
  → slashHead() parses it (prompt.editor.ts:60)
  → TUI sends HTTP POST to session.command endpoint (stream.transport.ts:1281)
  → SessionPrompt.command() handles it (prompt.ts:1362)
  → Handler function runs (local-llm-wizard.ts)
  → Returns a message displayed in the TUI chat
```

## Critical Dependency Pattern

Every service yielded inside a command handler **must** be available in the
Effect context.  This is ensured by listing the service's `node` in
`SessionPrompt.node`'s `deps` array (`prompt.ts:1643-1674`).

### The Bug That Hit Us

`/local-llm-manager` yielded `LocalLlmManager.Service` inside
`runLocalLlmManager` (via `local-llm-wizard.ts:456`), but
`LocalLlmManager.node` was **not** listed in `SessionPrompt.node`'s
dependencies.  The service was therefore unresolvable, causing a **defect**
that crashed the command fiber silently — no question overlay appeared, no
error was shown to the user.

### Why Defects Are Invisible

A **defect** (caused by `Effect.die`, a missing service, or any unexpected
throw) is **not** caught by `Effect.catch` — only **typed errors**
(caused by `Effect.fail`) are.

| Type | Created by | Caught by | User-visible? |
|------|-----------|-----------|---------------|
| Typed error | `Effect.fail(err)` | `Effect.catch` | Yes, if caught |
| Defect | `Effect.die(err)`, missing service, throw | `Effect.catchAllCause`, `Effect.catchAllDefect` | **No** — crashes fiber silently |

This means a missing `yield* SomeService.Service` in a handler won't throw a
compile error and won't show a user-visible message — the fiber just dies.

### The Fix (Applied in This Commit)

1. Add `import { LocalLlmManager } from "./local-llm-manager"` in `prompt.ts`
2. Add `LocalLlmManager.node` to `SessionPrompt.node` deps
3. Wrap all `manager.*` calls in `runLocalLlmManager` with `Effect.catch` so
   typed errors don't prevent the overlay from appearing

## Two Question Service Versions

There are **two** question services in the codebase, and picking the wrong one
is a common source of confusion.

| Aspect | V1 (`@/question`) | V2 (`@zuckcli/core/question`) |
|--------|-------------------|-------------------------------|
| **Module** | `packages/zuckcli/src/question/index.ts` | `packages/core/src/question.ts` |
| **Events** | `"question.asked"` (via `EventV2Bridge`) | `"question.v2.asked"` (via `EventV2.Service`) |
| **State** | `InstanceState` (per-instance) | Plain `Map` (per-location) |
| **TUI handler** | `QuestionPrompt` in `question.tsx` | **Not handled by TUI** |
| **Used by** | ZuckCLI app (wizard, manager, tools) | Core runner, core tool system |
| **Layer deps** | `EventV2Bridge.node` | `EventV2.node` |

### Which One Should You Use?

- For **interactive TUI overlays** (wizards, prompts, user input): **V1**
  (`@/question`).  The TUI's `QuestionPrompt` component listens for
  `"question.asked"` events.
- For **core-side question flows** (automated tool calls, non-TUI contexts):
  **V2** (`@zuckcli/core/question`).
- **Do not mix them** in the same handler unless you understand the event
  routing.  V2 events (`"question.v2.asked"`) are **not** picked up by the TUI
  overlay.

## How to Add a New Slash Command

### Step 1: Register the command

In `packages/zuckcli/src/command/index.ts`:

```ts
commands["my-command"] = {
  name: "my-command",
  description: "what it does",
  source: "command",
  get template() { return "/my-command" },
  hints: [],
}
```

Optionally also in `packages/core/src/plugin/command.ts` (for core plugin
completions).

### Step 2: Implement the handler

In a new file or in `local-llm-wizard.ts` (if related to local LLMs):

```ts
export const runMyCommand = Effect.fn("SessionPrompt.runMyCommand")(
  function* (sessionID: SessionID) {
    const svc = yield* SomeService.Service  // ← must be in SessionPrompt.node deps!
    const question = yield* Question.Service  // V1 for TUI overlays
    // ... do work, ask questions ...
  },
)
```

### Step 3: Wire the handler in `prompt.ts`

In `SessionPrompt.command()`:

```ts
if (input.command === "my-command") {
  const result = yield* runMyCommand(input.sessionID)
  const msgs = yield* sessions.messages({ sessionID: input.sessionID })
  if (msgs.length > 0) return msgs[msgs.length - 1]!
  return result
}
```

### Step 4: Add the dependency

In the `SessionPrompt.node` deps list (`prompt.ts:1643-1674`):

```ts
export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [
    // ... existing deps ...
    SomeService.node,  // ← ADD THIS
  ],
})
```

If you forget this step, the handler will crash with a **silent defect** —
no overlay, no error message.  The tests in
`test/session/local-llm-manager.test.ts` are designed to catch this.

### Step 5: Write tests

Follow the pattern in `test/session/local-llm-manager.test.ts`:

1. Mock the command's required services with `Layer.succeed(Service, ...)`
2. Use `testEffect` with `Question.node` + `EventV2Bridge.node`
3. Use `it.instance` (not `it.live`) — `Question.Service` needs `InstanceRef`
4. Fork the handler, use `answerNext` to reply to questions, `Fiber.join` to
   collect the result

## Testing Checklist

When adding a new command or modifying an existing one, verify:

- [ ] The command is registered in `command/index.ts`
- [ ] The handler's required services are all in `SessionPrompt.node` deps
- [ ] The handler uses the correct Question service version (V1 for TUI)
- [ ] All `yield* Service` calls are guarded — either the service is in deps
      or the call is wrapped in `Effect.catch`/`Effect.catchAllDefect`
- [ ] The handler returns a message with non-empty `parts` (text part)
- [ ] Tests cover: empty state, action selection, error handling, return value
