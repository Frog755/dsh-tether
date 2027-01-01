import { createRemoteHost, registerRemoteStream, remotePeer } from './remote/host.js'
import { createServer } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto'
import { execFile as execFileCb } from 'node:child_process'
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual, promisify } from 'node:util'
import { homedir, networkInterfaces } from 'node:os'
import { isIP } from 'node:net'
import { dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from 'node:path'

const execFile = promisify(execFileCb)
const MAX_FILE_READ_BYTES = 512 * 1024
const MAX_GIT_DIFF_CHARS = 200_000
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_ROUTE_PREFIX,
  PairingAttemptLimiter,
  PairingRegistry,
  createInputQueue,
  isPrivateRemoteAddress,
  isSecureRequest,
  isSlashCommand,
  newPairingCode,
  parseBearer,
  readJsonBody,
  routeFor,
  safeTerminalId,
  sendJson,
  sendText,
  sessionAddress,
  singleTextOf,
  startSseHeartbeat,
  tokenHash,
  writeSseEvent,
} from './core.js'
import { renderQrSvg } from './qrcode-svg.js'
import { renderTetherWebUiHtml } from './web-ui.js'
import { createPhoneMcpGateway } from './phone-mcp.js'
import { readGitDiff, BRANCH_ARGS, STATUS_ARGS, parseBranches, parseGitStatusPorcelain } from './services/git.js'
import { createRequestCache, mapLimit, saveSessionLimit } from './services/operations.js'

const RECORD_KEY_SCOPE = ['dsh', 'native', 'bridge'].join('-')
const RECORD_KEY_ID = 'pairing'
const DEFAULT_PEPPER_REF = 'DSH_NATIVE_BRIDGE_PAIRING_PEPPER'
const MAX_BODY_BYTES = 12 * 1024 * 1024
const MAX_CONFIG_BYTES = 16 * 1024
const MAX_STREAM_FRAME_BYTES = 2 * 1024 * 1024
const MAX_TERMINAL_INPUT_BYTES = 64 * 1024
const DEFAULT_SSE_DRAIN_TIMEOUT_MS = 5000

export const inject = ['commands', 'credentials', 'sessionController', 'userQuestions', 'webServer']

export const Config = z.object({
  instanceId: z.string().default('').description('Stable, per-profile identifier. Empty creates one on first start.'),
  listenHost: z.string().default('127.0.0.1').description('One exact local IPv4/IPv6 address; use the EasyTier virtual IP for the phone-facing bridge.'),
  extraListenHosts: z.array(z.string()).default([]).description('Optional additional private/overlay host IPs (e.g. EasyTier virtual IP) to bind on the same port.'),
  listenPort: z.number().default(39841).description('Dedicated mobile bridge port; configure a different port in every DSH profile.'),
  tlsCertFile: z.string().default('').description('PEM certificate chain file required when listenHost is not loopback.'),
  tlsKeyFile: z.string().default('').description('PEM private key file required when listenHost is not loopback; the key is never sent to the app.'),
  tunnelUrlFile: z.string().default('').description('Optional file path containing a live public HTTPS tunnel URL (e.g. Cloudflare Quick Tunnel).'),
  relayUrl: z.string().default('').description('Optional static HTTPS URL for a self-hosted reverse relay (e.g. GCE nginx relay).'),
  relayUrlFile: z.string().default('').description('Optional file path containing a live self-hosted HTTPS relay URL.'),
  pairingCode: z.string().default('').description('Optional eight-digit initial code. Empty generates a code retrievable on loopback.'),
  pairingPepperRef: z.string().default(DEFAULT_PEPPER_REF).description('32-byte hex secret in the process environment. Fresh loopback installs can manage the default secret in a separate private file.'),
  routePrefix: z.string().default(DEFAULT_ROUTE_PREFIX).description('HTTP API prefix; also used for the loopback code route on the DSH web server.'),
  pairingCodeTtlMs: z.number().default(300_000).description('Lifetime of the current one-use pairing code.'),
  mobileInteractionTimeoutMs: z.number().default(60_000).description('Time before unanswered mobile interactions return to desktop.'),
})

function remoteStatus(code) {
  const normalized = String(code).toLowerCase()
  if (normalized === 'gateway/internal') return 503
  if (normalized === 'gateway/cancelled') return 408
  if (['bad_answer', 'bad_intent', 'bad_timeout', 'empty_questions'].includes(normalized)
    || /invalid|bad-request|attachment-invalid/.test(normalized)) return 400
  if (/not-found$/.test(normalized)) return 404
  if (['reply_queued', 'caller_not_live', 'delegated_caller'].includes(normalized)
    || /conflict|busy|writer-held|steer-unavailable|migration-required|fork-unavailable|observation-ended/.test(normalized)) return 409
  if (/timeout/.test(normalized)) return 408
  return 500
}

function errorResponse(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  const mapped = error?.isDSHRemoteError === true || ['BAD_ANSWER', 'BAD_INTENT', 'BAD_TIMEOUT', 'EMPTY_QUESTIONS', 'REPLY_QUEUED', 'CALLER_NOT_LIVE', 'DELEGATED_CALLER'].includes(code)
  const status = Number.isInteger(error?.statusCode) ? error.statusCode : mapped ? remoteStatus(code) : 500
  return { status, message: status >= 500 ? 'internal bridge error' : String(error?.message || 'request failed') }
}

function requestRemoteAddress(req) {
  return req.socket?.remoteAddress || ''
}

function isLoopbackAddress(address) {
  const host = typeof address === 'string' ? address.toLowerCase() : ''
  return host === '::1' || host === '0:0:0:0:0:0:0:1' || /^127(?:\.\d{1,3}){3}$/.test(host)
    || host.startsWith('::ffff:127.')
}

export function isLoopbackRequest(req) {
  return isLoopbackAddress(requestRemoteAddress(req))
}

function isHostInterface(address) {
  if (isLoopbackAddress(address)) return true
  for (const rows of Object.values(networkInterfaces())) {
    for (const row of rows || []) if (row.address === address) return true
  }
  return false
}

function sendError(res, status, code, message) {
  return sendJson(res, status, { ok: false, error: { code, message } })
}

function safeSessionId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value) ? value : ''
}

function safeCallId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value) ? value : ''
}

function getTerminalController(ctx, res) {
  const controller = typeof ctx.get === 'function' ? ctx.get('terminalController') : ctx.terminalController
  if (!controller) {
    sendError(res, 503, 'terminal-unavailable', 'terminal service is unavailable')
    return null
  }
  return controller
}

function getOptionalService(ctx, name) {
  return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
}

function projectWorkspace(workspace) {
  return {
    workspaceId: workspace.id,
    path: workspace.path,
    title: workspace.title,
    sessionIds: Array.isArray(workspace.sessionIds) ? [...workspace.sessionIds] : [],
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
  }
}

function formatHostUrl(host, port, tls) {
  const scheme = tls ? 'https' : 'http'
  const formattedHost = host.includes(':') ? `[${host}]` : host
  return `${scheme}://${formattedHost}:${port}`
}

function buildPairUri({ hostUrl, pairingCode, instanceId, certificatePin }) {
  const params = new URLSearchParams({ v: '1', url: hostUrl, code: pairingCode })
  if (instanceId) params.set('id', instanceId)
  if (certificatePin) params.set('pin', certificatePin)
  return `dshnative://pair?${params.toString()}`
}

function safeDirPath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !value.includes('\0') && isAbsolute(value)
    ? value
    : ''
}

function resolveInsideRoot(rootDir, subPath = '') {
  const root = resolvePath(rootDir)
  const target = subPath ? resolvePath(root, subPath) : root
  if (target !== root && !target.startsWith(root + sep)) return null
  return { root, target }
}

function isSensitiveHostPath(targetPath) {
  const resolved = resolvePath(targetPath)
  const home = resolvePath(homedir())
  const blocked = [
    join(home, '.config', 'dsh-native-bridge'),
    join(home, '.ssh'),
    join(home, '.gnupg'),
    join(home, '.aws'),
    '/etc',
    '/proc',
    '/sys',
    '/root',
  ]
  return blocked.some(prefix => resolved === prefix || resolved.startsWith(prefix + sep))
}

async function isAllowedWorkspaceRoot(ctx, rawDir, signal) {
  const resolved = resolvePath(rawDir)
  let real = resolved
  try { real = await realpath(resolved) } catch { /* may not exist yet */ }
  if (isSensitiveHostPath(resolved) || isSensitiveHostPath(real)) return false

  const allowedRoots = []
  const wsRegistry = getOptionalService(ctx, 'workspaceRegistry')
  if (wsRegistry && typeof wsRegistry.list === 'function') {
    for (const w of wsRegistry.list()) {
      if (typeof w?.path === 'string' && isAbsolute(w.path)) allowedRoots.push(resolvePath(w.path))
    }
  }
  try {
    const listed = await ctx.sessionController?.list?.({}, signal)
    if (Array.isArray(listed?.items)) {
      for (const s of listed.items) {
        if (typeof s?.cwd === 'string' && isAbsolute(s.cwd)) allowedRoots.push(resolvePath(s.cwd))
      }
    }
  } catch {
    // Ignore transient list failures when checking session roots.
  }
  if (allowedRoots.length === 0) return true
  for (const root of allowedRoots) {
    let realRoot = root
    try { realRoot = await realpath(root) } catch { /* ignore */ }
    if (resolved === root || resolved.startsWith(root + sep)
      || real === realRoot || real.startsWith(realRoot + sep)) {
      return true
    }
  }
  return false
}

async function verifyRealPathInsideRoot(rootDir, targetPath) {
  let realRoot = resolvePath(rootDir)
  let realTarget = resolvePath(targetPath)
  try { realRoot = await realpath(realRoot) } catch { /* ignore */ }
  try { realTarget = await realpath(realTarget) } catch { /* ignore */ }
  if (isSensitiveHostPath(realTarget)) return false
  return realTarget === realRoot || realTarget.startsWith(realRoot + sep)
}

async function runGit(cwd, args, signal) {
  try {
    const { stdout, stderr } = await execFile('git', args, {
      cwd,
      maxBuffer: 4 * 1024 * 1024,
      timeout: 15_000,
      ...(signal ? { signal } : {}),
    })
    return { ok: true, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }
  } catch (error) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
    const message = stderr || error?.message || 'git command failed'
    return { ok: false, stdout: String(error?.stdout ?? ''), stderr, message, code: error?.code }
  }
}

function normalizeSessionRow(item) {
  if (!item || typeof item !== 'object') return item
  const projTitle = item.projections?.values?.title
  const title = typeof item.title === 'string' && item.title.trim()
    ? item.title
    : typeof projTitle === 'string' && projTitle.trim()
      ? projTitle
      : undefined
  const projCwd = item.projections?.values?.workingDirectory
  const cwd = typeof item.cwd === 'string' && item.cwd.trim()
    ? item.cwd
    : typeof projCwd === 'string' && projCwd.trim()
      ? projCwd
      : undefined
  return {
    ...item,
    ...(title ? { title } : {}),
    ...(cwd ? { cwd } : {}),
  }
}

function attachTerminalReceiver(ctx, controller, invocation) {
  if (typeof ctx.extend === 'function') {
    const extended = ctx.extend({ invocation })
    const receiver = typeof extended?.get === 'function' ? extended.get('terminalController') : undefined
    if (receiver && typeof receiver.attach === 'function') return receiver
  }
  return controller
}

function publicLocalizedText(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value).filter(([locale, text]) => /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(locale) && typeof text === 'string')
  return entries.length ? Object.fromEntries(entries) : undefined
}

function publicQuestionIntent(intent) {
  if (!intent || typeof intent !== 'object') return undefined
  if (intent.kind === 'plan-review' && typeof intent.approve === 'string') {
    return { kind: 'plan-review', approve: intent.approve, ...(typeof intent.callId === 'string' ? { callId: intent.callId } : {}) }
  }
  if (intent.kind !== 'approval' || typeof intent.approve !== 'string' || typeof intent.reject !== 'string') return undefined
  const display = intent.display && typeof intent.display === 'object' ? {
    ...(publicLocalizedText(intent.display.question) ? { question: publicLocalizedText(intent.display.question) } : {}),
    ...(publicLocalizedText(intent.display.detail) ? { detail: publicLocalizedText(intent.display.detail) } : {}),
    ...(publicLocalizedText(intent.display.approve) ? { approve: publicLocalizedText(intent.display.approve) } : {}),
  } : undefined
  return {
    kind: 'approval',
    approve: intent.approve,
    reject: intent.reject,
    ...(typeof intent.always === 'string' ? { always: intent.always } : {}),
    ...(intent.remember && typeof intent.remember.approve === 'string' && typeof intent.remember.reject === 'string'
      ? { remember: { approve: intent.remember.approve, reject: intent.remember.reject } } : {}),
    ...(intent.subject && typeof intent.subject.name === 'string' ? { subject: { name: intent.subject.name } } : {}),
    ...(display && Object.keys(display).length ? { display } : {}),
  }
}

function publicQuestion(question) {
  const intent = publicQuestionIntent(question.intent)
  return {
    id: question.id,
    question: question.question,
    ...(typeof question.detail === 'string' ? { detail: question.detail } : {}),
    ...(typeof question.header === 'string' ? { header: question.header } : {}),
    ...(typeof question.multiSelect === 'boolean' ? { multiSelect: question.multiSelect } : {}),
    ...(intent ? { intent } : {}),
    ...(Array.isArray(question.options) ? {
      options: question.options.filter(option => option && typeof option.label === 'string').map(option => ({
        label: option.label,
        ...(typeof option.description === 'string' ? { description: option.description } : {}),
      })),
    } : {}),
  }
}

function validAnswerShape(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'answers')
    || !Array.isArray(value.answers) || value.answers.length > 64) return false
  const seen = new Set()
  return value.answers.every(answer => {
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)
      || Object.keys(answer).some(key => !['id', 'selected', 'custom'].includes(key)) || typeof answer.id !== 'string'
      || seen.has(answer.id) || !Array.isArray(answer.selected) || answer.selected.length > 64
      || !answer.selected.every(item => typeof item === 'string' && item.length <= 1024)
      || (answer.custom !== undefined && (typeof answer.custom !== 'string' || answer.custom.length > 16_384))) return false
    seen.add(answer.id)
    return true
  })
}

function validQuestionAnswer(questions, value) {
  if (!validAnswerShape(value) || value.answers.length !== questions.length) return false
  const byId = new Map(questions.map(question => [question.id, question]))
  for (const answer of value.answers) {
    const question = byId.get(answer.id)
    if (!question || (question.multiSelect !== true && answer.selected.length > 1)) return false
    if (Array.isArray(question.options) && answer.selected.some(label => !question.options.some(option => option.label === label))) return false
  }
  return value.answers.length === byId.size
}

async function readRecord(credentials) {
  const { credentialKey } = await import('@deepseek-ai/dsh-credentials')
  return credentials.readRecord(credentialKey(RECORD_KEY_SCOPE, RECORD_KEY_ID))
}

async function resolvePairingPepper(credentials, refName, stored, localOnly) {
  const { credentialRef } = await import('@deepseek-ai/dsh-credentials')
  const resolved = await credentials.resolve(credentialRef(refName))
  if (resolved?.source === 'env' && /^[a-f0-9]{64}$/i.test(resolved.value)) {
    return { pairingPepper: Buffer.from(resolved.value, 'hex') }
  }
  // Never replace a missing deployment secret or accept a malformed override.
  if (resolved || refName !== DEFAULT_PEPPER_REF || !localOnly ||
      (stored && stored.payload?.managedPepper !== true)) {
    throw new Error(`pairingPepperRef must resolve a 32-byte hex secret from the process environment (${refName})`)
  }

  // Keep the secret outside the pairing database. Its existing fingerprint
  // identifies the file independently of user-editable instance names.
  const dir = join(homedir(), '.config', 'dsh-native-bridge', 'peppers')
  if (!stored) {
    const pairingPepper = randomBytes(32)
    const fingerprint = createHash('sha256').update(pairingPepper).digest('hex')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(join(dir, fingerprint + '.key'), pairingPepper.toString('hex'), { flag: 'wx', mode: 0o600 })
    return { pairingPepper, managedPepper: true }
  }
  const fingerprint = stored.payload.pairingPepperFingerprint
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('invalid pairing pepper fingerprint')
  const hex = await readFile(join(dir, fingerprint + '.key'), 'utf8')
  if (!/^[a-f0-9]{64}$/.test(hex)) throw new Error('invalid managed pairing pepper')
  return { pairingPepper: Buffer.from(hex, 'hex'), managedPepper: true }
}

async function saveRecord(credentials, record, expectedRecord) {
  const { credentialKey } = await import('@deepseek-ai/dsh-credentials')
  await credentials.modifyRecord(credentialKey(RECORD_KEY_SCOPE, RECORD_KEY_ID), async current => {
    if (!isDeepStrictEqual(current, expectedRecord)) {
      throw Object.assign(new Error('pairing store changed concurrently; restart this bridge before pairing changes'), {
        statusCode: 409,
        code: 'pairing/store-conflict',
      })
    }
    return record
  })
}

async function agentFor(sessionController, sessionId) {
  const result = await sessionController.resolveAgent(sessionId)
  if (result.error) {
    const status = Number.isInteger(result.error.statusCode) ? result.error.statusCode : remoteStatus(String(result.error.code || ''))
    throw Object.assign(new Error(result.error.message), { statusCode: status, code: result.error.code })
  }
  return result.agent
}

function allowMethod(req, res, method) {
  if (req.method === method) return true
  res.setHeader('allow', method)
  sendError(res, 405, 'method-not-allowed', `${method} is required`)
  return false
}

function nativeRequestId(deviceId, requestId) {
  return `native-${deviceId}-${requestId || randomUUID()}`
}

function handleFailure(ctx, res, error) {
  const { status, message } = errorResponse(error)
  const code = status >= 500 ? 'bridge-error' : typeof error?.code === 'string' ? error.code : 'bridge-error'
  if (!res.headersSent && !res.destroyed && !res.writableEnded) sendError(res, status, code, message)
  else res.destroy?.()
  ctx.logger?.warn?.(`dsh-native-bridge request failed (${status}): ${error?.name || 'Error'}`)
}

function requestController(req, res, activeRequests) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const close = () => { if (!res.writableFinished) abort() }
  activeRequests.set(controller, null)
  if (req.aborted || req.destroyed || (res.destroyed && !res.writableFinished)) {
    abort()
  }
  req.once('aborted', abort)
  res.once('close', close)
  return {
    signal: controller.signal,
    controller,
    dispose() {
      req.off('aborted', abort)
      res.off('close', close)
      activeRequests.delete(controller)
    },
  }
}

export async function apply(ctx, rawConfig) {
  if (rawConfig.routePrefix !== undefined && !/^\/[a-zA-Z0-9/_-]*$/.test(rawConfig.routePrefix)) {
    throw new TypeError('routePrefix must be an absolute path with URL-safe ASCII characters')
  }
  if (!isIP(rawConfig.listenHost) || !isPrivateRemoteAddress(rawConfig.listenHost)) {
    throw new TypeError('listenHost must be one exact loopback, private overlay, or IPv6 ULA host address')
  }
  const loopback = isLoopbackAddress(rawConfig.listenHost)
  const interactionTimeoutMs = rawConfig.mobileInteractionTimeoutMs ?? 60_000
  if (!Number.isSafeInteger(interactionTimeoutMs) || interactionTimeoutMs < 1000 || interactionTimeoutMs > 600_000) {
    throw new RangeError('mobileInteractionTimeoutMs must be between 1000 and 600000')
  }
  if (!Number.isSafeInteger(rawConfig.listenPort) || rawConfig.listenPort < 0 || rawConfig.listenPort > 65535) {
    throw new RangeError('listenPort must be an integer from 1 through 65535; 0 is reserved for loopback tests')
  }
  if (rawConfig.listenPort === 0 && !loopback) throw new TypeError('ephemeral ports are allowed only on loopback')
  if (!isHostInterface(rawConfig.listenHost)) throw new Error('listenHost must match an address currently assigned to this Host')
  if (!Number.isSafeInteger(rawConfig.pairingCodeTtlMs) || rawConfig.pairingCodeTtlMs < 30_000 || rawConfig.pairingCodeTtlMs > 600_000) {
    throw new RangeError('pairingCodeTtlMs must be an integer between 30000 and 600000')
  }
  if (rawConfig.instanceId && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(rawConfig.instanceId)) {
    throw new TypeError('instanceId must be 1-64 URL-safe identifier characters')
  }
  if (rawConfig.pairingCode && !/^\d{8}$/.test(rawConfig.pairingCode)) {
    throw new TypeError('pairingCode must be exactly eight decimal digits')
  }
  if (loopback && (rawConfig.tlsCertFile || rawConfig.tlsKeyFile)) {
    if (!rawConfig.tlsCertFile || !rawConfig.tlsKeyFile) throw new TypeError('tlsCertFile and tlsKeyFile must be supplied together')
  }
  const hasRemoteListener = !loopback || (Array.isArray(rawConfig.extraListenHosts)
    && rawConfig.extraListenHosts.some(host => host && !isLoopbackAddress(host)))
  if (hasRemoteListener && (!rawConfig.tlsCertFile || !rawConfig.tlsKeyFile)) {
    throw new TypeError('non-loopback bridge addresses require both tlsCertFile and tlsKeyFile')
  }

  const credentials = ctx.credentials
  const webServer = ctx.webServer
  const stored = await readRecord(credentials)
  const storedId = stored?.kind === 'grant' && typeof stored.payload?.instanceId === 'string'
    ? stored.payload.instanceId
    : undefined
  if (rawConfig.instanceId && storedId && rawConfig.instanceId !== storedId) {
    throw new Error('instanceId conflicts with the persisted pairing store; migrate or revoke pairings before changing it')
  }
  const instanceId = rawConfig.instanceId || storedId || `dsh-${randomUUID()}`
  const { pairingPepper, managedPepper } = await resolvePairingPepper(
    credentials, rawConfig.pairingPepperRef, stored, !hasRemoteListener,
  )
  const registry = new PairingRegistry({ instanceId, pairingCode: rawConfig.pairingCode, pairingPepper, record: stored })
  if (stored?.kind === 'grant' && stored.payload?.version >= 2
    && stored.payload.pairingPepperFingerprint !== registry.pepperFingerprint()) {
    throw new Error('pairing pepper changed or is unavailable; restore the original secret before starting this bridge')
  }
  let pairingCode = rawConfig.pairingCode
  const expectedActiveHash = pairingCode
    ? stored?.payload?.version === 1 ? tokenHash(pairingCode) : registry.codeHash(pairingCode)
    : ''
  const storedCodeExpiresAt = stored?.payload?.activePairingCodeHash === expectedActiveHash
    && Number.isFinite(stored.payload.activePairingCodeExpiresAt)
    ? stored.payload.activePairingCodeExpiresAt
    : undefined
  let pairingCodeExpiresAt = storedCodeExpiresAt ?? Date.now() + rawConfig.pairingCodeTtlMs
  let rotateCode = !pairingCode || registry.hasUsedPairingCode(pairingCode)
  const pairingLimiter = new PairingAttemptLimiter()
  const globalPairingLimiter = new PairingAttemptLimiter({ limit: 20 })
  let persistQueue = Promise.resolve()
  let pairingQueue = Promise.resolve()
  const serializePairing = fn => {
    const task = pairingQueue.then(fn, fn)
    pairingQueue = task.catch(() => {})
    return task
  }
  const storedUiPrefs = stored?.payload?.uiPrefs && typeof stored.payload.uiPrefs === 'object'
    ? stored.payload.uiPrefs
    : {}
  let uiPrefs = {
    displayName: typeof storedUiPrefs.displayName === 'string' ? storedUiPrefs.displayName.trim().slice(0, 64) : '',
    pairingCodeTtlMs: Number.isInteger(storedUiPrefs.pairingCodeTtlMs)
      && storedUiPrefs.pairingCodeTtlMs >= 30_000 && storedUiPrefs.pairingCodeTtlMs <= 600_000
      ? storedUiPrefs.pairingCodeTtlMs
      : undefined,
    relayUrl: typeof storedUiPrefs.relayUrl === 'string'
      && /^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?$/.test(storedUiPrefs.relayUrl.trim().replace(/\/+$/, ''))
      ? storedUiPrefs.relayUrl.trim().replace(/\/+$/, '')
      : '',
  }
  const effectivePairingCodeTtlMs = () => uiPrefs.pairingCodeTtlMs ?? rawConfig.pairingCodeTtlMs
  if (storedCodeExpiresAt === undefined) pairingCodeExpiresAt = Date.now() + effectivePairingCodeTtlMs()
  const serializeUiPrefs = () => {
    const out = {}
    if (uiPrefs.displayName) out.displayName = uiPrefs.displayName
    if (uiPrefs.pairingCodeTtlMs !== undefined) out.pairingCodeTtlMs = uiPrefs.pairingCodeTtlMs
    if (uiPrefs.relayUrl) out.relayUrl = uiPrefs.relayUrl
    return Object.keys(out).length > 0 ? out : undefined
  }
  let persistedRecord = stored
  const currentRecord = () => {
    const record = registry.toRecord()
    if (managedPepper) record.payload.managedPepper = true
    record.payload.activePairingCodeHash = pairingCode ? registry.codeHash(pairingCode) : ''
    record.payload.activePairingCodeExpiresAt = pairingCodeExpiresAt
    const prefs = serializeUiPrefs()
    if (prefs) record.payload.uiPrefs = prefs
    return record
  }
  const persist = (signal) => {
    const record = currentRecord()
    const expectedRecord = persistedRecord
    const task = persistQueue.then(async () => {
      signal?.throwIfAborted()
      await saveRecord(credentials, record, expectedRecord)
      persistedRecord = record
    })
    persistQueue = task.catch(() => {})
    return task
  }
  const expireCode = () => {
    if (Date.now() < pairingCodeExpiresAt && !rotateCode) return
    registry.markPairingCodeUsed(pairingCode)
    do { pairingCode = newPairingCode() } while (registry.hasUsedPairingCode(pairingCode))
    registry.setPairingCode(pairingCode)
    pairingCodeExpiresAt = Date.now() + effectivePairingCodeTtlMs()
    rotateCode = false
  }
  const snapshotState = () => ({
    record: registry.toRecord(),
    pairingCode,
    pairingCodeExpiresAt,
    rotateCode,
    uiPrefs: { ...uiPrefs },
  })
  const restoreState = snapshot => {
    registry.restore(snapshot.record, snapshot.pairingCode)
    pairingCode = snapshot.pairingCode
    pairingCodeExpiresAt = snapshot.pairingCodeExpiresAt
    rotateCode = snapshot.rotateCode
    if (snapshot.uiPrefs) uiPrefs = { ...snapshot.uiPrefs }
  }
  expireCode()
  await persist()

  // Call only inside serializePairing; rollback includes the used-code set.
  const rotatePairingCode = async ({ force = false, signal } = {}) => {
    signal?.throwIfAborted()
    if (!force && !rotateCode && Date.now() < pairingCodeExpiresAt) return
    const snapshot = snapshotState()
    try {
      if (force) rotateCode = true
      expireCode()
      await persist(signal)
    } catch (error) {
      restoreState(snapshot)
      throw error
    }
  }

  const prefix = rawConfig.routePrefix.replace(/\/$/, '') || DEFAULT_ROUTE_PREFIX
  const route = suffix => routeFor(prefix, suffix)
  let certificatePin = null
  const hostUrl = () => {
    const addr = listener.address()
    const port = addr && typeof addr === 'object' ? addr.port : rawConfig.listenPort
    return formatHostUrl(rawConfig.listenHost, port, Boolean(cert))
  }
  const boundHosts = [rawConfig.listenHost]
  const urlFileCache = new Map()
  const readHttpsUrlFile = async filePath => {
    if (!filePath) return undefined
    const cached = urlFileCache.get(filePath)
    if (cached && cached.until > Date.now()) return cached.promise
    const promise = readFile(filePath, 'utf8').then(raw => {
      const text = raw.trim()
      return /^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?$/.test(text) ? text : undefined
    }, () => undefined)
    urlFileCache.set(filePath, { until: Date.now() + 3000, promise })
    return promise
  }
  const routeEntries = (routes, port) => [
    ...boundHosts.map(host => ({
      id: `host:${host}`, kind: isLoopbackAddress(host) ? 'loopback' : 'direct',
      url: formatHostUrl(host, port, Boolean(cert)),
    })),
    ...['relay', 'tunnel'].filter(kind => routes[kind]).map(kind => ({ id: kind, kind, url: routes[kind] })),
  ]
  const readRelayUrl = async () => {
    const override = String(uiPrefs.relayUrl || '').trim().replace(/\/+$/, '')
    if (/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?$/.test(override)) return override
    const direct = String(rawConfig.relayUrl || '').trim().replace(/\/+$/, '')
    if (/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?$/.test(direct)) return direct
    return readHttpsUrlFile(rawConfig.relayUrlFile)
  }
  const currentRoutes = async () => {
    const addr = listener.address()
    const port = addr && typeof addr === 'object' ? addr.port : rawConfig.listenPort
    const out = {}
    for (const host of boundHosts) {
      const url = formatHostUrl(host, port, Boolean(cert))
      if (/^10\./.test(host)) out.easytier = url
      else if (/^(192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) out.lan = url
      else if (!out.lan) out.lan = url
    }
    const relay = await readRelayUrl()
    if (relay) out.relay = relay
    const tunnel = await readHttpsUrlFile(rawConfig.tunnelUrlFile)
    if (tunnel) out.tunnel = tunnel
    return out
  }
  const routeDisposers = []
  const buildPairPayload = async () => {
    const url = hostUrl()
    const liveRoutes = await currentRoutes()
    const baseUri = buildPairUri({ hostUrl: url, pairingCode, instanceId: registry.instanceId, certificatePin })
    const extraParams = []
    if (liveRoutes.lan) extraParams.push(`lan=${encodeURIComponent(liveRoutes.lan)}`)
    if (liveRoutes.easytier) extraParams.push(`et=${encodeURIComponent(liveRoutes.easytier)}`)
    if (liveRoutes.relay) extraParams.push(`relay=${encodeURIComponent(liveRoutes.relay)}`)
    if (liveRoutes.tunnel) extraParams.push(`cf=${encodeURIComponent(liveRoutes.tunnel)}`)
    const pairUri = extraParams.length > 0 ? `${baseUri}&${extraParams.join('&')}` : baseUri
    return {
      instanceId: registry.instanceId,
      pairingCode,
      expiresAt: pairingCodeExpiresAt,
      certificatePin,
      hostUrl: url,
      routes: liveRoutes,
      routeEntries: routeEntries(liveRoutes, listener.address()?.port ?? rawConfig.listenPort),
      pairUri,
    }
  }
  let qrCache = null
  const buildWebStatusPayload = async (clientRevision = '') => {
    const pair = await buildPairPayload()
    const addr = listener.address()
    const port = addr && typeof addr === 'object' ? addr.port : rawConfig.listenPort
    if (qrCache?.uri !== pair.pairUri) {
      const next = { uri: pair.pairUri, id: randomUUID(), svg: '', error: null }
      try {
        next.svg = renderQrSvg(pair.pairUri)
      } catch (error) {
        next.error = error instanceof RangeError ? 'payload-too-large' : 'encoding-failed'
      }
      qrCache = next
    }
    const devices = registry.publicInfo().pairedDevices
    const remoteInfo = { ...remote.info(), pluginStream: hasRemoteStream() }
    const revision = stableRevision([qrCache.id, pair.expiresAt, devices, uiPrefs, pair.routeEntries, remoteInfo])
    const serverTime = Date.now()
    if (clientRevision === revision) return { ok: true, unchanged: true, revision, serverTime }
    return {
      ok: true,
      ...pair,
      revision,
      serverTime,
      qrSvg: qrCache.svg,
      qrAvailable: Boolean(qrCache.svg),
      qrError: qrCache.error,
      tlsEnabled: Boolean(cert && key),
      listenHost: rawConfig.listenHost,
      extraListenHosts: boundHosts.filter(h => h !== rawConfig.listenHost),
      listenPort: port,
      devices,
      remote: remoteInfo,
      basicConfig: {
        displayName: uiPrefs.displayName || '',
        pairingCodeTtlMs: effectivePairingCodeTtlMs(),
        relayUrl: uiPrefs.relayUrl || '',
      },
    }
  }
  const webUiHtml = renderTetherWebUiHtml({ apiPrefix: prefix })
  const webUiPageHandler = async (req, res) => {
    if (req.method !== 'GET') return sendError(res, 405, 'method-not-allowed', 'GET is required')
    if (!isLoopbackRequest(req)) return sendError(res, 403, 'loopback-required', 'DSH Tether web console is only accessible on the Host machine')
    return sendText(res, 200, webUiHtml, 'text/html; charset=utf-8')
  }
  const webStatusHandler = async (req, res) => {
    if (req.method !== 'GET') return sendError(res, 405, 'method-not-allowed', 'GET is required')
    if (!isLoopbackRequest(req)) return sendError(res, 403, 'loopback-required', 'web status can only be read on the Host machine')
    try {
      return await serializePairing(async () => {
        await rotatePairingCode()
        const revision = req.headers?.['x-tether-revision'] || ''
        return sendJson(res, 200, await buildWebStatusPayload(revision))
      })
    } catch (error) {
      return handleFailure(ctx, res, error)
    }
  }
  const webRotateHandler = async (req, res) => {
    if (req.method !== 'POST') return sendError(res, 405, 'method-not-allowed', 'POST is required')
    if (!isLoopbackRequest(req)) return sendError(res, 403, 'loopback-required', 'pairing code can only be rotated on the Host machine')
    try {
      return await serializePairing(async () => {
        await rotatePairingCode({ force: true })
        return sendJson(res, 200, await buildWebStatusPayload())
      })
    } catch (error) {
      return handleFailure(ctx, res, error)
    }
  }
  const webRevokeDeviceHandler = async (req, res) => {
    if (req.method !== 'POST') return sendError(res, 405, 'method-not-allowed', 'POST is required')
    if (!isLoopbackRequest(req)) return sendError(res, 403, 'loopback-required', 'devices can only be managed on the Host machine')
    try {
      const body = await readJsonBody(req, MAX_CONFIG_BYTES)
      const targetId = typeof body.deviceId === 'string' ? body.deviceId.trim() : ''
      if (!targetId) return sendError(res, 400, 'bad-request', 'deviceId is required')
      const revoked = await serializePairing(async () => {
        const snapshot = snapshotState()
        if (!registry.revoke(targetId)) return false
        try {
          await persist()
          return true
        } catch (error) {
          restoreState(snapshot)
          throw error
        }
      })
      if (!revoked) return sendError(res, 404, 'device-not-found', 'device was not found')
      for (const [controller, deviceId] of activeRequests) {
        if (deviceId === targetId) controller.abort()
      }
      for (const [attachmentId, attachment] of terminalAttachments) {
        if (attachment.deviceId === targetId) {
          attachment.queue.close()
          terminalAttachments.delete(attachmentId)
        }
      }
      return await serializePairing(async () => sendJson(res, 200, await buildWebStatusPayload()))
    } catch (error) {
      return handleFailure(ctx, res, error)
    }
  }
  const webConfigHandler = async (req, res) => {
    if (req.method !== 'POST') return sendError(res, 405, 'method-not-allowed', 'POST is required')
    if (!isLoopbackRequest(req)) return sendError(res, 403, 'loopback-required', 'basic configuration can only be updated on the Host machine')
    try {
      const body = await readJsonBody(req, MAX_CONFIG_BYTES)
      const nextPrefs = {}
      if (body.displayName !== undefined) {
        if (typeof body.displayName !== 'string') return sendError(res, 400, 'bad-request', 'displayName must be a string')
        nextPrefs.displayName = body.displayName.trim().slice(0, 64)
      }
      if (body.pairingCodeTtlMs !== undefined) {
        const ttl = Number(body.pairingCodeTtlMs)
        if (!Number.isInteger(ttl) || ttl < 30_000 || ttl > 600_000) {
          return sendError(res, 400, 'bad-request', 'pairingCodeTtlMs must be an integer between 30000 and 600000')
        }
        nextPrefs.pairingCodeTtlMs = ttl
      }
      if (body.relayUrl !== undefined) {
        if (typeof body.relayUrl !== 'string') return sendError(res, 400, 'bad-request', 'relayUrl must be a string')
        const normalized = body.relayUrl.trim().replace(/\/+$/, '')
        if (normalized && !/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?$/.test(normalized)) {
          return sendError(res, 400, 'bad-request', 'relayUrl must be an HTTPS origin such as https://bridge.example.com')
        }
        nextPrefs.relayUrl = normalized
      }
      return await serializePairing(async () => {
        const snapshot = snapshotState()
        uiPrefs = { ...uiPrefs, ...nextPrefs }
        try {
          await persist()
        } catch (error) {
          restoreState(snapshot)
          throw error
        }
        return sendJson(res, 200, await buildWebStatusPayload())
      })
    } catch (error) {
      return handleFailure(ctx, res, error)
    }
  }
  const pairingCodeHandler = async (req, res) => {
    if (req.method !== 'GET') return sendError(res, 405, 'method-not-allowed', 'GET is required')
    if (!isLoopbackRequest(req)) return sendError(res, 403, 'loopback-required', 'pairing code can only be read on the Host machine')
    try {
      return await serializePairing(async () => {
        await rotatePairingCode()
        return sendJson(res, 200, { ok: true, ...(await buildPairPayload()) })
      })
    } catch (error) {
      return handleFailure(ctx, res, error)
    }
  }
  const routes = new Map()
  const authorize = (req, res) => {
    if (!req[remotePeer] && !isPrivateRemoteAddress(requestRemoteAddress(req))) {
      sendError(res, 403, 'private-network-required', 'only loopback or private overlay sources are accepted')
      return false
    }
    if (!req[remotePeer] && hasRemoteListener && !isSecureRequest(req)) {
      sendError(res, 426, 'tls-required', 'all phone-facing bridge requests require a TLS-protected listener')
      return false
    }
    const device = registry.authenticate(parseBearer(req.headers))
    if (!device) {
      sendError(res, 401, 'pairing-required', 'a valid device token is required')
      return false
    }
    return device
  }
  const activeRequests = new Map()
  const handler = (action, { authenticated = true } = {}) => async (req, res) => {
    const request = requestController(req, res, activeRequests)
    try {
      const device = authenticated ? authorize(req, res) : undefined
      if (authenticated && !device) return
      if (device) activeRequests.set(request.controller, device.deviceId)
      await action(req, res, device, request.signal, request.controller)
    } catch (error) {
      handleFailure(ctx, res, error)
    } finally {
      request.dispose()
    }
  }
  const register = (suffix, action, options) => {
    const path = route(suffix)
    if (routes.has(path)) throw new Error(`dsh-native-bridge: duplicate route ${path}`)
    routes.set(path, handler(action, options))
  }
  const mobileSessions = new Map()
  const phoneMcp = createPhoneMcpGateway({
    registry,
    isLoopbackRequest,
    logger: ctx.logger,
  })
  register('node/events', (req, res, device, signal) => phoneMcp.handleNodeEvents(req, res, device, signal))
  register('node/rpc/ack', (req, res, device) => phoneMcp.handleNodeRpcAck(req, res, device))
  register('node/rpc/result', (req, res, device) => phoneMcp.handleNodeRpcResult(req, res, device))
  register('node/transfer/upload', (req, res, device) => phoneMcp.handleTransferUpload(req, res, device))
  register('node/transfer/download', (req, res, device) => phoneMcp.handleTransferDownload(req, res, device))
  const pendingInteractions = new Map()
  const terminalAttachments = new Map()
  const eventDisposers = []
  const delegate = Symbol('delegate')
  const waitForMobileInteraction = (kind, sessionId, details, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('request aborted'))
    const interactionId = randomUUID()
    let settled = false
    let timer
    const cleanupPending = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      pendingInteractions.delete(interactionId)
    }
    const finish = value => {
      if (settled) return false
      settled = true
      cleanupPending()
      resolve(value)
      return true
    }
    const onAbort = () => {
      if (kind === 'approval') finish('cancelled')
      else {
        if (settled) return
        settled = true
        cleanupPending()
        reject(signal.reason || new Error('request aborted'))
      }
    }
    const publicValue = { interactionId, kind, sessionId, createdAt: Date.now(), ...details }
    pendingInteractions.set(interactionId, { value: publicValue, finish })
    timer = setTimeout(() => finish(delegate), interactionTimeoutMs)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  const leaveMobileSession = sessionId => {
    const count = mobileSessions.get(sessionId) || 0
    if (count > 1) mobileSessions.set(sessionId, count - 1)
    else {
      mobileSessions.delete(sessionId)
      for (const pending of pendingInteractions.values()) {
        if (pending.value.sessionId === sessionId) pending.finish(delegate)
      }
    }
  }

  register('health', async (req, res) => {
    if (!allowMethod(req, res, 'GET')) return
    if (!loopback) {
      return sendError(res, 404, 'not-found', 'this dedicated phone listener does not expose a health route')
    }
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, protocolVersion: '0.1' })
  }, { authenticated: false })

  register('pairing-code/rotate', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    return serializePairing(async () => {
      await rotatePairingCode({ force: true, signal })
      return sendJson(res, 200, { ok: true, ...(await buildPairPayload()) })
    })
  })

  register('pair', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    if (!req[remotePeer] && !isPrivateRemoteAddress(requestRemoteAddress(req))) {
      return sendError(res, 403, 'private-network-required', 'only loopback or private overlay sources are accepted')
    }
    if (!req[remotePeer] && hasRemoteListener && !isSecureRequest(req)) {
      return sendError(res, 426, 'tls-required', 'pairing requires a TLS-protected listener')
    }
    const remoteAddress = req[remotePeer] || requestRemoteAddress(req)
    const gate = pairingLimiter.take(remoteAddress)
    const globalGate = globalPairingLimiter.take('global')
    if (!gate.allowed || !globalGate.allowed) {
      const retryAfterMs = Math.max(gate.retryAfterMs, globalGate.retryAfterMs)
      res.setHeader('retry-after', String(Math.ceil(retryAfterMs / 1000)))
      return sendError(res, 429, 'pairing-rate-limited', 'too many pairing attempts; try again later')
    }
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    if (typeof body.pairingNonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.pairingNonce)
      || Object.keys(body).some(key => !['pairingCode', 'pairingNonce', 'deviceName'].includes(key))) {
      return sendError(res, 400, 'bad-request', 'a 32-byte base64url pairingNonce is required')
    }
    const result = await serializePairing(async () => {
      signal.throwIfAborted()
      await rotatePairingCode({ signal })
      const snapshot = snapshotState()
      const previousCount = registry.devices.size
      const paired = registry.pair(body.pairingCode, body.deviceName, body.pairingNonce)
      if (!paired) return null
      if (registry.devices.size === previousCount) return paired
      try {
        rotateCode = true
        expireCode()
        signal.throwIfAborted()
        await persist(signal)
        return paired
      } catch (error) {
        restoreState(snapshot)
        throw error
      }
    })
    return result
      ? sendJson(res, 201, { ok: true, ...result, certificatePin })
      : sendError(res, 401, 'pairing-code-invalid', 'pairing code is invalid, expired, or already used')
  }, { authenticated: false })

  register('instance', async (req, res) => {
    if (!allowMethod(req, res, 'GET')) return
    // A relay-only pairing must not start probing addresses on the phone's LAN.
    if (req[remotePeer]) return sendJson(res, 200, { ok: true, ...registry.publicInfo() })
    const liveRoutes = await currentRoutes()
    const entries = routeEntries(liveRoutes, listener.address()?.port ?? rawConfig.listenPort)
    return sendJson(res, 200, { ok: true, ...registry.publicInfo(), routes: liveRoutes, routeEntries: entries })
  })
  register('devices/revoke', async (req, res, device, signal, ownController) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    if (body.deviceId !== device.deviceId || Object.keys(body).some(key => key !== 'deviceId')) {
      return sendError(res, 403, 'device-owner-required', 'a device may revoke only its own pairing')
    }
    const revoked = await serializePairing(async () => {
      signal.throwIfAborted()
      const snapshot = snapshotState()
      if (!registry.revoke(device.deviceId)) return false
      try {
        signal.throwIfAborted()
        await persist(signal)
        return true
      } catch (error) {
        restoreState(snapshot)
        throw error
      }
    })
    if (!revoked) return sendError(res, 404, 'device-not-found', 'device was not found')
    for (const [controller, deviceId] of activeRequests) {
      if (controller !== ownController && deviceId === device.deviceId) controller.abort()
    }
    for (const [attachmentId, attachment] of terminalAttachments) {
      if (attachment.deviceId === device.deviceId) {
        attachment.queue.close()
        terminalAttachments.delete(attachmentId)
      }
    }
    if (signal.aborted) {
      res.destroy()
      return
    }
    return sendJson(res, 200, { ok: true })
  })
  function stableRevision(parts) {
    return createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 16)
  }

  register('sessions', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const clientRev = url.searchParams.get('rev') || ''
    const value = await ctx.sessionController.list({}, signal)
    const waiting = new Set(Array.from(pendingInteractions.values(), entry => entry.value.sessionId))
    const items = (Array.isArray(value.items) ? value.items : [])
      .filter(s => s && s.origin !== 'subagent' && !s.parentSessionId && !s.blank)
      .map(normalizeSessionRow)
      .map(row => {
        const questions = row.projections?.values?.userQuestions?.active
        return waiting.has(row.sessionId) || (Array.isArray(questions) && questions.length > 0)
          ? { ...row, hasPendingInput: true }
          : row
      })
    const revision = stableRevision(items.map(s => [
      s.sessionId, s.title || '', s.updatedAt || 0, Boolean(s.running), s.cwd || '',
      Boolean(s.hasPendingInput), Boolean(s.hasError), s.workspaceId || '',
    ]))
    if (clientRev && clientRev === revision) {
      return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, unchanged: true, revision })
    }
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, items, revision })
  })
  register('workspaces', async (req, res) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const clientRev = url.searchParams.get('rev') || ''
    const wsRegistry = getOptionalService(ctx, 'workspaceRegistry')
    if (!wsRegistry) {
      return sendJson(res, 200, {
        ok: true,
        instanceId: registry.instanceId,
        available: false,
        items: [],
        archivedSessionIds: [],
        pinnedSessionIds: [],
      })
    }
    const items = wsRegistry.list().map(projectWorkspace)
    const archivedSessionIds = [...(wsRegistry.archivedSessionIds || [])]
    const pinnedSessionIds = [...(wsRegistry.pinnedSessionIds || [])]
    const revision = stableRevision([items.map(w => [w.workspaceId, w.title, w.path, w.sessionIds]), archivedSessionIds, pinnedSessionIds])
    if (clientRev && clientRev === revision) {
      return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, available: true, unchanged: true, revision })
    }
    return sendJson(res, 200, {
      ok: true,
      instanceId: registry.instanceId,
      available: true,
      items,
      archivedSessionIds,
      pinnedSessionIds,
      revision,
    })
  })
  register('workspace/create', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const wsRegistry = getOptionalService(ctx, 'workspaceRegistry')
    if (!wsRegistry) return sendError(res, 503, 'workspace-unavailable', 'workspace service is unavailable')
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const dir = safeDirPath(body.path)
    if (!dir) return sendError(res, 400, 'bad-request', 'an absolute directory path is required')
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined
    const existing = typeof wsRegistry.resolveByPath === 'function' ? await wsRegistry.resolveByPath(dir) : undefined
    if (existing) {
      return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, workspace: projectWorkspace(existing), created: false })
    }
    const created = await wsRegistry.create(dir, title)
    return sendJson(res, 201, { ok: true, instanceId: registry.instanceId, workspace: projectWorkspace(created), created: true })
  })
  register('workspace/rename', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const wsRegistry = getOptionalService(ctx, 'workspaceRegistry')
    if (!wsRegistry) return sendError(res, 503, 'workspace-unavailable', 'workspace service is unavailable')
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId : ''
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    if (!workspaceId || !title || title.length > 120) {
      return sendError(res, 400, 'bad-request', 'workspaceId and a non-empty title are required')
    }
    const workspace = wsRegistry.get(workspaceId)
    if (!workspace) return sendError(res, 404, 'workspace-not-found', 'workspace was not found')
    if (title !== workspace.title && wsRegistry.list().some(row => row.id !== workspace.id && row.title === title)) {
      return sendError(res, 409, 'workspace-name-conflict', `workspace name '${title}' is already in use`)
    }
    if (title !== workspace.title) await workspace.setTitle(title)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, workspace: projectWorkspace(workspace) })
  })
  register('workspace/delete', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const wsRegistry = getOptionalService(ctx, 'workspaceRegistry')
    if (!wsRegistry) return sendError(res, 503, 'workspace-unavailable', 'workspace service is unavailable')
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId : ''
    if (!workspaceId) return sendError(res, 400, 'bad-request', 'workspaceId is required')
    const deleted = await wsRegistry.delete(workspaceId)
    if (!deleted) return sendError(res, 404, 'workspace-not-found', 'workspace was not found')
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, deleted: true })
  })
  register('workspace/archive-session', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const wsRegistry = getOptionalService(ctx, 'workspaceRegistry')
    if (!wsRegistry) return sendError(res, 503, 'workspace-unavailable', 'workspace service is unavailable')
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    try {
      await wsRegistry.archiveSession(sessionId, body.stopActivity === true ? { stopActivity: true } : undefined)
    } catch (error) {
      if (error?.name === 'WorkspaceActiveSessionError') {
        return sendError(res, 409, 'workspace/session-active', error.message)
      }
      throw error
    }
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, archivedSessionIds: [...wsRegistry.archivedSessionIds] })
  })
  register('workspace/unarchive-session', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const wsRegistry = getOptionalService(ctx, 'workspaceRegistry')
    if (!wsRegistry) return sendError(res, 503, 'workspace-unavailable', 'workspace service is unavailable')
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    await wsRegistry.unarchiveSession(sessionId)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, archivedSessionIds: [...wsRegistry.archivedSessionIds] })
  })
  register('workspace/pin-session', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const wsRegistry = getOptionalService(ctx, 'workspaceRegistry')
    if (!wsRegistry) return sendError(res, 503, 'workspace-unavailable', 'workspace service is unavailable')
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    await wsRegistry.pinSession(sessionId)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, pinnedSessionIds: [...wsRegistry.pinnedSessionIds] })
  })
  register('workspace/unpin-session', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const wsRegistry = getOptionalService(ctx, 'workspaceRegistry')
    if (!wsRegistry) return sendError(res, 503, 'workspace-unavailable', 'workspace service is unavailable')
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    await wsRegistry.unpinSession(sessionId)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, pinnedSessionIds: [...wsRegistry.pinnedSessionIds] })
  })
  register('directories', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const rawPath = url.searchParams.get('path')
    const showHidden = url.searchParams.get('hidden') === '1'
    const home = homedir()
    const wsRegistry = getOptionalService(ctx, 'workspaceRegistry')
    const workspaceRoots = wsRegistry
      ? wsRegistry.list().map(w => ({ label: w.title, path: w.path, kind: 'workspace' }))
      : []
    const roots = [
      { label: '主目录 (~)', path: home, kind: 'home' },
      ...workspaceRoots,
    ]
    const target = rawPath && rawPath.trim() ? safeDirPath(rawPath.trim()) : home
    if (!target) return sendError(res, 400, 'bad-request', 'path must be an absolute directory path')
    const picker = getOptionalService(ctx, 'directoryPicker')
    const capability = picker && typeof picker.capability === 'function' ? picker.capability() : null
    if (capability?.kind === 'browse' && typeof capability.list === 'function') {
      const listing = await capability.list(target, signal)
      const entries = (listing.entries || [])
        .filter(e => showHidden || !String(e.name || '').startsWith('.'))
        .map(e => ({ name: e.name, path: e.path }))
      const currentPath = listing.path || target
      const parent = dirname(currentPath)
      return sendJson(res, 200, {
        ok: true,
        instanceId: registry.instanceId,
        currentPath,
        parentPath: parent !== currentPath ? parent : null,
        roots,
        entries,
      })
    }
    const resolved = resolvePath(target)
    let info
    try {
      info = await stat(resolved)
    } catch {
      return sendError(res, 404, 'directory-not-found', 'directory does not exist or is unreadable')
    }
    if (!info.isDirectory()) return sendError(res, 400, 'not-a-directory', 'path is not a directory')
    const dirents = await readdir(resolved, { withFileTypes: true })
    const entries = dirents
      .filter(entry => entry.isDirectory() && (showHidden || !entry.name.startsWith('.')))
      .map(entry => ({ name: entry.name, path: join(resolved, entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name))
    const parent = dirname(resolved)
    return sendJson(res, 200, {
      ok: true,
      instanceId: registry.instanceId,
      currentPath: resolved,
      parentPath: parent !== resolved ? parent : null,
      roots,
      entries,
    })
  })
  register('directory/create', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const parent = safeDirPath(body.path)
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!parent || !name || name === '.' || name === '..' || /[/\\\0]/.test(name) || name.length > 200) {
      return sendError(res, 400, 'bad-request', 'a valid parent directory path and single-segment name are required')
    }
    const picker = getOptionalService(ctx, 'directoryPicker')
    const capability = picker && typeof picker.capability === 'function' ? picker.capability() : null
    if (capability?.kind === 'browse' && typeof capability.createDirectory === 'function') {
      const createdPath = await capability.createDirectory(parent, name)
      return sendJson(res, 201, { ok: true, instanceId: registry.instanceId, path: createdPath })
    }
    const createdPath = join(resolvePath(parent), name)
    await mkdir(createdPath, { recursive: false })
    return sendJson(res, 201, { ok: true, instanceId: registry.instanceId, path: createdPath })
  })
  register('agent-presets', async (req, res) => {
    if (!allowMethod(req, res, 'GET')) return
    const presets = getOptionalService(ctx, 'agentPresets')
    if (!presets || typeof presets.list !== 'function') {
      return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, available: false, defaultId: null, items: [] })
    }
    const defaultId = typeof presets.defaultId === 'string' ? presets.defaultId : null
    const raw = await presets.list()
    const items = (Array.isArray(raw) ? raw : []).map(row => ({
      id: row.id,
      ...(row.name ? { name: row.name } : {}),
      ...(row.description ? { description: row.description } : {}),
      ...(row.order !== undefined ? { order: row.order } : {}),
      ...(row.broken ? { broken: row.broken } : {}),
      isDefault: row.id === defaultId,
    }))
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, available: true, defaultId, items })
  })
  let cachedModelsPayload = null
  let modelsInFlight = null
  const catalogController = new AbortController()
  let cachedModelsAt = 0
  const MODELS_CACHE_TTL_MS = 20_000

  function extractReasoningEfforts(model) {
    if (!model || typeof model !== 'object') return undefined
    if (model.reasoning && typeof model.reasoning === 'object' && Array.isArray(model.reasoning.efforts)) {
      const ids = model.reasoning.efforts
        .map(e => (typeof e === 'string' ? e : e && typeof e.id === 'string' ? e.id : ''))
        .filter(Boolean)
      if (ids.length > 0) return ids
    }
    if (Array.isArray(model.reasoningEfforts)) {
      const ids = model.reasoningEfforts.filter(v => typeof v === 'string' && v.trim())
      if (ids.length > 0) return ids
    }
    if (model.reasoningEfforts && typeof model.reasoningEfforts === 'object') {
      const ids = Object.keys(model.reasoningEfforts).filter(k => model.reasoningEfforts[k] !== undefined && model.reasoningEfforts[k] !== false)
      if (ids.length > 0) return ids
    }
    return undefined
  }

  function mapModelEntry(fallbackProvider, m) {
    const reasoningEfforts = extractReasoningEfforts(m)
    const defaultReasoningEffort = typeof m?.reasoning?.defaultEffort === 'string'
      ? m.reasoning.defaultEffort
      : typeof m?.defaultReasoningEffort === 'string'
        ? m.defaultReasoningEffort
        : undefined
    return {
      provider: m.provider || fallbackProvider,
      id: m.id,
      name: m.name || m.id,
      ...(typeof m.description === 'string' && m.description ? { description: m.description.slice(0, 200) } : {}),
      ...(Array.isArray(m.inputModalities) ? { inputModalities: m.inputModalities } : {}),
      ...(reasoningEfforts ? { reasoningEfforts } : {}),
      ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    }
  }

  function formatCatalogPayload(catalog) {
    if (!catalog || typeof catalog !== 'object' || !Array.isArray(catalog.groups)) return null
    const defaultSelection = catalog.default && typeof catalog.default === 'object'
      ? {
          provider: catalog.default.provider,
          model: catalog.default.model,
          ...(typeof catalog.default.reasoningEffort === 'string' && catalog.default.reasoningEffort
            ? { reasoningEffort: catalog.default.reasoningEffort }
            : {}),
        }
      : null
    const providers = catalog.groups
      .filter(g => g && typeof g.id === 'string' && Array.isArray(g.models))
      .map(g => ({
        provider: g.id,
        displayName: g.name || g.id,
        models: g.models
          .filter(m => m && typeof m.id === 'string')
          .map(m => mapModelEntry(g.id, { ...m, provider: g.id })),
      }))
    return { ok: true, instanceId: registry.instanceId, available: true, defaultSelection, providers }
  }

  // --- Per-session context window limit (shared in-process with @frog755/dsh-context-limit) ---
  const contextLimitFile = () => {
    if (process.env.DSH_CONTEXT_LIMIT_FILE) return process.env.DSH_CONTEXT_LIMIT_FILE
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    return join(home, 'context-limits.json')
  }
  const getContextLimitState = () => {
    const st = globalThis.__dshContextLimitState || (globalThis.__dshContextLimitState = {
      limits: {},
      sessionLimits: {},
      declared: {},
      lastLog: undefined,
    })
    if (!st.limits || typeof st.limits !== 'object') st.limits = {}
    if (!st.sessionLimits || typeof st.sessionLimits !== 'object') st.sessionLimits = {}
    if (!st.declared || typeof st.declared !== 'object') st.declared = {}
    return st
  }
  const resolveSessionModelSelection = (sessionId, queryProvider, queryModel) => {
    if (queryProvider && queryModel) {
      return { provider: queryProvider, model: queryModel, source: 'query' }
    }
    try {
      const store = getOptionalService(ctx, 'sessions')
      const liveSession = store && typeof store.get === 'function' ? store.get(sessionId) : null
      if (liveSession) {
        if (typeof liveSession.requestHeader === 'function') {
          const hdr = liveSession.requestHeader()
          const cfg = hdr && hdr.config
          if (cfg && cfg.provider && cfg.model) {
            return { provider: cfg.provider, model: cfg.model, source: 'session' }
          }
        }
        const proj = getOptionalService(ctx, 'sessionProjections')
        if (proj && typeof proj.stateOf === 'function') {
          const sel = proj.stateOf(liveSession, 'modelSelection')
          const next = sel && typeof sel === 'object' ? (sel.pending || sel.lastUsed) : null
          if (next && next.provider && next.model) {
            return { provider: next.provider, model: next.model, source: 'session' }
          }
        }
      }
    } catch { /* fallback to default */ }
    try {
      const defSvc = getOptionalService(ctx, 'agentDefaultModel')
      const cur = defSvc && typeof defSvc.currentSelection === 'function' ? defSvc.currentSelection() : null
      if (cur && cur.provider && cur.model) {
        return { provider: cur.provider, model: cur.model, source: 'session-default' }
      }
    } catch { /* ignore */ }
    return { provider: null, model: null, source: 'none' }
  }
  const resolveDeclaredWindow = async (st, provider, model) => {
    if (!provider || !model) return null
    const key = `${provider}/${model}`
    if (typeof st.declared[key] === 'number' && st.declared[key] > 0) {
      return st.declared[key]
    }
    try {
      const llmSvc = getOptionalService(ctx, 'llm')
      if (llmSvc && typeof llmSvc.resolveModelInfo === 'function') {
        const info = await llmSvc.resolveModelInfo(provider, model)
        if (typeof st.declared[key] === 'number' && st.declared[key] > 0) {
          return st.declared[key]
        }
        const w = info?.context?.contextWindow
        if (typeof w === 'number' && w > 0) {
          st.declared[key] = w
          return w
        }
      }
    } catch { /* ignore */ }
    return null
  }
  const normalizeContextLimitValue = value => {
    if (value === null || value === undefined || value === '' || value === 0) return null
    const n = Number(value)
    if (!Number.isSafeInteger(n) || n <= 0) return undefined
    return n
  }

  register('context-limit', async (req, res) => {
    if (req.method === 'GET') {
      const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
      const sessionId = safeSessionId(url.searchParams.get('sessionId'))
      if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
      const queryProvider = (url.searchParams.get('provider') || '').trim()
      const queryModel = (url.searchParams.get('model') || '').trim()
      const st = getContextLimitState()
      const sel = resolveSessionModelSelection(sessionId, queryProvider, queryModel)
      const modelKey = sel.provider && sel.model ? `${sel.provider}/${sel.model}` : null
      const scopedKey = modelKey ? `${sessionId}:${modelKey}` : ''
      const declared = await resolveDeclaredWindow(st, sel.provider, sel.model)
      let limit = null
      let scope = 'default'
      if (scopedKey && Object.hasOwn(st.sessionLimits, scopedKey)) {
        limit = st.sessionLimits[scopedKey]
        scope = 'session'
      } else if (modelKey && st.limits[modelKey] !== undefined) {
        limit = st.limits[modelKey]
        scope = 'model'
      }
      return sendJson(res, 200, {
        ok: true,
        instanceId: registry.instanceId,
        sessionId,
        provider: sel.provider,
        model: sel.model,
        key: modelKey,
        limit,
        declared,
        scope,
      })
    }
    if (req.method === 'POST') {
      const body = await readJsonBody(req, MAX_CONFIG_BYTES)
      const sessionId = safeSessionId(body.sessionId)
      if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
      const queryProvider = typeof body.provider === 'string' ? body.provider.trim() : ''
      const queryModel = typeof body.model === 'string' ? body.model.trim() : ''
      const parsedLimit = normalizeContextLimitValue(body.limit)
      if (parsedLimit === undefined) {
        return sendError(res, 400, 'bad-request', 'limit must be a positive integer or null')
      }
      const st = getContextLimitState()
      const sel = resolveSessionModelSelection(sessionId, queryProvider, queryModel)
      if (!sel.provider || !sel.model) {
        return sendError(res, 400, 'model-unresolved', 'cannot resolve model for this session')
      }
      const modelKey = `${sel.provider}/${sel.model}`
      const scopedKey = `${sessionId}:${modelKey}`
      const declared = await resolveDeclaredWindow(st, sel.provider, sel.model)
      if (parsedLimit !== null && typeof declared === 'number' && declared > 0 && parsedLimit >= declared) {
        return sendError(res, 400, 'limit-exceeds-declared', `上下文上限须小于模型声明值 (${declared.toLocaleString('en-US')})`)
      }
      // Write strictly to sessionLimits so changes are isolated per session without polluting other sessions.
      await saveSessionLimit(contextLimitFile(), st, scopedKey, parsedLimit)
      return sendJson(res, 200, {
        ok: true,
        instanceId: registry.instanceId,
        sessionId,
        provider: sel.provider,
        model: sel.model,
        key: modelKey,
        limit: parsedLimit,
        declared,
        scope: 'session',
      })
    }
    res.setHeader('allow', 'GET, POST')
    return sendError(res, 405, 'method-not-allowed', 'GET or POST required')
  })

  register('models', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const fresh = url.searchParams.get('fresh') === '1'
    if (!fresh && cachedModelsPayload && Date.now() - cachedModelsAt < MODELS_CACHE_TTL_MS) {
      return sendJson(res, 200, cachedModelsPayload)
    }
    if (!modelsInFlight) {
      modelsInFlight = loadModels(catalogController.signal).finally(() => { modelsInFlight = null })
    }
    const payload = await modelsInFlight
    signal.throwIfAborted()
    return sendJson(res, 200, payload)
  })

  async function loadModels(signal) {
    signal.throwIfAborted()

    // 1. DSH 0.2.2+ direct sessionController.modelCatalog() (includes exact per-model reasoning.efforts).
    if (ctx.sessionController && typeof ctx.sessionController.modelCatalog === 'function') {
      try {
        const formatted = formatCatalogPayload(await ctx.sessionController.modelCatalog())
        if (formatted && formatted.providers.length > 0) {
          cachedModelsPayload = formatted
          cachedModelsAt = Date.now()
          return formatted
        }
      } catch {
        signal.throwIfAborted()
        // Fall through to gateway / llm service.
      }
    }

    // 2. Try typertGateway catalog endpoints (0.3.0+ uses models/catalog, 0.2.2 uses session/modelCatalog).
    const gateway = getOptionalService(ctx, 'typertGateway')
    if (gateway && typeof gateway.invoke === 'function') {
      const connection = getOptionalService(ctx, 'connection')
      const peer = connection && connection.browserPeer && typeof connection.browserPeer === 'object'
        ? connection.browserPeer
        : undefined
      for (const target of [
        { namespace: 'models', method: 'catalog' },
        { namespace: 'session', method: 'modelCatalog' },
      ]) {
        try {
          const catalog = await gateway.invoke({
            namespace: target.namespace,
            method: target.method,
            args: {},
            ...(signal ? { signal } : {}),
            ...(peer ? { peer } : {}),
          })
          const formatted = formatCatalogPayload(catalog)
          if (formatted && formatted.providers.length > 0) {
            cachedModelsPayload = formatted
            cachedModelsAt = Date.now()
            return formatted
          }
        } catch {
          signal.throwIfAborted()
          // Try next endpoint.
        }
      }
    }

    // 3. Fall back to llm service, enriching missing reasoning metadata via llm.resolveModelInfo().
    const llm = getOptionalService(ctx, 'llm')
    const defaultModelSvc = getOptionalService(ctx, 'agentDefaultModel')
    let defaultSelection = null
    try {
      if (defaultModelSvc && typeof defaultModelSvc.currentSelection === 'function') {
        defaultSelection = defaultModelSvc.currentSelection()
      }
    } catch {
      defaultSelection = null
    }
    if (!llm || typeof llm.listProviders !== 'function') {
      return { ok: true, instanceId: registry.instanceId, available: false, defaultSelection, providers: [] }
    }
    const rawProviders = llm.listProviders()
    const providers = await mapLimit(Array.isArray(rawProviders) ? rawProviders : [], 2, async info => {
      const id = info.provider || info.id
      let models = []
      try {
        models = await llm.listModels(id)
      } catch {
        signal.throwIfAborted()
        models = []
      }
      const mappedModels = await mapLimit(Array.isArray(models) ? models : [], 4, async m => {
        let enriched = m
        if (!extractReasoningEfforts(m) && typeof llm.resolveModelInfo === 'function' && m?.id) {
          try {
            const resolved = await llm.resolveModelInfo(id, m.id, signal)
            if (resolved && typeof resolved === 'object') enriched = { ...m, ...resolved }
          } catch {
            signal.throwIfAborted()
            // Keep base model info if adapter cannot resolve per-model reasoning.
          }
        }
        return mapModelEntry(id, enriched)
      }, signal)
      return {
        provider: id,
        displayName: info.displayName || info.name || id,
        models: mappedModels,
      }
    }, signal)
    signal.throwIfAborted()
    cachedModelsPayload = { ok: true, instanceId: registry.instanceId, available: true, defaultSelection, providers }
    cachedModelsAt = Date.now()
    return cachedModelsPayload
  }
  register('session/rename', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    if (!sessionId || !title || title.length > 200) {
      return sendError(res, 400, 'bad-request', 'sessionId and a non-empty title (<=200 chars) are required')
    }
    const result = await ctx.sessionController.rename({ sessionId, title })
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, sessionId, ...result })
  })
  register('session/fork', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    const reqBody = { sessionId }
    if (body.atSeq !== undefined) {
      if (!Number.isSafeInteger(body.atSeq) || body.atSeq < 0) {
        return sendError(res, 400, 'bad-request', 'atSeq must be a non-negative integer')
      }
      reqBody.atSeq = body.atSeq
    }
    const result = await ctx.sessionController.fork(reqBody)
    return sendJson(res, 201, { ok: true, instanceId: registry.instanceId, ...result })
  })
  register('session/select-model', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    const provider = typeof body.provider === 'string' ? body.provider.trim() : ''
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    if (!sessionId || !provider || !model) {
      return sendError(res, 400, 'bad-request', 'sessionId, provider and model are required')
    }
    const request = { sessionId, provider, model }
    if (typeof body.reasoningEffort === 'string' && body.reasoningEffort.trim()) {
      request.reasoningEffort = body.reasoningEffort.trim()
    }
    const result = await ctx.sessionController.selectModel(request)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, sessionId, ...result })
  })
  register('session/state', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const sessionId = safeSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    if (typeof ctx.sessionController.state !== 'function') {
      return sendError(res, 503, 'state-unavailable', 'session state service is unavailable')
    }
    const state = await ctx.sessionController.state({ sessionId }, signal)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, sessionId, state })
  })
  register('files/list', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const cwd = safeDirPath(url.searchParams.get('cwd') || '')
    const sub = url.searchParams.get('subpath') || ''
    const showHidden = url.searchParams.get('hidden') === '1'
    if (!cwd) return sendError(res, 400, 'bad-request', 'an absolute cwd is required')
    if (!(await isAllowedWorkspaceRoot(ctx, cwd, signal))) {
      return sendError(res, 403, 'path-outside-workspace', 'cwd is outside allowed workspaces')
    }
    const resolved = resolveInsideRoot(cwd, sub)
    if (!resolved || !(await verifyRealPathInsideRoot(resolved.root, resolved.target))) {
      return sendError(res, 403, 'path-outside-root', 'path escapes workspace root')
    }
    let dirents
    try {
      dirents = await readdir(resolved.target, { withFileTypes: true })
    } catch {
      return sendError(res, 404, 'directory-not-found', 'directory does not exist or is unreadable')
    }
    const filtered = dirents.filter(entry => {
      if (entry.name === '.git' || entry.name === 'node_modules') return showHidden
      return showHidden || !entry.name.startsWith('.')
    })
    filtered.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    const offset = Number(url.searchParams.get('offset') ?? 0)
    const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : null
    if (!Number.isSafeInteger(offset) || offset < 0
      || (limit !== null && (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000))) {
      return sendError(res, 400, 'bad-page-size', 'offset must be non-negative and limit must be 1-1000')
    }
    // Omitted limit preserves the original full-list response for older clients.
    const page = filtered.slice(offset, limit === null ? undefined : offset + limit)
    const entries = await mapLimit(page, 12, async entry => {
      const fullPath = join(resolved.target, entry.name)
      const isDir = entry.isDirectory()
      let size = 0
      if (!isDir) {
        try { size = (await stat(fullPath)).size } catch { size = 0 }
      }
      return {
        name: entry.name,
        path: fullPath,
        relativePath: relative(resolved.root, fullPath),
        kind: isDir ? 'dir' : 'file',
        size,
      }
    }, signal)
    const rel = relative(resolved.root, resolved.target)
    return sendJson(res, 200, {
      ok: true,
      instanceId: registry.instanceId,
      root: resolved.root,
      currentPath: resolved.target,
      relativePath: rel,
      parentRelativePath: rel ? (dirname(rel) === '.' ? '' : dirname(rel)) : null,
      total: filtered.length,
      nextOffset: offset + entries.length < filtered.length ? offset + entries.length : null,
      entries,
    })
  })
  register('files/read', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const cwd = safeDirPath(url.searchParams.get('cwd') || '')
    const filePath = url.searchParams.get('path') || ''
    if (!cwd || !filePath) return sendError(res, 400, 'bad-request', 'cwd and path are required')
    if (!(await isAllowedWorkspaceRoot(ctx, cwd, signal))) {
      return sendError(res, 403, 'path-outside-workspace', 'cwd is outside allowed workspaces')
    }
    const resolved = resolveInsideRoot(cwd, filePath)
    if (!resolved || !(await verifyRealPathInsideRoot(resolved.root, resolved.target))) {
      return sendError(res, 403, 'path-outside-root', 'file escapes workspace root')
    }
    let info
    try {
      info = await stat(resolved.target)
    } catch {
      return sendError(res, 404, 'file-not-found', 'file does not exist')
    }
    if (!info.isFile()) return sendError(res, 400, 'not-a-file', 'path is not a regular file')
    if (info.size > MAX_FILE_READ_BYTES) {
      return sendError(res, 413, 'file-too-large', `file exceeds ${MAX_FILE_READ_BYTES} bytes preview limit`)
    }
    const buf = await readFile(resolved.target)
    if (buf.includes(0)) return sendError(res, 415, 'binary-file', 'binary file preview is not supported')
    return sendJson(res, 200, {
      ok: true,
      instanceId: registry.instanceId,
      path: resolved.target,
      relativePath: relative(resolved.root, resolved.target),
      size: info.size,
      content: buf.toString('utf8'),
    })
  })
  register('git/overview', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const cwd = safeDirPath(url.searchParams.get('cwd') || '')
    if (!cwd) return sendError(res, 400, 'bad-request', 'an absolute cwd is required')
    const top = await runGit(cwd, ['rev-parse', '--show-toplevel'], signal)
    if (!top.ok) {
      return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, isRepo: false })
    }
    const status = await runGit(cwd, STATUS_ARGS, signal)
    if (!status.ok) return sendError(res, 500, 'git-error', status.message)
    const parsed = parseGitStatusPorcelain(status.stdout)
    return sendJson(res, 200, {
      ok: true,
      instanceId: registry.instanceId,
      isRepo: true,
      repoRoot: top.stdout.trim(),
      ...parsed,
    })
  })
  register('git/diff', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const cwd = safeDirPath(url.searchParams.get('cwd') || '')
    const filePath = url.searchParams.get('path') || ''
    const staged = url.searchParams.get('staged') === '1'
    if (!cwd) return sendError(res, 400, 'bad-request', 'an absolute cwd is required')
    const args = ['--literal-pathspecs', 'diff', ...(staged ? ['--cached'] : []), ...(filePath ? ['--', filePath] : [])]
    const out = await readGitDiff(cwd, args, signal, MAX_GIT_DIFF_CHARS)
    if (!out.ok) return sendError(res, 400, 'git-error', out.message)
    const truncated = out.truncated
    return sendJson(res, 200, {
      ok: true,
      instanceId: registry.instanceId,
      diff: truncated ? out.stdout.slice(0, MAX_GIT_DIFF_CHARS) : out.stdout,
      truncated,
    })
  })
  register('git/log', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const cwd = safeDirPath(url.searchParams.get('cwd') || '')
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 30) || 30))
    if (!cwd) return sendError(res, 400, 'bad-request', 'an absolute cwd is required')
    const out = await runGit(cwd, ['log', `-n${limit}`, '--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%cr'], signal)
    if (!out.ok) {
      return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, commits: [] })
    }
    const commits = out.stdout.split(/\r?\n/).filter(Boolean).map(line => {
      const [hash, shortHash, subject, author, relativeDate] = line.split('\x1f')
      return { hash, shortHash, subject, author, relativeDate }
    })
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, commits })
  })
  register('git/branches', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const cwd = safeDirPath(url.searchParams.get('cwd') || '')
    if (!cwd) return sendError(res, 400, 'bad-request', 'an absolute cwd is required')
    const out = await runGit(cwd, BRANCH_ARGS, signal)
    if (!out.ok) return sendError(res, 400, 'git-error', out.message)
    const { current, branches } = parseBranches(out.stdout)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, current, branches })
  })
  register('git/stage', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, 256 * 1024)
    const cwd = safeDirPath(body.cwd || '')
    if (!cwd) return sendError(res, 400, 'bad-request', 'an absolute cwd is required')
    const paths = Array.isArray(body.paths) ? body.paths.filter(p => typeof p === 'string' && p.length > 0 && !p.includes('\0')) : []
    const args = body.all === true ? ['add', '-A'] : paths.length > 0 ? ['--literal-pathspecs', 'add', '--', ...paths] : null
    if (!args) return sendError(res, 400, 'bad-request', 'paths or all:true is required')
    const out = await runGit(cwd, args, signal)
    if (!out.ok) return sendError(res, 400, 'git-error', out.message)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId })
  })
  register('git/unstage', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, 256 * 1024)
    const cwd = safeDirPath(body.cwd || '')
    if (!cwd) return sendError(res, 400, 'bad-request', 'an absolute cwd is required')
    const paths = Array.isArray(body.paths) ? body.paths.filter(p => typeof p === 'string' && p.length > 0 && !p.includes('\0')) : []
    const args = body.all === true ? ['reset', 'HEAD'] : paths.length > 0 ? ['--literal-pathspecs', 'reset', 'HEAD', '--', ...paths] : null
    if (!args) return sendError(res, 400, 'bad-request', 'paths or all:true is required')
    const out = await runGit(cwd, args, signal)
    if (!out.ok) return sendError(res, 400, 'git-error', out.message)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId })
  })
  register('git/commit', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, 256 * 1024)
    const cwd = safeDirPath(body.cwd || '')
    const message = typeof body.message === 'string' ? body.message.trim() : ''
    if (!cwd || !message || message.length > 4000) {
      return sendError(res, 400, 'bad-request', 'cwd and a non-empty commit message are required')
    }
    const out = await runGit(cwd, ['commit', '-m', message], signal)
    if (!out.ok) return sendError(res, 400, 'git-error', out.message)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, output: out.stdout.trim() })
  })
  register('git/checkout', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, 256 * 1024)
    const cwd = safeDirPath(body.cwd || '')
    const branch = typeof body.branch === 'string' ? body.branch.trim() : ''
    if (!cwd || !branch || branch.startsWith('-') || /[\s\0~^:?*[\]\\]/.test(branch)) {
      return sendError(res, 400, 'bad-request', 'cwd and a valid branch name are required')
    }
    const valid = await runGit(cwd, ['check-ref-format', '--branch', branch], signal)
    if (!valid.ok || valid.stdout.trim() !== branch) {
      return sendError(res, 400, 'bad-branch', 'a literal local branch name is required')
    }
    const status = await runGit(cwd, STATUS_ARGS, signal)
    if (!status.ok) return sendError(res, 400, 'git-error', status.message)
    const before = parseGitStatusPorcelain(status.stdout)
    if (before.staged.length || before.unstaged.length || before.untracked.length) {
      return sendError(res, 409, 'git-working-tree-dirty', '工作区有未提交的更改，请先提交或暂存到 stash，再切换分支。')
    }
    const args = body.create === true ? ['switch', '-c', branch] : ['switch', '--no-guess', branch]
    const out = await runGit(cwd, args, signal)
    if (!out.ok && /not a git command|unknown subcommand|不是一个 git 命令/i.test(out.message)) {
      return sendError(res, 501, 'git-switch-unavailable', '切换分支需要 Git 2.23 或更高版本。')
    }
    if (!out.ok) return sendError(res, 400, 'git-error', out.message)
    const actual = await runGit(cwd, ['symbolic-ref', '--short', 'HEAD'], signal)
    if (!actual.ok || actual.stdout.trim() !== branch) {
      return sendError(res, 409, 'git-branch-unconfirmed', '分支操作已执行，但无法确认当前分支，请刷新仓库状态。')
    }
    return sendJson(res, 200, {
      ok: true, instanceId: registry.instanceId, branch: actual.stdout.trim(), previousBranch: before.branch,
    })
  })
  register('session/new', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    if (Object.keys(body).some(key => !['sessionId', 'cwd', 'agentPreset', 'workspaceId'].includes(key))) {
      return sendError(res, 400, 'bad-request', 'only sessionId, cwd, workspaceId and agentPreset are accepted')
    }
    signal.throwIfAborted()
    const request = {}
    if (body.sessionId !== undefined) {
      const sessionId = safeSessionId(body.sessionId)
      if (!sessionId) return sendError(res, 400, 'bad-request', 'sessionId is invalid')
      request.sessionId = sessionId
    }
    if (body.workspaceId !== undefined) {
      if (typeof body.workspaceId !== 'string' || body.workspaceId.trim().length === 0 || body.workspaceId.length > 256) {
        return sendError(res, 400, 'bad-request', 'workspaceId is invalid')
      }
      request.workspaceId = body.workspaceId.trim()
    }
    if (body.cwd !== undefined) {
      if (typeof body.cwd !== 'string' || body.cwd.length === 0 || body.cwd.length > 4096 || body.cwd.includes('\0')) return sendError(res, 400, 'bad-request', 'cwd must be a non-empty string of at most 4096 characters without NUL')
      request.cwd = body.cwd
    }
    if (body.agentPreset !== undefined) {
      if (typeof body.agentPreset !== 'string' || body.agentPreset.length > 256 || body.agentPreset.includes('\0')) return sendError(res, 400, 'bad-request', 'agentPreset must be a string of at most 256 characters without NUL')
      request.agentPreset = body.agentPreset
    }
    // Resolve workspaceId from cwd if not explicitly supplied so the new session attaches to the desktop workspace.
    const wsRegistry = getOptionalService(ctx, 'workspaceRegistry')
    if (!request.workspaceId && request.cwd && wsRegistry) {
      try {
        const matched = typeof wsRegistry.resolveByPath === 'function'
          ? await wsRegistry.resolveByPath(request.cwd)
          : (typeof wsRegistry.list === 'function' ? wsRegistry.list().find(w => w.path === request.cwd) : null)
        if (matched && matched.id) {
          request.workspaceId = matched.id
        }
      } catch {
        // Proceed with cwd if workspace resolution fails.
      }
    }
    // DSH sessionController.create accepts workspaceId OR cwd, never both.
    if (request.workspaceId !== undefined && request.cwd !== undefined) {
      delete request.cwd
    }
    const created = await ctx.sessionController.create(request)
    if (request.workspaceId && created?.sessionId && wsRegistry) {
      try {
        if (typeof wsRegistry.attachSession === 'function') {
          await wsRegistry.attachSession(request.workspaceId, created.sessionId)
        } else if (typeof wsRegistry.addSession === 'function') {
          await wsRegistry.addSession(request.workspaceId, created.sessionId)
        }
      } catch {
        // Ignore if sessionController.create already attached it.
      }
    }
    return sendJson(res, 201, { ok: true, instanceId: registry.instanceId, ...created })
  })
  const commandCatalogCache = new Map()
  async function activateSessionForCatalog(sessionId) {
    if (typeof ctx.sessionController?.follow !== 'function') return false
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 2500)
    timer.unref?.()
    try {
      const stream = ctx.sessionController.follow({
        address: sessionAddress(sessionId),
        maxMessages: 1,
        assistantStream: false,
        activate: true,
      }, ctrl.signal)
      for await (const frame of stream) {
        if (frame) break
      }
      return true
    } catch {
      return false
    } finally {
      clearTimeout(timer)
      ctrl.abort()
    }
  }
  async function listSessionSkills(sessionId, signal) {
    try {
      const catalog = getOptionalService(ctx, 'sessionSkillCatalog')
      if (catalog && typeof catalog.list === 'function') {
        const res = await catalog.list({ sessionId }, signal)
        if (Array.isArray(res?.skills)) return res.skills
      }
    } catch {
      signal?.throwIfAborted()
      // Fall through to gateway.
    }
    try {
      const gateway = getOptionalService(ctx, 'typertGateway')
      if (gateway && typeof gateway.invoke === 'function') {
        const connection = getOptionalService(ctx, 'connection')
        const peer = connection && connection.browserPeer && typeof connection.browserPeer === 'object'
          ? connection.browserPeer
          : undefined
        const res = await gateway.invoke({
          namespace: 'skills',
          method: 'list',
          args: { sessionId },
          ...(signal ? { signal } : {}),
          ...(peer ? { peer } : {}),
        })
        if (Array.isArray(res?.skills)) return res.skills
      }
    } catch {
      signal?.throwIfAborted()
      // Ignore if skill catalog is not mounted.
    }
    return []
  }
  register('commands', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const sessionId = safeSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    const agent = await agentFor(ctx.sessionController, sessionId)
    let rawCommands = ctx.commands.list(agent)
    if (!Array.isArray(rawCommands) || rawCommands.length === 0) {
      if (await activateSessionForCatalog(sessionId)) {
        try {
          const activeAgent = await agentFor(ctx.sessionController, sessionId)
          rawCommands = ctx.commands.list(activeAgent)
        } catch {
          // Keep empty fallback.
        }
      }
    }
    const mapped = (Array.isArray(rawCommands) ? rawCommands : []).map(command => ({
      ...(command.definitionId === undefined ? {} : { definitionId: command.definitionId }),
      name: command.name,
      description: command.description,
      ...(command.input ? { input: command.input } : {}),
    }))
    const cacheKey = JSON.stringify([sessionId, agent?.presetId ?? null, agent?.catalogRevision ?? null])
    const now = Date.now()
    for (const [key, entry] of commandCatalogCache) {
      if (entry.until <= now) commandCatalogCache.delete(key)
    }
    if (mapped.length > 0) {
      if (commandCatalogCache.size >= 128) commandCatalogCache.delete(commandCatalogCache.keys().next().value)
      commandCatalogCache.set(cacheKey, { items: mapped, until: now + 20_000 })
    }
    const items = mapped.length > 0 ? mapped : commandCatalogCache.get(cacheKey)?.items ?? []
    const rawSkills = await listSessionSkills(sessionId, signal)
    const skills = (Array.isArray(rawSkills) ? rawSkills : [])
      .filter(s => s && typeof s.name === 'string' && s.name)
      .map(s => ({
        name: s.name,
        ...(typeof s.description === 'string' ? { description: s.description } : {}),
        ...(typeof s.whenToUse === 'string' ? { whenToUse: s.whenToUse } : {}),
        ...(typeof s.path === 'string' ? { path: s.path } : {}),
        ...(typeof s.modelInvocable === 'boolean' ? { modelInvocable: s.modelInvocable } : {}),
      }))
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, sessionId, items, skills, loading: mapped.length === 0 })
  })
  register('files/upload', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_BODY_BYTES)
    const cwd = safeDirPath(body.cwd || '')
    const rawName = typeof body.name === 'string' ? body.name.trim() : ''
    const dataBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64 : ''
    if (!cwd || !rawName || !dataBase64) {
      return sendError(res, 400, 'bad-request', 'cwd, name and dataBase64 are required')
    }
    if (!(await isAllowedWorkspaceRoot(ctx, cwd, signal))) {
      return sendError(res, 403, 'path-outside-workspace', 'cwd is outside allowed workspaces')
    }
    const safeName = rawName.replace(/[^A-Za-z0-9._\u4e00-\u9fff-]/g, '_').slice(0, 140) || `upload-${Date.now()}`
    const buf = Buffer.from(dataBase64, 'base64')
    if (buf.length === 0 || buf.length > 8 * 1024 * 1024) {
      return sendError(res, 413, 'file-too-large', 'file must be between 1 byte and 8MB')
    }
    const uploadDir = resolveInsideRoot(cwd, '.dsh-uploads')
    if (!uploadDir) return sendError(res, 403, 'path-outside-root', 'upload path escapes workspace root')
    await mkdir(uploadDir.target, { recursive: true })
    if (!(await verifyRealPathInsideRoot(uploadDir.root, uploadDir.target))) {
      return sendError(res, 403, 'path-outside-root', 'upload directory escapes workspace root')
    }
    const targetFile = join(uploadDir.target, `${randomUUID()}-${safeName}`)
    await writeFile(targetFile, buf, { flag: 'wx', mode: 0o600, signal })
    return sendJson(res, 201, {
      ok: true,
      instanceId: registry.instanceId,
      path: targetFile,
      relativePath: relative(uploadDir.root, targetFile),
      size: buf.length,
    })
  })
  const ALLOWED_IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
  const runSendOnce = createRequestCache()
  register('session/send', async (req, res, device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_BODY_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    const content = Array.isArray(body.content) ? body.content : []
    if (!sessionId || content.length === 0) {
      return sendError(res, 400, 'bad-request', 'sessionId and non-empty content are required')
    }
    let textBlockCount = 0
    for (const block of content) {
      if (!block || typeof block !== 'object') {
        return sendError(res, 400, 'bad-request', 'invalid content block')
      }
      if (block.type === 'text') {
        textBlockCount++
        if (textBlockCount > 1) {
          return sendError(res, 400, 'bad-request', 'at most one text block is allowed')
        }
        if (typeof block.text !== 'string' || !block.text.trim()) {
          return sendError(res, 400, 'bad-request', 'text block must be non-empty')
        }
      } else if (block.type === 'image') {
        if (!ALLOWED_IMAGE_MEDIA_TYPES.has(block.mediaType) || typeof block.data !== 'string' || !block.data) {
          return sendError(res, 400, 'bad-request', 'image block requires valid mediaType and base64 data')
        }
      } else {
        return sendError(res, 400, 'bad-request', `unsupported content block type: ${String(block.type)}`)
      }
    }
    const text = singleTextOf(content)
    if (body.requestId !== undefined && (typeof body.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId))) {
      return sendError(res, 400, 'bad-request', 'requestId must be a UUID')
    }
    if (text === null && content[0]?.type === 'text' && isSlashCommand(content[0].text)) {
      return sendError(res, 400, 'bad-request', 'slash commands must be sent as a single text block')
    }
    const sel = body.modelSelection
    if (sel != null && (typeof sel.provider !== 'string' || !sel.provider.trim()
      || typeof sel.model !== 'string' || !sel.model.trim())) {
      return sendError(res, 400, 'bad-model-selection', 'modelSelection requires provider and model')
    }
    const requestedModel = sel == null ? null : {
      provider: sel.provider.trim(), model: sel.model.trim(),
      ...(typeof sel.reasoningEffort === 'string' && sel.reasoningEffort.trim()
        ? { reasoningEffort: sel.reasoningEffort.trim() } : {}),
    }
    const mode = body.mode === 'steer' ? 'steer' : 'queue'
    const key = body.requestId ? `${device.deviceId}:${sessionId}:${body.requestId}` : ''
    const input = [content, requestedModel, mode, body.clientTimeZone ?? null]
    const response = await runSendOnce(key, input, async () => {
      signal.throwIfAborted()
      if (text !== null && isSlashCommand(text)) {
        const agent = await agentFor(ctx.sessionController, sessionId)
        signal.throwIfAborted()
        const execution = await ctx.commands.execute(agent, text, [], signal)
        if (execution) {
          return { status: 200, body: {
            ok: true, instanceId: registry.instanceId, kind: 'command',
            commandId: execution.commandId, result: execution.result,
          } }
        }
        const token = text.trim().slice(1).split(/\s+/)[0].toLowerCase()
        const skills = await listSessionSkills(sessionId, signal)
        if (!skills.some(s => typeof s?.name === 'string' && s.name.toLowerCase() === token)) {
          throw Object.assign(new Error('unknown slash command'), { statusCode: 404, code: 'command-not-found' })
        }
      }
      if (requestedModel) {
        if (typeof ctx.sessionController.selectModel !== 'function') {
          throw Object.assign(new Error('当前 DSH 版本不支持切换模型'), {
            statusCode: 409, code: 'model-selection-unsupported',
          })
        }
        signal.throwIfAborted()
        const selection = await ctx.sessionController.selectModel({ sessionId, ...requestedModel })
        if (selection?.error || selection?.ok === false) {
          throw Object.assign(new Error('模型切换失败，消息未发送'), {
            statusCode: 409, code: 'model-selection-failed',
          })
        }
      }
      signal.throwIfAborted()
      const requestId = nativeRequestId(device.deviceId, body.requestId)
      const result = await ctx.sessionController.prompt({
        requestId, sessionId, mode, content,
        ...(typeof body.clientTimeZone === 'string' ? { clientTimeZone: body.clientTimeZone } : {}),
      }, signal)
      return { status: 202, body: {
        ok: true, instanceId: registry.instanceId, kind: 'prompt', ...result, requestId,
        requestedModel, effectiveModel: result?.effectiveModel ?? null, fallbackUsed: result?.fallbackUsed ?? null,
      } }
    })
    signal.throwIfAborted()
    return sendJson(res, response.status, response.body)
  })
  register('session/follow', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const sessionId = safeSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    const requestedMax = Number(url.searchParams.get('maxMessages') || 50)
    if (!Number.isSafeInteger(requestedMax) || requestedMax < 1) {
      return sendError(res, 400, 'bad-page-size', 'maxMessages must be a positive integer')
    }
    mobileSessions.set(sessionId, (mobileSessions.get(sessionId) || 0) + 1)
    let keepaliveTimer = null
    const HEARTBEAT_MS = 15_000
    try {
      req.socket?.setNoDelay?.(true)
      req.socket?.setTimeout?.(0)
      req.socket?.setKeepAlive?.(true, HEARTBEAT_MS)
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        'x-dsh-heartbeat-ms': String(HEARTBEAT_MS),
      })
      res.flushHeaders?.()
      // Send an immediate frame so HTTP/2 proxies (Cloudflare/Nginx) and Android OkHttp flush the stream right away.
      const heartbeat = () => ({
        event: 'session/heartbeat', data: { type: 'session/heartbeat', sessionId, at: Date.now() }, signal,
      })
      await writeSseEvent(res, heartbeat())
      keepaliveTimer = startSseHeartbeat(res, heartbeat, HEARTBEAT_MS)
      const stream = ctx.sessionController.follow({
        address: sessionAddress(sessionId),
        maxMessages: Math.min(200, requestedMax),
        assistantStream: true,
      }, signal)
      for await (const frame of stream) {
        const id = frame.type === 'event' ? frame.event.seq : frame.type === 'snapshot' ? frame.cursor : undefined
        await writeSseEvent(res, {
          id,
          event: frame.type,
          data: frame,
          signal,
          maxBytes: MAX_STREAM_FRAME_BYTES,
          drainTimeoutMs: DEFAULT_SSE_DRAIN_TIMEOUT_MS,
        })
      }
      if (!res.destroyed && !res.writableEnded) res.end()
    } finally {
      if (keepaliveTimer) clearInterval(keepaliveTimer)
      leaveMobileSession(sessionId)
    }
  })
  register('session/messages', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const sessionId = safeSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    const before = url.searchParams.get('beforeSeq')
    const beforeSeq = before === null ? undefined : Number(before)
    if (beforeSeq !== undefined && (!Number.isSafeInteger(beforeSeq) || beforeSeq < 0 || Object.is(beforeSeq, -0))) {
      return sendError(res, 400, 'bad-cursor', 'beforeSeq must be a non-negative integer')
    }
    const through = url.searchParams.get('throughSeq')
    const throughSeq = through === null ? undefined : Number(through)
    if (throughSeq !== undefined && (!Number.isSafeInteger(throughSeq) || throughSeq < -1 || Object.is(throughSeq, -0))) {
      return sendError(res, 400, 'bad-cursor', 'throughSeq must be an integer greater than or equal to -1')
    }
    const requestedMax = Number(url.searchParams.get('maxMessages') || 50)
    if (!Number.isSafeInteger(requestedMax) || requestedMax < 1) {
      return sendError(res, 400, 'bad-page-size', 'maxMessages must be a positive integer')
    }
    const page = await ctx.sessionController.events({
      address: sessionAddress(sessionId),
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
      ...(throughSeq === undefined ? {} : { throughSeq }),
      maxMessages: Math.min(200, requestedMax),
    }, signal)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, ...page })
  })
  register('session/stop', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, ...ctx.sessionController.cancel({ sessionId }) })
  })
  register('interactions', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const sessionId = safeSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    const items = [...pendingInteractions.values()].map(item => item.value).filter(item => item.sessionId === sessionId)
    const seenCallIds = new Set(items.map(item => item.callId).filter(Boolean))
    if (typeof ctx.sessionController?.state === 'function') {
      try {
        const state = await ctx.sessionController.state({ sessionId }, signal)
        const activeQuestions = state?.projections?.values?.userQuestions?.active
        if (Array.isArray(activeQuestions)) {
          for (const entry of activeQuestions) {
            const callId = safeCallId(entry?.callId)
            if (!callId || seenCallIds.has(callId)) continue
            const questions = Array.isArray(entry?.questions) ? entry.questions.map(publicQuestion).filter(q => q.id && q.question) : []
            if (questions.length === 0) continue
            seenCallIds.add(callId)
            items.push({
              interactionId: `q:${callId}`,
              kind: 'question',
              sessionId,
              callId,
              createdAt: Date.now(),
              questions,
            })
          }
        }
      } catch {
        // Best-effort projection lookup; keep in-memory pendingInteractions.
      }
    }
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, sessionId, items })
  })
  register('interactions/respond', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, 256 * 1024)
    const sessionId = safeSessionId(body.sessionId)
    if (typeof body.interactionId !== 'string' || !sessionId
      || Object.keys(body).some(key => !['interactionId', 'sessionId', 'outcome', 'answer'].includes(key))) {
      return sendError(res, 400, 'bad-request', 'interactionId, sessionId and a valid outcome or answer are required')
    }
    const pending = pendingInteractions.get(body.interactionId)
    if (!pending) {
      if (body.interactionId.startsWith('q:')) {
        const callId = safeCallId(body.interactionId.slice(2))
        if (!callId || !validAnswerShape(body.answer)) {
          return sendError(res, 400, 'bad-answer', 'answer must contain valid structured question responses')
        }
        signal.throwIfAborted()
        const accepted = ctx.userQuestions.answer(await agentFor(ctx.sessionController, sessionId), callId, body.answer)
        if (!accepted) return sendError(res, 409, 'interaction-expired', 'question is no longer pending')
        return sendJson(res, 200, {
          ok: true,
          instanceId: registry.instanceId,
          sessionId,
          interactionId: body.interactionId,
          accepted: true,
        })
      }
      return sendError(res, 409, 'interaction-expired', 'interaction is no longer pending')
    }
    if (pending.value.sessionId !== sessionId) return sendError(res, 403, 'interaction-session-mismatch', 'interaction belongs to another Session')
    signal.throwIfAborted()
    if (pending.value.kind === 'approval') {
      if (Object.keys(body).some(key => !['interactionId', 'sessionId', 'outcome'].includes(key))
        || !['allowed-once', 'rejected', 'cancelled'].includes(body.outcome)) {
        return sendError(res, 400, 'bad-answer', 'approval outcome is invalid')
      }
      if (!pending.finish(body.outcome)) return sendError(res, 409, 'interaction-expired', 'interaction is no longer pending')
    } else {
      if (Object.keys(body).some(key => !['interactionId', 'sessionId', 'answer'].includes(key))
        || !validQuestionAnswer(pending.value.questions, body.answer)) {
        return sendError(res, 400, 'bad-answer', 'answer must contain exactly one valid entry per question')
      }
      if (!pending.finish(body.answer)) return sendError(res, 409, 'interaction-expired', 'interaction is no longer pending')
    }
    return sendJson(res, 200, {
      ok: true,
      instanceId: registry.instanceId,
      sessionId,
      interactionId: body.interactionId,
      ...(pending.value.kind === 'approval' ? { outcome: body.outcome } : { accepted: true }),
    })
  })
  register('question/answer', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, 256 * 1024)
    const sessionId = safeSessionId(body.sessionId)
    const callId = safeCallId(body.callId)
    if (!sessionId || !callId || !validAnswerShape(body.answer)
      || Object.keys(body).some(key => !['sessionId', 'callId', 'answer'].includes(key))) {
      return sendError(res, 400, 'bad-request', 'sessionId, callId and a structured answer are required')
    }
    signal.throwIfAborted()
    const accepted = ctx.userQuestions.answer(await agentFor(ctx.sessionController, sessionId), callId, body.answer)
    if (!accepted) return sendError(res, 409, 'question-expired', 'question is no longer continued')
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, sessionId, callId })
  })
  register('terminals', async (req, res) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const sessionId = safeSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    const controller = getTerminalController(ctx, res)
    if (!controller) return
    const items = controller.list(sessionId)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, sessionId, items })
  })
  register('terminal/env', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const sessionId = safeSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    const controller = getTerminalController(ctx, res)
    if (!controller) return
    const agent = await agentFor(ctx.sessionController, sessionId)
    const environment = controller.environment(agent, signal)
    const shells = typeof controller.shells === 'function' ? await controller.shells(agent, signal) : []
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, sessionId, environment, shells })
  })
  register('terminal/new', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    if (Object.keys(body).some(key => !['sessionId', 'terminalId', 'cols', 'rows', 'shellPath'].includes(key))) {
      return sendError(res, 400, 'bad-request', 'only sessionId, terminalId, cols, rows and shellPath are accepted')
    }
    const sessionId = safeSessionId(body.sessionId)
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    const terminalId = body.terminalId === undefined ? randomUUID() : safeTerminalId(body.terminalId)
    if (!terminalId) return sendError(res, 400, 'bad-request', 'terminalId is invalid')
    const cols = body.cols === undefined ? 80 : body.cols
    const rows = body.rows === undefined ? 24 : body.rows
    if (!Number.isSafeInteger(cols) || cols < 2 || cols > 500 || !Number.isSafeInteger(rows) || rows < 1 || rows > 200) {
      return sendError(res, 400, 'bad-request', 'cols must be 2-500 and rows must be 1-200')
    }
    if (body.shellPath !== undefined && (typeof body.shellPath !== 'string' || body.shellPath.length === 0 || body.shellPath.length > 1024 || body.shellPath.includes('\0'))) {
      return sendError(res, 400, 'bad-request', 'shellPath is invalid')
    }
    const controller = getTerminalController(ctx, res)
    if (!controller) return
    const agent = await agentFor(ctx.sessionController, sessionId)
    const terminal = await controller.create(agent, {
      id: terminalId,
      cols,
      rows,
      ...(body.shellPath === undefined ? {} : { shellPath: body.shellPath }),
    }, signal)
    return sendJson(res, 201, { ok: true, instanceId: registry.instanceId, sessionId, terminal })
  })
  register('terminal/rename', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    const terminalId = safeTerminalId(body.terminalId)
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    if (!sessionId || !terminalId || title.length === 0 || title.length > 120
      || Object.keys(body).some(key => !['sessionId', 'terminalId', 'title'].includes(key))) {
      return sendError(res, 400, 'bad-request', 'sessionId, terminalId and a 1-120 character title are required')
    }
    const controller = getTerminalController(ctx, res)
    if (!controller) return
    const agent = await agentFor(ctx.sessionController, sessionId)
    controller.rename(agent, terminalId, title)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, sessionId, terminalId, title })
  })
  register('terminal/close', async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_CONFIG_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    const terminalId = safeTerminalId(body.terminalId)
    if (!sessionId || !terminalId || Object.keys(body).some(key => !['sessionId', 'terminalId'].includes(key))) {
      return sendError(res, 400, 'bad-request', 'sessionId and terminalId are required')
    }
    const controller = getTerminalController(ctx, res)
    if (!controller) return
    const agent = await agentFor(ctx.sessionController, sessionId)
    await controller.close(agent, terminalId)
    for (const [attachmentId, attachment] of terminalAttachments) {
      if (attachment.sessionId === sessionId && attachment.terminalId === terminalId) {
        attachment.queue.close()
        terminalAttachments.delete(attachmentId)
      }
    }
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, sessionId, terminalId })
  })
  register('terminal/follow', async (req, res, device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const sessionId = safeSessionId(url.searchParams.get('sessionId'))
    const terminalId = safeTerminalId(url.searchParams.get('terminalId'))
    if (!sessionId || !terminalId) return sendError(res, 400, 'bad-request', 'sessionId and terminalId are required')
    const controller = getTerminalController(ctx, res)
    if (!controller) return
    const agent = await agentFor(ctx.sessionController, sessionId)
    const attachmentId = randomUUID()
    const queue = createInputQueue()
    const attachment = { deviceId: device.deviceId, sessionId, terminalId, queue, sequence: 0 }
    terminalAttachments.set(attachmentId, attachment)
    const invocation = { signal, uplink: () => queue }
    let keepaliveTimer = null
    const HEARTBEAT_MS = 15_000
    try {
      req.socket?.setNoDelay?.(true)
      req.socket?.setTimeout?.(0)
      req.socket?.setKeepAlive?.(true, HEARTBEAT_MS)
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        'x-dsh-heartbeat-ms': String(HEARTBEAT_MS),
      })
      res.flushHeaders?.()
      keepaliveTimer = startSseHeartbeat(res, () => ({ comment: 'keepalive', signal }), HEARTBEAT_MS)
      await writeSseEvent(res, {
        event: 'attached',
        data: { attachmentId, sessionId, terminalId },
        signal,
        maxBytes: MAX_STREAM_FRAME_BYTES,
        drainTimeoutMs: DEFAULT_SSE_DRAIN_TIMEOUT_MS,
      })
      const receiver = attachTerminalReceiver(ctx, controller, invocation)
      const stream = receiver.attach(agent, terminalId, signal)
      for await (const frame of stream) {
        await writeSseEvent(res, {
          id: typeof frame.sequence === 'number' ? frame.sequence : undefined,
          event: frame.type,
          data: frame,
          signal,
          maxBytes: MAX_STREAM_FRAME_BYTES,
          drainTimeoutMs: DEFAULT_SSE_DRAIN_TIMEOUT_MS,
        })
      }
      if (!res.destroyed && !res.writableEnded) res.end()
    } finally {
      if (keepaliveTimer) clearInterval(keepaliveTimer)
      queue.close()
      terminalAttachments.delete(attachmentId)
    }
  })
  register('terminal/input', async (req, res, device) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, 6 * MAX_TERMINAL_INPUT_BYTES + MAX_CONFIG_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    const terminalId = safeTerminalId(body.terminalId)
    const attachmentId = typeof body.attachmentId === 'string' ? body.attachmentId : ''
    if (!sessionId || !terminalId || !attachmentId) {
      return sendError(res, 400, 'bad-request', 'sessionId, terminalId and attachmentId are required')
    }
    const attachment = terminalAttachments.get(attachmentId)
    if (!attachment || attachment.sessionId !== sessionId || attachment.terminalId !== terminalId) {
      return sendError(res, 409, 'terminal-detached', 'terminal attachment is no longer active')
    }
    if (attachment.deviceId !== device.deviceId) {
      return sendError(res, 403, 'device-owner-required', 'only the attached device may send terminal input')
    }
    if (body.type === 'write') {
      if (Object.keys(body).some(key => !['sessionId', 'terminalId', 'attachmentId', 'type', 'data', 'typed'].includes(key))
        || typeof body.data !== 'string' || Buffer.byteLength(body.data, 'utf8') > MAX_TERMINAL_INPUT_BYTES
        || (body.typed !== undefined && typeof body.typed !== 'boolean')) {
        return sendError(res, 400, 'bad-request', 'write input requires string data within the size limit')
      }
      const sequence = attachment.sequence + 1
      attachment.queue.push({ type: 'write', sequence, data: body.data, ...(body.typed === undefined ? {} : { typed: body.typed }) })
      attachment.sequence = sequence
      return sendJson(res, 202, { ok: true, attachmentId, sequence })
    }
    if (body.type === 'resize') {
      if (Object.keys(body).some(key => !['sessionId', 'terminalId', 'attachmentId', 'type', 'cols', 'rows'].includes(key))
        || !Number.isSafeInteger(body.cols) || body.cols < 2 || body.cols > 500
        || !Number.isSafeInteger(body.rows) || body.rows < 1 || body.rows > 200) {
        return sendError(res, 400, 'bad-request', 'resize requires cols (2-500) and rows (1-200)')
      }
      const sequence = attachment.sequence + 1
      attachment.queue.push({ type: 'resize', sequence, cols: body.cols, rows: body.rows })
      attachment.sequence = sequence
      return sendJson(res, 202, { ok: true, attachmentId, sequence })
    }
    return sendError(res, 400, 'bad-request', 'type must be write or resize')
  })

  const cert = rawConfig.tlsCertFile ? await readFile(rawConfig.tlsCertFile) : undefined
  const key = rawConfig.tlsKeyFile ? await readFile(rawConfig.tlsKeyFile) : undefined
  certificatePin = cert ? new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase() : null
  if (cert && key) {
    const certificatePublicKey = new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })
    const { createPrivateKey, createPublicKey } = await import('node:crypto')
    const privatePublicKey = createPublicKey(createPrivateKey(key)).export({ type: 'spki', format: 'der' })
    if (!certificatePublicKey.equals(privatePublicKey)) throw new Error('TLS private key does not match the configured certificate')
  }
  try {
    eventDisposers.push(ctx.on('approval/request', async (request, next) => {
      const sessionId = safeSessionId(request.agent?.id)
      if (!sessionId || !mobileSessions.has(sessionId)) return next()
      const value = await waitForMobileInteraction('approval', sessionId, {
        toolName: typeof request.toolName === 'string' ? request.toolName : '',
        ...(typeof request.callId === 'string' ? { callId: request.callId } : {}),
        ...(typeof request.reason === 'string' ? { reason: request.reason } : {}),
      }, request.signal)
      return value === delegate ? next() : value
    }))
    eventDisposers.push(ctx.on('user-questions/request', async (request, next) => {
      const sessionId = safeSessionId(request.agent?.id)
      if (!sessionId || !mobileSessions.has(sessionId)) return next()
      const questions = Array.isArray(request.questions) ? request.questions.map(publicQuestion) : []
      if (questions.length === 0) return next()
      const value = await waitForMobileInteraction('question', sessionId, {
        questions,
        ...(request.wait?.callId ? { callId: request.wait.callId } : {}),
      }, request.signal)
      return value === delegate ? next() : value
    }))
  } catch (error) {
    for (const dispose of eventDisposers.splice(0).reverse()) {
      try { dispose() } catch { /* release previously registered answerers */ }
    }
    throw error
  }
  const dispatcher = (req, res) => {
    let path
    try { path = new URL(req.url || '/', 'http://dsh-native-bridge.invalid').pathname } catch {
      return sendError(res, 400, 'bad-url', 'request URL is invalid')
    }
    const action = routes.get(path)
    if (!action) return sendError(res, 404, 'not-found', 'route was not found')
    return action(req, res)
  }
  const hasRemoteStream = registerRemoteStream(ctx, dispatcher)
  const remote = await createRemoteHost(credentials, uiPrefs.displayName || registry.instanceId, dispatcher)
  let configuring = false
  const webRemoteHandler = async (req, res) => {
    if (!allowMethod(req, res, 'POST')) return
    if (!isLoopbackRequest(req) || req.headers['x-tether-action'] !== 'remote' ||
        (req.headers.origin && !['http://', 'https://'].some(scheme => req.headers.origin === scheme + req.headers.host))) {
      return sendError(res, 403, 'loopback-required', '请在本机控制台操作')
    }
    if (configuring) return sendError(res, 409, 'busy', '请等待上次操作完成')
    configuring = true
    try {
      const body = await readJsonBody(req, MAX_CONFIG_BYTES)
      const result = await remote.configure(body)
      if (result) return sendJson(res, 200, { ok: true, ...result })
      return sendJson(res, 200, await buildWebStatusPayload())
    } catch (error) {
      const message = error.status || error.message?.startsWith('DSH Remote') ? error.message : '请检查网络、登录信息和 Node.js 版本（需要 22 或以上）'
      return sendError(res, 400, 'remote-config', message)
    } finally { configuring = false }
  }
  const listener = cert && key
    ? createSecureServer({ cert, key, minVersion: 'TLSv1.2' }, dispatcher)
    : createServer(dispatcher)
  const extraListeners = []
  let closed = false
  const closeServer = () => Promise.all([listener, ...extraListeners].map(srv => new Promise(resolve => {
    if (srv.listening) {
      srv.close(() => resolve())
      srv.closeIdleConnections?.()
    } else {
      resolve()
    }
  }))).then(() => {
    closed = true
  })
  const sockets = new Set()
  const attachServerEvents = srv => {
    // Keep upstream relay connections warm past Nginx keepalive_timeout (600s) so idle
    // pauses do not trigger repeated SSH CHANNEL_OPEN + TLS handshakes across WAN.
    srv.keepAliveTimeout = 610_000
    srv.headersTimeout = 620_000
    srv.on('connection', socket => {
      socket.setNoDelay?.(true)
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
    })
    srv.on('error', onListenerError)
  }
  const onListenerError = error => ctx.logger?.warn?.(`dsh-native-bridge listener error: ${error?.name || 'Error'}`)
  attachServerEvents(listener)
  const disposeRoutes = () => {
    for (const dispose of routeDisposers.splice(0)) {
      try { dispose() } catch (error) {
        ctx.logger?.warn?.(`dsh-native-bridge route cleanup failed (${error?.name || 'Error'})`)
      }
    }
  }
  const disposeEventListeners = () => {
    for (const dispose of eventDisposers.splice(0).reverse()) {
      try { dispose() } catch (error) {
        ctx.logger?.warn?.(`dsh-native-bridge event cleanup failed (${error?.name || 'Error'})`)
      }
    }
  }
  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    remote.stop()
    catalogController.abort()
    commandCatalogCache.clear()
    qrCache = null
    disposeEventListeners()
    for (const pending of pendingInteractions.values()) pending.finish(delegate)
    pendingInteractions.clear()
    mobileSessions.clear()
    for (const attachment of terminalAttachments.values()) attachment.queue.close()
    terminalAttachments.clear()
    phoneMcp.close()
    disposeRoutes()
    for (const controller of activeRequests.keys()) controller.abort()
    const closing = closeServer()
    await pairingQueue
    await persistQueue.catch(() => {})
    for (const socket of sockets) socket.destroy()
    await closing
    listener.off('error', onListenerError)
  }
  try {
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: route('pairing-code'),
      auth: 'anonymous',
      handler: pairingCodeHandler,
    }))
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: '/tether',
      auth: 'anonymous',
      handler: webUiPageHandler,
    }))
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: route('ui'),
      auth: 'anonymous',
      handler: webUiPageHandler,
    }))
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: route('web/status'),
      auth: 'anonymous',
      handler: webStatusHandler,
    }))
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: route('web/pairing-code/rotate'),
      auth: 'anonymous',
      handler: webRotateHandler,
    }))
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: route('web/devices/revoke'),
      auth: 'anonymous',
      handler: webRevokeDeviceHandler,
    }))
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: route('web/remote'),
      auth: 'anonymous',
      handler: webRemoteHandler,
    }))
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: route('web/config'),
      auth: 'anonymous',
      handler: webConfigHandler,
    }))
    routeDisposers.push(webServer.register({
      kind: 'exact',
      path: '/tether/mcp',
      auth: 'anonymous',
      handler: (req, res) => phoneMcp.handleMcpRequest(req, res),
    }))
    await new Promise((resolve, reject) => {
      const onError = error => { listener.off('listening', onListening); reject(error) }
      const onListening = () => { listener.off('error', onError); resolve() }
      listener.once('error', onError)
      listener.once('listening', onListening)
      listener.listen(rawConfig.listenPort, rawConfig.listenHost)
    })

    // Bind optional extra private/overlay interfaces (e.g. EasyTier 10.91.91.91) on the same port.
    const extras = Array.isArray(rawConfig.extraListenHosts) ? rawConfig.extraListenHosts : []
    for (const extraHost of extras) {
      if (!extraHost || extraHost === rawConfig.listenHost) continue
      if (!isIP(extraHost) || !isPrivateRemoteAddress(extraHost) || !isHostInterface(extraHost)) {
        ctx.logger?.warn?.(`[dsh-native-bridge] skipping unavailable extraListenHost=${extraHost}`)
        continue
      }
      const extraSrv = cert && key
        ? createSecureServer({ cert, key, minVersion: 'TLSv1.2' }, dispatcher)
        : createServer(dispatcher)
      attachServerEvents(extraSrv)
      try {
        await new Promise((resolve, reject) => {
          const onError = err => { extraSrv.off('listening', onListening); reject(err) }
          const onListening = () => { extraSrv.off('error', onError); resolve() }
          extraSrv.once('error', onError)
          extraSrv.once('listening', onListening)
          extraSrv.listen(rawConfig.listenPort, extraHost)
        })
        extraListeners.push(extraSrv)
        boundHosts.push(extraHost)
        ctx.logger?.info?.(`[dsh-native-bridge] instance=${registry.instanceId} extra_listening=${extraHost}:${rawConfig.listenPort}`)
      } catch (err) {
        ctx.logger?.warn?.(`[dsh-native-bridge] failed to bind extraListenHost=${extraHost}: ${err?.message || err}`)
      }
    }
  } catch (error) {
    await cleanup()
    throw error
  }

  const address = listener.address()
  ctx.logger?.info?.(`[dsh-native-bridge] instance=${registry.instanceId} listening=${rawConfig.listenHost}:${address.port} tls=${Boolean(cert)}`)
  try {
    ctx.effect(() => cleanup, 'dsh-native-bridge dedicated mobile listener')
  } catch (error) {
    await cleanup()
    throw error
  }
}

export default { apply, inject, Config }
