import path from 'path'
import { spawn } from 'child_process'
import { runErrorCauseLine } from '@stella/contracts/schedule-format'

export const SCHEDULE_SCRIPTS_DIRNAME = 'schedule-scripts'

export const scheduleScriptsDir = (stellaDataDir: string): string =>
  path.join(stellaDataDir, SCHEDULE_SCRIPTS_DIRNAME)

export const SCRIPT_RUN_TIMEOUT_MS = 30_000

export const SCRIPT_CAPTURE_BYTES = 16 * 1024

export type ScriptRunResult = {
  exitCode: number
  stdout: string
  stderr: string
  durationMs: number
  timedOut: boolean
}

/** The start of `text` up to `maxChars`, ending on a whole line when one ends in its second half. */
const headLines = (text: string, maxChars: number): string => {
  const head = text.slice(0, Math.max(0, maxChars))
  const end = head.lastIndexOf('\n')
  return end >= head.length / 2 ? head.slice(0, end) : head
}

/** The end of `text` up to `maxChars`, starting on a whole line when one starts in its first half. */
const tailLines = (text: string, maxChars: number): string => {
  const tail = maxChars > 0 ? text.slice(-maxChars) : ''
  const start = tail.indexOf('\n')
  return start >= 0 && start < tail.length / 2 ? tail.slice(start + 1) : tail
}

/**
 * A failed run's error output, clipped to `maxChars` without losing why it failed: its first lines (where a thrown
 * error and its stack start), the line naming the error when neither end has it, and its last lines (where Bun,
 * Node and Python print a code frame's error or a traceback's exception).
 */
export const clipRunError = (text: string, maxChars: number): string => {
  if (text.length <= maxChars) return text
  const head = headLines(text, Math.floor(maxChars * 0.35))
  const cause = runErrorCauseLine(text)
  const fullTail = tailLines(text, maxChars - head.length - 3)
  const reserve =
    cause && !head.includes(cause) && !fullTail.includes(cause)
      ? cause.length > maxChars / 4
        ? `${cause.slice(0, Math.floor(maxChars / 4) - 1)}…`
        : cause
      : ''
  const tail = reserve ? tailLines(text, maxChars - head.length - reserve.length - 6) : fullTail
  const clipped = [head, '…', ...(reserve ? [reserve, '…'] : []), tail].join('\n')
  return clipped.length > maxChars ? clipped.slice(0, maxChars) : clipped
}

/**
 * Collects a script's stderr while it runs, holding at most about 3 × SCRIPT_CAPTURE_BYTES: its start, a rolling window
 * of its end, and the last line naming an error that scrolled out between them, so a long log never pushes out the error
 * it ended on.
 */
class ErrorOutputCapture {
  private head: string | null = null
  private rest = ''
  private dropped = 0
  private droppedCause: string | undefined

  push(chunk: string) {
    this.rest += chunk
    if (this.head === null) {
      if (this.rest.length <= SCRIPT_CAPTURE_BYTES * 2) return
      this.head = headLines(this.rest, SCRIPT_CAPTURE_BYTES)
      this.rest = this.rest.slice(this.head.length)
    }
    if (this.rest.length <= SCRIPT_CAPTURE_BYTES * 2) return
    const from = this.rest.length - SCRIPT_CAPTURE_BYTES
    const lineStart = this.rest.indexOf('\n', from)
    const cut = lineStart >= 0 && lineStart < from + SCRIPT_CAPTURE_BYTES / 2 ? lineStart + 1 : from
    const gone = this.rest.slice(0, cut)
    this.droppedCause = runErrorCauseLine(gone) ?? this.droppedCause
    this.dropped += gone.length
    this.rest = this.rest.slice(cut)
  }

  /** What was collected, clipped to SCRIPT_CAPTURE_BYTES around its cause. */
  text(): string {
    if (this.head === null) return clipRunError(this.rest, SCRIPT_CAPTURE_BYTES)
    const cause = this.droppedCause && !runErrorCauseLine(this.rest) ? `${this.droppedCause}\n…\n` : ''
    return clipRunError(`${this.head}\n…[${this.dropped} chars cut]\n${cause}${this.rest}`, SCRIPT_CAPTURE_BYTES)
  }
}

const truncateOutput = (value: string): string => {
  if (value.length <= SCRIPT_CAPTURE_BYTES) {
    return value
  }
  const head = value.slice(0, SCRIPT_CAPTURE_BYTES)
  const dropped = value.length - SCRIPT_CAPTURE_BYTES
  return `${head}\n…[${dropped} bytes truncated]`
}

export const createScheduleScriptAuthEnv = (
  auth:
    | { baseUrl?: string | null; authToken?: string | null }
    | null
    | undefined,
  backendUrl?: string | null,
): Record<string, string> | null => {
  const baseUrl = auth?.baseUrl?.trim() || null
  const authToken = auth?.authToken?.trim() || null
  if (!baseUrl || !authToken) return null
  const xApiBaseUrl = backendUrl?.trim() || null
  return {
    STELLA_SITE_BASE_URL: baseUrl,
    STELLA_SITE_AUTH_TOKEN: authToken,
    ...(xApiBaseUrl
      ? {
          STELLA_X_API_BASE_URL: xApiBaseUrl,
          STELLA_X_API_AUTH_TOKEN: authToken,
        }
      : {}),
  }
}

export const runScheduleScript = (
  scriptPath: string,
  options?: {
    signal?: AbortSignal
    env?: Record<string, string>
  },
): Promise<ScriptRunResult> =>
  new Promise((resolve) => {
    const startedAt = Date.now()
    const bunExecutable = process.env.STELLA_BUN_PATH?.trim() || 'bun'
    const child = spawn(bunExecutable, ['run', scriptPath], {
      cwd: path.dirname(scriptPath),
      env: {
        ...process.env,
        ...(options?.env ?? {}),
        STELLA_SCHEDULE_SCRIPT_PATH: scriptPath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let stdout = ''
    const stderr = new ErrorOutputCapture()
    let timedOut = false
    let settled = false

    const finish = (
      exitCode: number,
      tail: { kind: 'exit' | 'kill' | 'error' } & {
        message?: string
      },
    ) => {
      if (settled) return
      settled = true
      const durationMs = Date.now() - startedAt
      const result: ScriptRunResult = {
        exitCode,
        stdout: truncateOutput(stdout),
        stderr:
          tail.kind === 'error' && tail.message
            ? `${stderr.text()}\n[spawn error: ${tail.message}]`
            : stderr.text(),
        durationMs,
        timedOut,
      }
      resolve(result)
    }

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8')
      if (stdout.length > SCRIPT_CAPTURE_BYTES * 2) {
        stdout = stdout.slice(0, SCRIPT_CAPTURE_BYTES * 2)
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr.push(chunk)
    })

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, SCRIPT_RUN_TIMEOUT_MS)
    timer.unref?.()

    const onAbort = () => {
      child.kill('SIGKILL')
    }
    options?.signal?.addEventListener('abort', onAbort, { once: true })

    child.on('error', (error) => {
      clearTimeout(timer)
      options?.signal?.removeEventListener('abort', onAbort)
      finish(-1, { kind: 'error', message: error.message })
    })

    child.on('close', (code, signal) => {
      clearTimeout(timer)
      options?.signal?.removeEventListener('abort', onAbort)
      const exitCode = typeof code === 'number' ? code : signal ? -1 : 0
      finish(exitCode, { kind: signal ? 'kill' : 'exit' })
    })
  })
