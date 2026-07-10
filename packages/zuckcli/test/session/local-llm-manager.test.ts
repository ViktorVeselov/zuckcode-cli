import { afterEach, describe, expect } from "bun:test"
import { Effect, Fiber, Layer, Queue } from "effect"
import { LayerNode } from "@zuckcli/core/effect/layer-node"
import { testEffect } from "../lib/effect"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Question } from "../../src/question"
import { LocalLlmManager } from "../../src/session/local-llm-manager"
import { runLocalLlmManager } from "../../src/session/local-llm-wizard"
import { SessionID } from "../../src/session/schema"

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const sessionID = SessionID.make("ses_test-llm-manager")

/** A mock LocalLlmManager with fully controllable behavior. */
function mockManager(overrides: Partial<LocalLlmManager.Interface> = {}): Layer.Layer<LocalLlmManager.Service> {
  return Layer.succeed(
    LocalLlmManager.Service,
    LocalLlmManager.Service.of({
      list: Effect.succeed([]),
      start: (_key: string) => Effect.void,
      stop: (_key: string) => Effect.void,
      startAll: Effect.void,
      cleanup: Effect.void,
      ...overrides,
    }),
  )
}

/** Example model entry used across tests. */
function sampleModel(overrides: Partial<LocalLlmManager.ManagedModelInfo> = {}): LocalLlmManager.ManagedModelInfo {
  return {
    key: "ollama:smollm2:135m",
    providerID: "ollama",
    modelID: "smollm2:135m",
    serverType: "ollama",
    startCommand: ["ollama", "run", "smollm2:135m"],
    port: 11434,
    status: "stopped",
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Test layer: real Question + EventV2Bridge (helpers need them)
// ---------------------------------------------------------------------------

const baseServices = LayerNode.compile(LayerNode.group([Question.node, EventV2Bridge.node]))
const it = testEffect(baseServices)

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Wait for the Question service to have a pending question, then reply and
 * return the request info.
 */
const answerNext = Effect.fn("test.answerNext")(function* (
  question: Question.Interface,
  answers: ReadonlyArray<[string, ...string[]]>,
) {
  const events = yield* EventV2Bridge.Service
  const asked = yield* Queue.unbounded<void>()
  const off = yield* events.listen((event) => {
    if (event.type === Question.Event.Asked.type) Queue.offerUnsafe(asked, undefined)
    return Effect.void
  })
  yield* Effect.addFinalizer(() => off)

  for (;;) {
    const items = yield* question.list()
    const item = items[0]
    if (item) {
      yield* question.reply({ requestID: item.id, answers })
      return item
    }
    yield* Queue.take(asked).pipe(Effect.timeout("3 seconds"))
  }
})

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("runLocalLlmManager", () => {
  afterEach(() => {
    // placeholder for future cleanup
  })

  // ── Empty state ────────────────────────────────────────────────────────

  it.instance("shows empty-state message when no managed models exist", () =>
    Effect.gen(function* () {
      const question = yield* Question.Service

      const fiber = yield* runLocalLlmManager(sessionID)
        .pipe(Effect.provide(mockManager()), Effect.forkScoped)

      const item = yield* answerNext(question, [["OK"]])
      expect(item.questions[0]?.question).toContain("No managed local LLMs")
      expect(item.questions[0]?.options[0]?.label).toBe("OK")

      const result = yield* Fiber.join(fiber)
      expect(result.info.role).toBe("assistant")
      expect(result.parts[0]?.text).toContain("No managed local LLMs")
    }),
  )

  // ── Model listing (stopped) ────────────────────────────────────────────

  it.instance("shows start actions for stopped managed models", () =>
    Effect.gen(function* () {
      const question = yield* Question.Service
      const mgr = mockManager({ list: Effect.succeed([sampleModel()]) })

      const fiber = yield* runLocalLlmManager(sessionID)
        .pipe(Effect.provide(mgr), Effect.forkScoped)

      const item = yield* answerNext(question, [["OK"]])
      expect(item.questions[0]?.question).toContain("managed model")
      const labels = item.questions[0]?.options.map((o) => o.label) ?? []
      expect(labels).toContain("start:ollama:smollm2:135m")

      yield* answerNext(question, [["OK"]])

      const result = yield* Fiber.join(fiber)
      expect(result.parts[0]?.text).toContain("No action selected.")
    }),
  )

  // ── Start action ──────────────────────────────────────────────────────

  it.instance("calls manager.start when user picks a start action", () => {
    const started: string[] = []
    return Effect.gen(function* () {
      const question = yield* Question.Service
      const mgr = mockManager({
        list: Effect.succeed([sampleModel()]),
        start: (key: string) => Effect.sync(() => { started.push(key) }),
      })

      const fiber = yield* runLocalLlmManager(sessionID)
        .pipe(Effect.provide(mgr), Effect.forkScoped)

      yield* answerNext(question, [["start:ollama:smollm2:135m"]])
      yield* answerNext(question, [["OK"]])

      yield* Fiber.join(fiber)
      expect(started).toEqual(["ollama:smollm2:135m"])
    })
  })

  // ── Stop action ───────────────────────────────────────────────────────

  it.instance("calls manager.stop when user picks a stop action", () => {
    const stopped: string[] = []
    return Effect.gen(function* () {
      const question = yield* Question.Service
      const mgr = mockManager({
        list: Effect.succeed([sampleModel({ status: "running", pid: 12345 })]),
        stop: (key: string) => Effect.sync(() => { stopped.push(key) }),
      })

      const fiber = yield* runLocalLlmManager(sessionID)
        .pipe(Effect.provide(mgr), Effect.forkScoped)

      yield* answerNext(question, [["stop:ollama:smollm2:135m"]])
      yield* answerNext(question, [["OK"]])

      yield* Fiber.join(fiber)
      expect(stopped).toEqual(["ollama:smollm2:135m"])
    })
  })

  // ── start-all action ──────────────────────────────────────────────────

  it.instance("calls manager.startAll when user picks start-all", () => {
    let called = false
    return Effect.gen(function* () {
      const question = yield* Question.Service
      const mgr = mockManager({
        list: Effect.succeed([
          sampleModel({ key: "ollama:a", modelID: "a" }),
          sampleModel({ key: "ollama:b", modelID: "b" }),
        ]),
        startAll: Effect.sync(() => { called = true }),
      })

      const fiber = yield* runLocalLlmManager(sessionID)
        .pipe(Effect.provide(mgr), Effect.forkScoped)

      yield* answerNext(question, [["start-all"]])
      yield* answerNext(question, [["OK"]])

      yield* Fiber.join(fiber)
      expect(called).toBe(true)
    })
  })

  // ── cleanup action ────────────────────────────────────────────────────

  it.instance("calls manager.cleanup when user picks cleanup", () => {
    let called = false
    return Effect.gen(function* () {
      const question = yield* Question.Service
      const mgr = mockManager({
        list: Effect.succeed([
          sampleModel({ key: "ollama:a", status: "running", pid: 111 }),
          sampleModel({ key: "ollama:b", status: "running", pid: 222 }),
        ]),
        cleanup: Effect.sync(() => { called = true }),
      })

      const fiber = yield* runLocalLlmManager(sessionID)
        .pipe(Effect.provide(mgr), Effect.forkScoped)

      yield* answerNext(question, [["cleanup"]])
      yield* answerNext(question, [["OK"]])

      yield* Fiber.join(fiber)
      expect(called).toBe(true)
    })
  })

  // ── Error handling ────────────────────────────────────────────────────

  it.instance("does not crash when manager.list fails — shows empty state", () =>
    Effect.gen(function* () {
      const question = yield* Question.Service
      const mgr = mockManager({
        list: Effect.fail(new Error("list failure")) as any,
      })

      const fiber = yield* runLocalLlmManager(sessionID)
        .pipe(Effect.provide(mgr), Effect.forkScoped)

      const item = yield* answerNext(question, [["OK"]])
      expect(item.questions[0]?.question).toContain("No managed local LLMs")

      yield* Fiber.join(fiber)
    }),
  )

  it.instance("does not crash when manager.start fails — shows result overlay", () =>
    Effect.gen(function* () {
      const question = yield* Question.Service
      const mgr = mockManager({
        list: Effect.succeed([sampleModel()]),
        start: (() => Effect.fail(new Error("start failure"))) as any,
      })

      const fiber = yield* runLocalLlmManager(sessionID)
        .pipe(Effect.provide(mgr), Effect.forkScoped)

      yield* answerNext(question, [["start:ollama:smollm2:135m"]])
      yield* answerNext(question, [["OK"]])

      const result = yield* Fiber.join(fiber)
      expect(result.parts[0]?.text).toContain("Started")
    }),
  )

  // ── Return value ──────────────────────────────────────────────────────

  it.instance("returns a message with text parts (not empty parts)", () =>
    Effect.gen(function* () {
      const question = yield* Question.Service
      const fiber = yield* runLocalLlmManager(sessionID)
        .pipe(Effect.provide(mockManager()), Effect.forkScoped)

      yield* answerNext(question, [["OK"]])

      const result = yield* Fiber.join(fiber)
      expect(result.parts).toBeDefined()
      expect(result.parts.length).toBeGreaterThan(0)
      expect(result.parts[0]?.type).toBe("text")
      expect(typeof result.parts[0]?.text).toBe("string")
      expect(result.parts[0]?.text.length).toBeGreaterThan(0)
    }),
  )
})
