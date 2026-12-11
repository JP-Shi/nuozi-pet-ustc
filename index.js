// Host half of the 糯籽 (Nuozi) desktop pet for DeepSeek Harness.
//
// Responsibilities:
//   1. Observe DSH working state (agents running, command errors, request
//      failures, approvals/questions waiting, user activity).
//   2. Publish a tiny JSON snapshot over an exact HTTP route that the Client
//      half polls.
//   3. Serve the sprite atlas and easter-egg frames as immutable assets.
//
// The Client half (client.js) owns rendering and the action-state semantics:
// idle when nothing happens, 握草 on errors/offline, and a hidden idle
// easter egg (its content is a surprise — keep it out of docs and labels).

import { spawn } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'

export const inject = ['webServer']

export const Config = z.object({
  scale: z.any(),
  dadChance: z.any(),
  dadCheckIntervalMs: z.any(),
  errorHoldMs: z.any(),
  mode: z.union([z.const('dsh'), z.const('desktop')]).default('dsh').volatile(),
})

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url))
const ASSET_DIR = join(PLUGIN_DIR, 'assets')
const STATE_PATH = '/nuozi-pet/state'
const MODE_PATH = '/nuozi-pet/mode'
const ASSETS_PREFIX = '/nuozi-pet/assets'

const ASSET_FILES = new Set([
  'atlas.png',
  'grass.png',
  'dad-0.png', 'dad-1.png', 'dad-2.png', 'dad-3.png', 'dad-4.png', 'dad-5.png',
])

const MIME = { '.png': 'image/png' }

/** Tools whose failure counts as “命令执行有 error” (command execution error). */
const COMMAND_TOOLS = new Set([
  'bash', 'pwsh', 'run_code',
  'terminal_open', 'terminal_read', 'terminal_signal', 'terminal_close',
  'job_output', 'job_kill',
])

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

export const normalizeMode = (value) => value === 'desktop' ? 'desktop' : 'dsh'

export const modeFromConfig = (config) => {
  const value = config?.mode
  return normalizeMode(value && typeof value.get === 'function' ? value.get() : value)
}

/** Resolve the optional Electron runtime without importing it into the host. */
export async function findElectron(pluginDir = PLUGIN_DIR) {
  const override = process.env.NUOZI_ELECTRON_PATH
  if (override) {
    await access(override)
    return override
  }
  const root = join(pluginDir, 'node_modules', 'electron')
  const candidates = []
  try {
    const pointer = (await readFile(join(root, 'path.txt'), 'utf8')).trim()
    if (pointer) candidates.push(resolve(root, pointer), resolve(root, 'dist', pointer), resolve(root, 'dist', basename(pointer)))
  } catch {
    // The pointer is absent in some packaged layouts; try the usual dist path.
  }
  candidates.push(join(root, 'dist', process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron'))
  for (const candidate of candidates) {
    try {
      await access(candidate)
      return candidate
    } catch {
      // Try the next supported layout.
    }
  }
  throw new Error('electron-not-installed')
}

const readJsonBody = async (request) => {
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > 65536) throw new Error('request body too large')
  }
  return JSON.parse(body || '{}')
}

export function apply(ctx, config = {}) {
  const cfg = {
    scale: clamp(Number(config.scale ?? 0.55) || 0.55, 0.3, 1.2),
    dadChance: clamp(Number(config.dadChance ?? 0.15) || 0, 0, 1),
    dadCheckIntervalMs: clamp(Number(config.dadCheckIntervalMs ?? 30000) || 30000, 8000, 600000),
    errorHoldMs: clamp(Number(config.errorHoldMs ?? 3200) || 3200, 800, 20000),
  }

  // ---- desktop carrier lifecycle -----------------------------------------

  let desiredMode = modeFromConfig(config)
  let carrier = null
  let carrierQueue = Promise.resolve()
  let disposed = false
  let desktopError = null

  // ---- pet work-state machine -------------------------------------------

  /** Running agents by object identity. */
  const runningAgents = new Set()
  /** Sessions reported running through api-session/status. */
  const runningSessions = new Set()
  /** Currently open approval / user-question requests. */
  const waitingOpen = new Set()
  let lastError = null // { kind, at, detail }
  let lastUserAt = null
  let rev = 0

  const touch = () => { rev += 1 }

  const startCarrier = async () => {
    if (carrier) return
    let executable
    try {
      executable = await findElectron()
    } catch {
      desktopError = 'electron-not-installed'
      touch()
      return
    }
    if (disposed || desiredMode !== 'desktop') return
    let origin
    try {
      origin = ctx.webServer.getOrigin()
    } catch {
      desktopError = 'host-origin-unavailable'
      touch()
      return
    }
    const env = {
      ...process.env,
      NUOZI_DSH_BASE: origin,
      NUOZI_MODE_CONTROL: '1',
      NUOZI_DEBUG_LOG: process.env.NUOZI_DEBUG_LOG || join(tmpdir(), 'nuozi-desktop-pet.log'),
    }
    delete env.ELECTRON_RUN_AS_NODE
    try {
      const child = spawn(executable, [join(PLUGIN_DIR, 'desktop', 'main.js')], {
        cwd: PLUGIN_DIR,
        env,
        stdio: 'ignore',
        windowsHide: true,
      })
      carrier = child
      desktopError = null
      touch()
      child.once('error', (error) => {
        if (carrier === child) carrier = null
        desktopError = `desktop-spawn-failed: ${error.message}`
        touch()
      })
      child.once('exit', (code, signal) => {
        if (carrier === child) carrier = null
        if (!disposed && desiredMode === 'desktop') desktopError = `desktop-exited: ${code ?? signal}`
        touch()
      })
    } catch (error) {
      desktopError = `desktop-spawn-failed: ${error.message}`
      touch()
    }
  }

  const stopCarrier = async () => {
    const child = carrier
    if (!child) return
    carrier = null
    desktopError = null
    touch()
    if (child.exitCode !== null || child.signalCode !== null) return
    await new Promise((resolveExit) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolveExit()
      }
      const timer = setTimeout(finish, 3000)
      child.once('exit', finish)
      try {
        child.kill()
      } catch {
        finish()
      }
    })
  }

  const reconcileCarrier = () => {
    carrierQueue = carrierQueue.then(async () => {
      if (disposed) return
      if (desiredMode === 'desktop') await startCarrier()
      else await stopCarrier()
    }).catch((error) => {
      desktopError = `desktop-lifecycle-failed: ${error.message}`
      touch()
    })
    return carrierQueue
  }

  ctx.on('loader/volatile-update', (paths) => {
    if (!paths.some((path) => path[0] === 'mode')) return
    desiredMode = modeFromConfig(config)
    touch()
    void reconcileCarrier()
  })

  ctx.effect(() => () => {
    disposed = true
    desiredMode = 'dsh'
    void stopCarrier()
  }, 'nuozi-pet: desktop carrier lifecycle')

  const pulseError = (kind, detail) => {
    const text = typeof detail === 'string' ? detail.slice(0, 160) : ''
    lastError = { kind, at: Date.now(), detail: text }
    touch()
  }

  const isWorking = () => runningAgents.size > 0 || runningSessions.size > 0

  const snapshot = () => ({
    rev,
    now: Date.now(),
    working: isWorking(),
    waiting: waitingOpen.size > 0,
    error: lastError,
    userAt: lastUserAt,
    cfg: {
      ...cfg,
      mode: desiredMode,
      desktopReady: !!carrier && !carrier.killed && carrier.exitCode === null,
      desktopError,
    },
  })

  // Agent lifecycle: idle ⇄ running.
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'running') runningAgents.add(agent)
    else runningAgents.delete(agent)
    touch()
  })
  ctx.on('agent/disposed', ({ agent }) => {
    runningAgents.delete(agent)
    touch()
  })

  // Session-level running mirror (also covers protocol drivers).
  ctx.on('api-session/status', (sessionId, running) => {
    if (running) runningSessions.add(sessionId)
    else runningSessions.delete(sessionId)
    touch()
  })
  ctx.on('api-session/removed', (sessionId) => {
    runningSessions.delete(sessionId)
    touch()
  })

  // Command execution errors: isError results from command tools, or a
  // trailing non-zero “[exit code: N]” marker in their text output.
  ctx.on('tools/result', (exec, result) => {
    const name = typeof exec?.name === 'string' ? exec.name : ''
    if (!COMMAND_TOOLS.has(name)) return
    if (result && result.isError === true) {
      const block = (result.content ?? []).find?.((b) => b && b.type === 'text')
      pulseError('tool', block?.text ?? `tool ${name} failed`)
      return
    }
    const text = (result?.content ?? [])
      .filter?.((b) => b && b.type === 'text')
      .map?.((b) => b.text)
      .join('\n') ?? ''
    const match = /\[exit code:\s*(\d+)\]\s*$/u.exec(String(text).trimEnd())
    if (match && Number(match[1]) !== 0) pulseError('tool', `exit code ${match[1]}`)
  })

  // Model request failures — this is where 断网 (network loss) shows up.
  ctx.on('agent/request-error', ({ failure }) => {
    const detail = failure?.message ?? failure?.error?.message ?? (typeof failure === 'string' ? failure : 'request failed')
    pulseError('network', String(detail))
  })

  // A step or whole turn errored.
  ctx.on('agent/error', ({ error }) => {
    pulseError('agent', error?.message ?? 'turn error')
  })

  // Agent failed outside a durable turn position.
  ctx.on('api-session/error', (_sessionId, message) => {
    pulseError('session', message)
  })

  // Waiting: approvals and structured user questions hold the pet in its
  // “waiting” pose. Pass-through waterfall listeners — semantics unchanged.
  ctx.on('approval/request', async (_req, next) => {
    const key = `approval:${_req?.id ?? waitingOpen.size}`
    waitingOpen.add(key)
    touch()
    try {
      return await next()
    } finally {
      waitingOpen.delete(key)
      touch()
    }
  })
  ctx.on('user-questions/request', async (_req, next) => {
    const key = `question:${_req?.id ?? waitingOpen.size}`
    waitingOpen.add(key)
    touch()
    try {
      return await next()
    } finally {
      waitingOpen.delete(key)
      touch()
    }
  })

  // One user-authored durable message → greeting wave on the pet.
  ctx.on('api-session/activity', () => {
    lastUserAt = Date.now()
    touch()
  })

  // ---- HTTP surface ------------------------------------------------------

  const serveJson = (response, body, status = 200) => {
    response.statusCode = status
    response.setHeader('content-type', 'application/json; charset=utf-8')
    response.setHeader('cache-control', 'no-store')
    response.end(JSON.stringify(body))
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: STATE_PATH,
    handler(request, response) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.statusCode = 405
        response.end()
        return
      }
      serveJson(response, snapshot())
    },
  }), 'nuozi-pet: state route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: MODE_PATH,
    async handler(request, response) {
      if (request.method !== 'POST') {
        response.statusCode = 405
        response.end()
        return
      }
      let body
      try {
        body = await readJsonBody(request)
      } catch {
        serveJson(response, { ok: false, error: 'invalid-json' }, 400)
        return
      }
      if (body.mode !== 'dsh' && body.mode !== 'desktop') {
        serveJson(response, { ok: false, error: 'invalid-mode' }, 400)
        return
      }
      const settings = typeof ctx.get === 'function' ? ctx.get('settings') : undefined
      if (!settings) {
        serveJson(response, { ok: false, error: 'settings-unavailable' }, 503)
        return
      }
      try {
        const descriptor = settings.describe().find((item) => item.ns === 'nuozi-pet')
        await settings.update('nuozi-pet', { mode: body.mode }, descriptor?.revision)
        desiredMode = body.mode
        touch()
        if (body.mode === 'desktop') void reconcileCarrier()
        serveJson(response, { ok: true, mode: body.mode })
      } catch (error) {
        serveJson(response, { ok: false, error: error?.message ?? 'mode-update-failed' }, 500)
      }
    },
  }), 'nuozi-pet: mode route')

  const assetCache = new Map() // name → { body: Buffer, etag: string }

  const loadAsset = async (name) => {
    const hit = assetCache.get(name)
    if (hit) return hit
    const body = await readFile(join(ASSET_DIR, name))
    const entry = { body, etag: `"${name}-${body.length}-${body.length.toString(36)}"` }
    assetCache.set(name, entry)
    return entry
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ASSETS_PREFIX,
    async handler(request, response) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.statusCode = 405
        response.end()
        return
      }
      // Only whitelisted basenames resolve; anything else 404s (no traversal).
      const relative = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
        .slice(ASSETS_PREFIX.length).replace(/^[\\/]+/u, '')
      const name = normalize(relative).split(sep).pop()
      if (!ASSET_FILES.has(name)) {
        response.statusCode = 404
        response.end()
        return
      }
      try {
        const { body, etag } = await loadAsset(name)
        if (request.headers['if-none-match'] === etag) {
          response.statusCode = 304
          response.end()
          return
        }
        response.statusCode = 200
        response.setHeader('content-type', MIME['.png'])
        response.setHeader('cache-control', 'public, max-age=31536000, immutable')
        response.setHeader('etag', etag)
        response.end(request.method === 'HEAD' ? undefined : body)
      } catch {
        response.statusCode = 404
        response.end()
      }
    },
  }), 'nuozi-pet: assets route')

  void reconcileCarrier()
}
