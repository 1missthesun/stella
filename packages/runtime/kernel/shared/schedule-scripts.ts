import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import {
  ensurePrivateDirSync,
  writePrivateFileSync,
} from '@stella/node-shared/shared/private-fs.js'

export const SCHEDULE_SCRIPTS_DIRNAME = 'schedule-scripts'

export const scheduleScriptsDir = (stellaDataDir: string): string =>
  path.join(stellaDataDir, SCHEDULE_SCRIPTS_DIRNAME)

export const SCRIPT_RUN_TIMEOUT_MS = 30_000

/*
 * A watch's check (and ScriptDraft's dry run) runs from a folder of its own, an attempt folder at
 * `<script's folder>/.watch-checks/<job>/<attempt>/`: a copy of the script and of its baseline, with everything
 * else beside the script (files and folders) linked in. The copy is what runs, so whichever way it finds its
 * state file (STELLA_SCHEDULE_SCRIPT_PATH, import.meta.path, __filename) it writes the attempt's copy, and a
 * script that outlives its host can never write the real baseline. Being under the script's folder, the copy
 * resolves packages (node_modules, package.json, tsconfig) through the same folders, and through the links it
 * finds what the original would by a relative path (`./lib/x.ts`, a file it reads).
 *
 * Every attempt folder holds a marker naming it. Stella only ever removes a folder under `.watch-checks` that
 * holds a marker naming it, and a job folder only once it is empty: anything else there is left alone.
 */
export const WATCH_CHECKS_DIRNAME = '.watch-checks'
const ATTEMPT_MARKER = '.stella-watch-check'

export type ScriptAttemptKind = 'check' | 'draft'

export const scriptBaselinePath = (scriptPath: string) => `${scriptPath}.state.json`

export const sha256Hex = (body: Buffer) => crypto.createHash('sha256').update(body).digest('hex')

export const readFileIfPresent = (filePath: string): Buffer | null => {
  try {
    return fs.readFileSync(filePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw error
  }
}

/** The folder holding one job's attempts (a watch's checks, or ScriptDraft's dry runs), beside its script. */
export const scriptAttemptsDir = (scriptPath: string, key: string) =>
  path.join(
    path.dirname(scriptPath),
    WATCH_CHECKS_DIRNAME,
    crypto.createHash('sha256').update(key).digest('hex').slice(0, 16),
  )

/** The attempt's copy of the script, which is what runs; its baseline copy is `<that>.state.json`. */
export const stagedScriptPath = (attemptDir: string, scriptPath: string) =>
  path.join(attemptDir, path.basename(scriptPath))

const isRealDir = (dir: string) => {
  try {
    return fs.lstatSync(dir).isDirectory()
  } catch {
    return false
  }
}

/** The kind of a folder Stella made as an attempt folder (a real folder whose marker names it), else null. */
const attemptKind = (dir: string): ScriptAttemptKind | null => {
  if (!isRealDir(dir)) return null
  try {
    const marker = path.join(dir, ATTEMPT_MARKER)
    if (!fs.lstatSync(marker).isFile()) return null
    const value = JSON.parse(fs.readFileSync(marker, 'utf-8')) as Record<string, unknown>
    if (value?.stella !== 'watch-check' || value.id !== path.basename(dir)) return null
    return value.kind === 'draft' ? 'draft' : 'check'
  } catch {
    return null
  }
}

/** Links everything else beside the script into its attempt folder, best effort; a file falls back to a hard link. */
const linkScriptNeighbours = (scriptPath: string, attemptDir: string) => {
  const scriptDir = path.dirname(scriptPath)
  const own = path.basename(scriptPath)
  const skip = new Set([own, scriptBaselinePath(own), WATCH_CHECKS_DIRNAME, ATTEMPT_MARKER])
  let names: string[]
  try {
    names = fs.readdirSync(scriptDir)
  } catch {
    return
  }
  for (const name of names) {
    if (skip.has(name)) continue
    const target = path.join(scriptDir, name)
    const link = path.join(attemptDir, name)
    let isDir = false
    try {
      isDir = fs.statSync(target).isDirectory()
    } catch {
      continue
    }
    try {
      // 'junction' is what Windows allows without extra rights; elsewhere the type is ignored.
      fs.symlinkSync(target, link, isDir ? 'junction' : 'file')
    } catch {
      if (isDir) continue
      try {
        fs.linkSync(target, link)
      } catch {
      }
    }
  }
}

/**
 * Makes an attempt folder for a script: its marker first, then the copy of the script, the links to what is
 * beside it, and the copy of its baseline. Returns the copy to run and the sha256 of the baseline it started
 * from (null: none). Throws when any copy can't be made; the caller removes the folder then.
 */
export const stageScheduleScript = (
  scriptPath: string,
  attemptDir: string,
  kind: ScriptAttemptKind,
): { stagedPath: string; baseline: string | null } => {
  try {
    ensurePrivateDirSync(attemptDir)
    writePrivateFileSync(
      path.join(attemptDir, ATTEMPT_MARKER),
      JSON.stringify({ stella: 'watch-check', id: path.basename(attemptDir), kind }),
    )
    const stagedPath = stagedScriptPath(attemptDir, scriptPath)
    writePrivateFileSync(stagedPath, fs.readFileSync(scriptPath))
    linkScriptNeighbours(scriptPath, attemptDir)
    const baseline = readFileIfPresent(scriptBaselinePath(scriptPath))
    if (baseline) writePrivateFileSync(scriptBaselinePath(stagedPath), baseline)
    return { stagedPath, baseline: baseline ? sha256Hex(baseline) : null }
  } catch (error) {
    try {
      if (!removeScriptAttemptAndEmptyParents(attemptDir)) fs.rmdirSync(attemptDir)
    } catch {
    }
    throw error
  }
}

/**
 * Puts an attempt's baseline copy in place as the script's baseline, but only over the baseline the attempt
 * started from: one that changed meanwhile (a script writing it by a path of its own, an edit) is newer and
 * stays. 'gone' when the attempt folder is no longer there (it was put in place and removed already).
 */
export const promoteStagedBaseline = (
  scriptPath: string,
  attemptDir: string,
  startedFrom: string | null,
): 'promoted' | 'kept-newer' | 'gone' => {
  if (!attemptKind(attemptDir)) return 'gone'
  const baselinePath = scriptBaselinePath(scriptPath)
  const current = readFileIfPresent(baselinePath)
  if ((current ? sha256Hex(current) : null) !== startedFrom) return 'kept-newer'
  const copy = readFileIfPresent(scriptBaselinePath(stagedScriptPath(attemptDir, scriptPath)))
  if (copy) {
    writePrivateFileSync(baselinePath, copy)
  } else {
    // The script removed its baseline.
    fs.rmSync(baselinePath, { force: true })
  }
  return 'promoted'
}

const removeLink = (entry: string) => {
  try {
    fs.unlinkSync(entry)
  } catch (error) {
    // A directory link on Windows (a junction) goes with rmdir, which removes the link and not what it points at.
    if (process.platform !== 'win32') throw error
    fs.rmdirSync(entry)
  }
}

/**
 * Removes an attempt folder, only when it holds the marker naming it. Links in it are removed, never followed;
 * a real folder in it (one its script made) goes whole. Returns false, removing nothing, for any other folder.
 */
export const removeScriptAttempt = (attemptDir: string): boolean => {
  if (!attemptKind(attemptDir)) return false
  const realAttempt = fs.realpathSync(attemptDir)
  for (const name of fs.readdirSync(attemptDir)) {
    if (name === ATTEMPT_MARKER) continue
    const entry = path.join(attemptDir, name)
    const stat = fs.lstatSync(entry)
    if (stat.isDirectory() && fs.realpathSync(entry) === path.join(realAttempt, name)) {
      fs.rmSync(entry, { recursive: true, force: true })
    } else {
      removeLink(entry)
    }
  }
  fs.rmSync(path.join(attemptDir, ATTEMPT_MARKER), { force: true })
  fs.rmdirSync(attemptDir)
  return true
}

const removeIfEmpty = (dir: string): boolean => {
  try {
    if (!isRealDir(dir) || fs.readdirSync(dir).length > 0) return false
    fs.rmdirSync(dir)
    return true
  } catch {
    return false
  }
}

/** A dry run left by a process that stopped is removed once it can no longer be running. */
const STALE_DRAFT_ATTEMPT_MS = 10 * SCRIPT_RUN_TIMEOUT_MS

/**
 * Removes the attempt folders under one `.watch-checks` folder that `keep` doesn't name (as `<job>/<attempt>`),
 * then the job folders this left empty. Only marked attempt folders go: any other file or folder there stays,
 * and so do the folders holding it. A dry run's folder goes only once it is old enough not to be running.
 */
export const sweepScriptAttempts = (checksDir: string, keep: (jobAttempt: string) => boolean) => {
  let jobs: string[]
  try {
    jobs = fs.readdirSync(checksDir)
  } catch {
    return
  }
  const now = Date.now()
  let emptiedAny = false
  for (const job of jobs) {
    const jobDir = path.join(checksDir, job)
    if (!isRealDir(jobDir)) continue
    let attempts: string[] = []
    try {
      attempts = fs.readdirSync(jobDir)
    } catch {
    }
    let removedAny = false
    for (const attempt of attempts) {
      const attemptDir = path.join(jobDir, attempt)
      const kind = attemptKind(attemptDir)
      if (!kind || keep(`${job}/${attempt}`)) continue
      try {
        if (kind === 'draft' && now - fs.statSync(path.join(attemptDir, ATTEMPT_MARKER)).mtimeMs < STALE_DRAFT_ATTEMPT_MS) {
          continue
        }
        removedAny = removeScriptAttempt(attemptDir) || removedAny
      } catch (error) {
        console.warn('[schedule-scripts] could not remove an attempt folder', attemptDir, error)
      }
    }
    if (removedAny) emptiedAny = removeIfEmpty(jobDir) || emptiedAny
  }
  if (emptiedAny) removeIfEmpty(checksDir)
}

/** Removes every marked attempt folder of one job, then its job folder (and `.watch-checks`) if that left it empty. */
export const removeScriptAttempts = (jobAttemptsDir: string) => {
  const checksDir = path.dirname(jobAttemptsDir)
  const job = path.basename(jobAttemptsDir)
  let attempts: string[] = []
  try {
    attempts = fs.readdirSync(jobAttemptsDir)
  } catch {
    return
  }
  let removedAny = false
  for (const attempt of attempts) {
    try {
      removedAny = removeScriptAttempt(path.join(checksDir, job, attempt)) || removedAny
    } catch (error) {
      console.warn('[schedule-scripts] could not remove an attempt folder', attempt, error)
    }
  }
  if (removedAny && removeIfEmpty(jobAttemptsDir)) removeIfEmpty(checksDir)
}

/** Removes one attempt folder (when marked), then its job folder and `.watch-checks` if that left them empty. */
export const removeScriptAttemptAndEmptyParents = (attemptDir: string): boolean => {
  if (!removeScriptAttempt(attemptDir)) return false
  const jobDir = path.dirname(attemptDir)
  if (removeIfEmpty(jobDir)) removeIfEmpty(path.dirname(jobDir))
  return true
}

export const SCRIPT_CAPTURE_BYTES = 16 * 1024

export type ScriptRunResult = {
  exitCode: number
  stdout: string
  stderr: string
  durationMs: number
  timedOut: boolean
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
    /** Defaults to the script's folder. A watch's check runs a copy of its script with the original's folder. */
    cwd?: string
  },
): Promise<ScriptRunResult> =>
  new Promise((resolve) => {
    const startedAt = Date.now()
    const bunExecutable = process.env.STELLA_BUN_PATH?.trim() || 'bun'
    const child = spawn(bunExecutable, ['run', scriptPath], {
      cwd: options?.cwd ?? path.dirname(scriptPath),
      env: {
        ...process.env,
        ...(options?.env ?? {}),
        STELLA_SCHEDULE_SCRIPT_PATH: scriptPath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let stdout = ''
    let stderr = ''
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
        stderr: truncateOutput(
          tail.kind === 'error' && tail.message
            ? `${stderr}\n[spawn error: ${tail.message}]`
            : stderr,
        ),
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
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8')
      if (stderr.length > SCRIPT_CAPTURE_BYTES * 2) {
        stderr = stderr.slice(0, SCRIPT_CAPTURE_BYTES * 2)
      }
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
