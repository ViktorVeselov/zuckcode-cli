import { type ChildProcess } from "child_process"
import type { Stream } from "node:stream"
import { EventEmitter } from "node:events"
import { PassThrough, Writable } from "node:stream"
import { buffer } from "node:stream/consumers"
import { createRequire } from "node:module"
import { errorMessage } from "./error"

const require = createRequire(import.meta.url)
const nativeAddon: {
  spawn(
    cmd: string,
    args: string[],
    options: { cwd?: string; env?: string[]; windows_hide?: boolean; shell?: boolean },
    onStdout?: (err: any, chunk: Buffer) => void,
    onStderr?: (err: any, chunk: Buffer) => void,
    onExit?: (err: any, code: number) => void,
  ): { pid: number; kill(): void; write(chunk: Buffer): void; end(): void }
  killProcess(pid: number): void
} = require("@zuckcli/core/index.js")

export type Stdio = "inherit" | "pipe" | "ignore" | number | Stream
export type Shell = boolean | string

export interface Options {
  cwd?: string
  env?: NodeJS.ProcessEnv | null
  stdin?: Stdio
  stdout?: Stdio
  stderr?: Stdio
  shell?: Shell
  abort?: AbortSignal
  kill?: NodeJS.Signals | number
  timeout?: number
}

export interface RunOptions extends Omit<Options, "stdout" | "stderr"> {
  nothrow?: boolean
}

export interface Result {
  code: number
  stdout: Buffer
  stderr: Buffer
}

export interface TextResult extends Result {
  text: string
}

export class RunFailedError extends Error {
  readonly cmd: string[]
  readonly code: number
  readonly stdout: Buffer
  readonly stderr: Buffer

  constructor(cmd: string[], code: number, stdout: Buffer, stderr: Buffer) {
    const text = stderr.toString().trim()
    super(
      text
        ? `Command failed with code ${code}: ${cmd.join(" ")}\n${text}`
        : `Command failed with code ${code}: ${cmd.join(" ")}`,
    )
    this.name = "ProcessRunFailedError"
    this.cmd = [...cmd]
    this.code = code
    this.stdout = stdout
    this.stderr = stderr
  }
}

export type Child = ChildProcess & { exited: Promise<number> }

export function spawn(cmd: string[], opts: Options = {}): Child {
  if (cmd.length === 0) throw new Error("Command is required")
  opts.abort?.throwIfAborted()

  const envArr = opts.env === null
    ? []
    : opts.env
      ? Object.entries({ ...process.env, ...opts.env }).map(([k, v]) => `${k}=${v}`)
      : undefined

  const stdoutPipe = opts.stdout === "pipe"
  const stderrPipe = opts.stderr === "pipe"

  const stdoutStream = stdoutPipe ? new PassThrough() : null
  const stderrStream = stderrPipe ? new PassThrough() : null

  let closed = false

  const nativeChild = nativeAddon.spawn(
    cmd[0],
    cmd.slice(1),
    {
      cwd: opts.cwd,
      env: envArr,
      windows_hide: process.platform === "win32",
      shell: typeof opts.shell === "string" ? true : opts.shell,
    },
    stdoutPipe
      ? (_err: any, chunk: Buffer) => {
          if (chunk && chunk.length > 0) stdoutStream!.write(chunk)
        }
      : undefined,
    stderrPipe
      ? (_err: any, chunk: Buffer) => {
          if (chunk && chunk.length > 0) stderrStream!.write(chunk)
        }
      : undefined,
    (_err: any, code: number) => {
      const exitCode = code ?? 1
      if (stdoutStream) stdoutStream.end()
      if (stderrStream) stderrStream.end()
      if (timer) clearTimeout(timer)
      opts.abort?.removeEventListener("abort", abort)
      proc.exitCode = exitCode
      proc.emit("exit", exitCode, null)
      proc.emit("close", exitCode, null)
    },
  )

  const proc = new EventEmitter() as any
  proc.pid = nativeChild.pid
  proc.exitCode = null
  proc.signalCode = null
  proc.killed = false
  proc.stdout = stdoutStream
  proc.stderr = stderrStream
  proc.stdin = opts.stdin === "pipe"
    ? new Writable({
        write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
          try { nativeChild.write(chunk); callback() }
          catch (e: any) { callback(e) }
        },
        final(callback: (error?: Error | null) => void) {
          try { nativeChild.end(); callback() }
          catch (e: any) { callback(e) }
        },
      })
    : null
  proc.stdio = [proc.stdin, proc.stdout, proc.stderr]

  let timer: ReturnType<typeof setTimeout> | undefined

  const abort = () => {
    if (closed) return
    if (proc.exitCode !== null) return
    closed = true
    nativeChild.kill()
  }

  const exited = new Promise<number>((resolve) => {
    proc.once("close", (code: number) => {
      resolve(code ?? 1)
    })
  })
  void exited.catch(() => undefined)

  proc.exited = exited
  proc.kill = () => {
    if (closed || proc.exitCode !== null) return false
    closed = true
    try { nativeChild.kill(); return true }
    catch { return false }
  }

  if (opts.abort) {
    opts.abort.addEventListener("abort", abort, { once: true })
    if (opts.abort.aborted) abort()
  }

  return proc as Child
}

export async function run(cmd: string[], opts: RunOptions = {}): Promise<Result> {
  const proc = spawn(cmd, {
    cwd: opts.cwd,
    env: opts.env,
    stdin: opts.stdin,
    shell: opts.shell,
    abort: opts.abort,
    kill: opts.kill,
    timeout: opts.timeout,
    stdout: "pipe",
    stderr: "pipe",
  })

  if (!proc.stdout || !proc.stderr) throw new Error("Process output not available")

  const out = await Promise.all([proc.exited, buffer(proc.stdout), buffer(proc.stderr)])
    .then(([code, stdout, stderr]) => ({
      code,
      stdout,
      stderr,
    }))
    .catch((err: unknown) => {
      if (!opts.nothrow) throw err
      return {
        code: 1,
        stdout: Buffer.alloc(0),
        stderr: Buffer.from(errorMessage(err)),
      }
    })
  if (out.code === 0 || opts.nothrow) return out
  throw new RunFailedError(cmd, out.code, out.stdout, out.stderr)
}

// Duplicated in `packages/sdk/js/src/process.ts` because the SDK cannot import
// `zuckcli` without creating a cycle. Keep both copies in sync.
export async function stop(proc: ChildProcess) {
  if (proc.exitCode !== null || proc.signalCode !== null) return

  if (process.platform !== "win32" || !proc.pid) {
    proc.kill()
    return
  }

  const out = await run(["taskkill", "/pid", String(proc.pid), "/T", "/F"], {
    nothrow: true,
  })

  if (out.code === 0) return
  proc.kill()
}

export async function text(cmd: string[], opts: RunOptions = {}): Promise<TextResult> {
  const out = await run(cmd, opts)
  return {
    ...out,
    text: out.stdout.toString(),
  }
}

export async function lines(cmd: string[], opts: RunOptions = {}): Promise<string[]> {
  return (await text(cmd, opts)).text.split(/\r?\n/).filter(Boolean)
}

export * as Process from "./process"
