import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { runErrorCauseLine } from '@stella/contracts/schedule-format'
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
 * `<scripts folder>/.watch-checks/<job>/<attempt>/` that mirrors the scripts folder down to the script: a copy of
 * the script at the same relative path (`<attempt>/tasks/poll.ts`) with a copy of its baseline beside it, and at
 * every level from the top down to the script's folder, everything else there (files and folders) linked in. The
 * copy is what runs, so whichever way it finds its state file (STELLA_SCHEDULE_SCRIPT_PATH, import.meta.path,
 * __filename) it writes the attempt's copy, and a script that outlives its host can never write the real
 * baseline. Through the mirror it finds what the original would by any relative path inside the scripts folder
 * (`./x.ts`, `./sub/x.ts`, `../lib/x.ts`), and being under the scripts folder it resolves packages
 * (node_modules, package.json, tsconfig) through the same folders. A script outside the scripts folder is
 * mirrored from its own folder instead.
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

/** The folder an attempt mirrors: the scripts folder holding the script, else the script's own folder. */
const scriptAnchor = (scriptPath: string, scriptsRoot: string) => {
  const rel = path.relative(path.resolve(scriptsRoot), path.resolve(scriptPath))
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel)
    ? path.resolve(scriptsRoot)
    : path.dirname(path.resolve(scriptPath))
}

/** The folder holding one job's attempts (a watch's checks, or ScriptDraft's dry runs). */
export const scriptAttemptsDir = (scriptPath: string, scriptsRoot: string, key: string) =>
  path.join(
    scriptAnchor(scriptPath, scriptsRoot),
    WATCH_CHECKS_DIRNAME,
    crypto.createHash('sha256').update(key).digest('hex').slice(0, 16),
  )

/** The attempt's copy of the script, which is what runs; its baseline copy is `<that>.state.json`. */
export const stagedScriptPath = (attemptDir: string, scriptPath: string, scriptsRoot: string) =>
  path.join(attemptDir, path.relative(scriptAnchor(scriptPath, scriptsRoot), path.resolve(scriptPath)))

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

const ORPHANED_DIRNAME = '.orphaned'

/**
 * Links what is in one folder of the mirror into the attempt's copy of it, but for the names in `skip`; best
 * effort, a file falls back to a hard link.
 */
const linkFolderEntries = (sourceDir: string, mirrorDir: string, skip: Set<string>) => {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(sourceDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const name = entry.name
    if (
      skip.has(name) ||
      name === WATCH_CHECKS_DIRNAME ||
      name === ATTEMPT_MARKER ||
      name === ORPHANED_DIRNAME
    ) {
      continue
    }
    const target = path.join(sourceDir, name)
    const link = path.join(mirrorDir, name)
    let isDir = false
    if (entry.isDirectory()) {
      isDir = true
    } else if (entry.isSymbolicLink()) {
      try {
        isDir = fs.statSync(target).isDirectory()
      } catch {
        continue
      }
    } else if (!entry.isFile()) {
      try {
        isDir = fs.statSync(target).isDirectory()
      } catch {
        continue
      }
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
 * Builds the mirror from the anchor down to the script's folder: each folder on the way is a real folder in the
 * attempt, and everything else at each level is linked in.
 */
const linkScriptNeighbours = (scriptPath: string, anchor: string, attemptDir: string) => {
  const parts = path.relative(anchor, path.dirname(path.resolve(scriptPath))).split(path.sep).filter(Boolean)
  for (let depth = 0; depth <= parts.length; depth++) {
    const sourceDir = path.join(anchor, ...parts.slice(0, depth))
    const mirrorDir = path.join(attemptDir, ...parts.slice(0, depth))
    if (depth < parts.length) {
      linkFolderEntries(sourceDir, mirrorDir, new Set([parts[depth]]))
    } else {
      const own = path.basename(scriptPath)
      linkFolderEntries(sourceDir, mirrorDir, new Set([own, scriptBaselinePath(own)]))
    }
  }
}

const writeEphemeralPrivateFileSync = (filePath: string, content: string | Uint8Array) => {
  const dir = path.dirname(filePath)
  if (!isRealDir(dir)) ensurePrivateDirSync(dir)
  fs.writeFileSync(filePath, content, { mode: 0o600 })
}

/**
 * Makes an attempt folder for a script: its marker first, then the copy of the script (at its path relative to
 * the anchor), the links around it, and the copy of its baseline. Returns the copy to run and the sha256 of the baseline it started
 * from (null: none). Throws when any copy can't be made; the caller removes the folder then.
 */
export const stageScheduleScript = (
  scriptPath: string,
  scriptsRoot: string,
  attemptDir: string,
  kind: ScriptAttemptKind,
): { stagedPath: string; baseline: string | null } => {
  try {
    ensurePrivateDirSync(attemptDir)
    // Attempt folders are ephemeral and only become durable once promoted via writePrivateFileSync,
    // so writing directly into the 0700 attempt folder avoids 6 unnecessary fsyncs per check.
    writeEphemeralPrivateFileSync(
      path.join(attemptDir, ATTEMPT_MARKER),
      JSON.stringify({ stella: 'watch-check', id: path.basename(attemptDir), kind }),
    )
    const stagedPath = stagedScriptPath(attemptDir, scriptPath, scriptsRoot)
    writeEphemeralPrivateFileSync(stagedPath, fs.readFileSync(scriptPath))
    linkScriptNeighbours(scriptPath, scriptAnchor(scriptPath, scriptsRoot), attemptDir)
    const baseline = readFileIfPresent(scriptBaselinePath(scriptPath))
    if (baseline) writeEphemeralPrivateFileSync(scriptBaselinePath(stagedPath), baseline)
    return { stagedPath, baseline: baseline ? sha256Hex(baseline) : null }
  } catch (error) {
    try {
      if (!removeScriptAttemptAndEmptyParents(attemptDir)) fs.rmdirSync(attemptDir)
    } catch {
    }
    throw error
  }
}

const fsyncPathBestEffort = (targetPath: string, isDir: boolean) => {
  if (isDir && process.platform === 'win32') return
  let fd: number | undefined
  try {
    try {
      fd = fs.openSync(targetPath, isDir ? 'r' : 'r+')
    } catch (openErr) {
      const code = (openErr as NodeJS.ErrnoException)?.code
      if (!isDir && (code === 'EACCES' || code === 'EROFS' || code === 'EPERM')) {
        fd = fs.openSync(targetPath, 'r')
      } else {
        throw openErr
      }
    }
    fs.fsyncSync(fd)
  } catch (error) {
    if (!isDir) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') throw error
    }
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
      }
    }
  }
}

/**
 * Makes a staged attempt's marker, changed baseline copy, and parent directory chain durable on disk
 * before the scheduler persists `committed: true`. Unchanged checks skip this completely so staging
 * stays zero-fsync in the common case while power loss after `committed` can never lose the marker
 * or changed baseline bytes.
 */
export const fsyncStagedAttempt = (
  scriptPath: string,
  scriptsRoot: string,
  attemptDir: string,
) => {
  const markerPath = path.join(attemptDir, ATTEMPT_MARKER)
  fsyncPathBestEffort(markerPath, false)
  const stagedBaseline = scriptBaselinePath(stagedScriptPath(attemptDir, scriptPath, scriptsRoot))
  fsyncPathBestEffort(stagedBaseline, false)

  // Sync the directory chain from the staged baseline's folder up through `.watch-checks`.
  const resolvedAttempt = path.resolve(attemptDir)
  const checksDir = path.dirname(path.dirname(resolvedAttempt))
  let dir = path.resolve(path.dirname(stagedBaseline))
  const visited = new Set<string>()
  while (!visited.has(dir)) {
    visited.add(dir)
    fsyncPathBestEffort(dir, true)
    if (dir === checksDir) break
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  if (!visited.has(checksDir)) {
    fsyncPathBestEffort(checksDir, true)
  }
}

/**
 * Returns true when the attempt's staged baseline copy has the exact same content (or absence)
 * as `startedFrom`, meaning there is no baseline change to promote to disk.
 */
export const stagedBaselineUnchanged = (
  scriptPath: string,
  scriptsRoot: string,
  attemptDir: string,
  startedFrom: string | null,
): boolean => {
  const copy = readFileIfPresent(scriptBaselinePath(stagedScriptPath(attemptDir, scriptPath, scriptsRoot)))
  return (copy ? sha256Hex(copy) : null) === startedFrom
}

/**
 * Puts an attempt's baseline copy in place as the script's baseline, but only over the baseline the attempt
 * started from: one that changed meanwhile (a script writing it by a path of its own, an edit) is newer and
 * stays. 'gone' when the attempt folder is no longer there (it was put in place and removed already).
 */
export const promoteStagedBaseline = (
  scriptPath: string,
  scriptsRoot: string,
  attemptDir: string,
  startedFrom: string | null,
): 'promoted' | 'kept-newer' | 'gone' => {
  if (!attemptKind(attemptDir)) return 'gone'
  const baselinePath = scriptBaselinePath(scriptPath)
  const current = readFileIfPresent(baselinePath)
  if ((current ? sha256Hex(current) : null) !== startedFrom) return 'kept-newer'
  const copy = readFileIfPresent(scriptBaselinePath(stagedScriptPath(attemptDir, scriptPath, scriptsRoot)))
  if (copy) {
    if (current && current.equals(copy)) return 'promoted'
    writePrivateFileSync(baselinePath, copy)
  } else if (current) {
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
  let realAttempt: string | null = null
  for (const dirent of fs.readdirSync(attemptDir, { withFileTypes: true })) {
    const name = dirent.name
    if (name === ATTEMPT_MARKER) continue
    const entry = path.join(attemptDir, name)
    if (dirent.isSymbolicLink() || dirent.isFile()) {
      removeLink(entry)
    } else if (dirent.isDirectory()) {
      realAttempt ??= fs.realpathSync(attemptDir)
      if (fs.realpathSync(entry) === path.join(realAttempt, name)) {
        fs.rmSync(entry, { recursive: true, force: true })
      } else {
        removeLink(entry)
      }
    } else {
      const stat = fs.lstatSync(entry)
      if (stat.isDirectory()) {
        realAttempt ??= fs.realpathSync(attemptDir)
        if (fs.realpathSync(entry) === path.join(realAttempt, name)) {
          fs.rmSync(entry, { recursive: true, force: true })
          continue
        }
      }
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
  /** It never started (the interpreter could not be spawned). */
  spawnFailed?: true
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
    /** Defaults to the script's folder. A watch's check runs a copy of its script with the original's folder. */
    cwd?: string
    /** Only what a program needs to start (PATH, home, temp, locale), none of Stella's own environment. */
    bareEnv?: boolean
  },
): Promise<ScriptRunResult> =>
  new Promise((resolve) => {
    const startedAt = Date.now()
    const bunExecutable = process.env.STELLA_BUN_PATH?.trim() || 'bun'
    const child = spawn(bunExecutable, ['run', scriptPath], {
      cwd: options?.cwd ?? path.dirname(scriptPath),
      env: {
        ...(options?.bareEnv ? bareEnvironment() : process.env),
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
        ...(tail.kind === 'error' ? { spawnFailed: true as const } : {}),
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

const BARE_ENV_KEYS = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'windir', 'LANG', 'LC_ALL', 'TZ', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy']

const bareEnvironment = (): NodeJS.ProcessEnv =>
  Object.fromEntries(BARE_ENV_KEYS.flatMap((key) => (process.env[key] !== undefined ? [[key, process.env[key]]] : [])))

/**
 * A cloud watch's check (an ES module, `export default async function check({ state, event })`) as a script this
 * computer runs the way it runs its own watches: the module goes in as text and loads from a data: URL, its state is
 * the baseline beside the script (`<script>.state.json`), the event comes from STELLA_EVENT_FILE or STELLA_EVENT, and
 * what it found is printed. Used for a signed-out computer's "either" watch and for a check the cloud hands over.
 */
export const moduleCheckScript = (source: string): string => `// Made by Stella: runs a cloud watch's check on this computer.
import fs from "node:fs";
const SOURCE = ${JSON.stringify(source)};
// What the check logs is not what it found: only its returned finding goes to stdout.
console.log = console.info = console.debug = console.warn = (...args) => console.error(...args);
const self = process.env.STELLA_SCHEDULE_SCRIPT_PATH || import.meta.path;
const statePath = \`\${self}.state.json\`;
const check = (await import("data:text/javascript;base64," + Buffer.from(SOURCE, "utf8").toString("base64"))).default;
if (typeof check !== "function") throw new Error("The watch script must export a default function.");
let state = null;
try { state = JSON.parse(fs.readFileSync(statePath, "utf8")); } catch {}
const eventFile = process.env.STELLA_EVENT_FILE;
const eventText = eventFile ? fs.readFileSync(eventFile, "utf8") : process.env.STELLA_EVENT;
const event = eventText ? JSON.parse(eventText) : undefined;
const out = (await check({ state, ...(event !== undefined ? { event } : {}) })) ?? {};
if ("state" in out) fs.writeFileSync(statePath, JSON.stringify(out.state ?? null));
const found = typeof out.found === "string" ? out.found.trim() : "";
if (found) process.stdout.write(found);
`

/** Writes an "either" watch's module as a watch script in the scripts folder, for a computer that keeps it alone. */
export const writeModuleCheckScript = (scriptsDir: string, name: string, source: string): string => {
  ensurePrivateDirSync(scriptsDir)
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 40) || 'watch'
  const scriptPath = path.join(scriptsDir, `either-${slug}-${crypto.randomBytes(4).toString('hex')}.ts`)
  writePrivateFileSync(scriptPath, moduleCheckScript(source))
  return scriptPath
}

/** As a cloud check: the state it keeps (WATCH_STATE_MAX_BYTES) and the finding it hands over. */
const MODULE_STATE_MAX_BYTES = 64_000
const MODULE_FOUND_MAX_CHARS = 4_000

export type ModuleCheckAnswer =
  | { ok: true; found: string; stateJson: string | null }
  | { ok: false; error: string; notRun?: true }

/**
 * One check the cloud handed this computer: run in a folder of its own with its state and event beside it, and
 * none of Stella's environment. `notRun` when it never started (no Bun), so the cloud runs it instead.
 */
export const runModuleCheck = async (
  input: { script: string; stateJson: string | null; event?: unknown },
  tmpRoot: string,
): Promise<ModuleCheckAnswer> => {
  let dir: string
  let scriptPath: string
  let eventPath: string
  try {
    ensurePrivateDirSync(tmpRoot)
    dir = fs.mkdtempSync(path.join(tmpRoot, 'check-'))
    scriptPath = path.join(dir, 'check.ts')
    eventPath = path.join(dir, 'event.json')
    writePrivateFileSync(scriptPath, moduleCheckScript(input.script))
    if (input.stateJson !== null) writePrivateFileSync(scriptBaselinePath(scriptPath), input.stateJson)
    if (input.event !== undefined) writePrivateFileSync(eventPath, JSON.stringify(input.event))
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), notRun: true }
  }
  try {
    const run = await runScheduleScript(scriptPath, {
      cwd: dir,
      bareEnv: true,
      ...(input.event !== undefined ? { env: { STELLA_EVENT_FILE: eventPath } } : {}),
    })
    if (run.spawnFailed) return { ok: false, error: run.stderr.trim(), notRun: true }
    if (run.timedOut) return { ok: false, error: `The check took longer than ${SCRIPT_RUN_TIMEOUT_MS / 1000}s.` }
    if (run.exitCode !== 0) return { ok: false, error: run.stderr.trim() || `The check exited with code ${run.exitCode}.` }
    const state = readFileIfPresent(scriptBaselinePath(scriptPath))
    if (state && state.byteLength > MODULE_STATE_MAX_BYTES) {
      return { ok: false, error: `The check's state is larger than ${MODULE_STATE_MAX_BYTES} bytes; keep only what the next check compares against.` }
    }
    const found = run.stdout.trim()
    return {
      ok: true,
      found: found.length > MODULE_FOUND_MAX_CHARS ? `${found.slice(0, MODULE_FOUND_MAX_CHARS - 1)}…` : found,
      stateJson: state ? state.toString('utf-8') : null,
    }
  } catch (error) {
    // It ran: whatever broke after that is its failure, never a reason to run it again elsewhere.
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
    }
  }
}
