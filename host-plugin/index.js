import { createServer } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { randomUUID, X509Certificate } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { networkInterfaces } from 'node:os'
import { isIP } from 'node:net'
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
  sessionAddress,
  singleTextOf,
  tokenHash,
  writeSseEvent,
} from './core.js'

const RECORD_KEY_SCOPE = ['dsh', 'native', 'bridge'].join('-')
const RECORD_KEY_ID = 'pairing'
const MAX_BODY_BYTES = 2 * 1024 * 1024
const MAX_STREAM_FRAME_BYTES = 2 * 1024 * 1024
const MAX_TERMINAL_INPUT_BYTES = 64 * 1024
const DEFAULT_SSE_DRAIN_TIMEOUT_MS = 5000

export const inject = ['commands', 'credentials', 'sessionController', 'userQuestions', 'webServer']

export const Config = z.object({
  instanceId: z.string().default('').description('Stable, per-profile identifier. Empty creates one on first start.'),
  listenHost: z.string().default('127.0.0.1').description('One exact local IPv4/IPv6 address; use the EasyTier virtual IP for the phone-facing bridge.'),
  listenPort: z.number().default(39841).description('Dedicated mobile bridge port; configure a different port in every DSH profile.'),
  tlsCertFile: z.string().default('').description('PEM certificate chain file required when listenHost is not loopback.'),
  tlsKeyFile: z.string().default('').description('PEM private key file required when listenHost is not loopback; the key is never sent to the app.'),
  pairingCode: z.string().default('').description('Optional eight-digit initial code. Empty generates a code retrievable on loopback.'),
  pairingPepperRef: z.string().default('DSH_NATIVE_BRIDGE_PAIRING_PEPPER').description('CredentialRef that must resolve a 32-byte hex secret from the process environment; not stored with pairing records.'),
  routePrefix: z.string().default(DEFAULT_ROUTE_PREFIX).description('HTTP API prefix; also used for the loopback code route on the DSH web server.'),
  pairingCodeTtlMs: z.number().default(300_000).description('Lifetime of the current one-use pairing code.'),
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

async function resolvePairingPepper(credentials, refName) {
  const { credentialRef } = await import('@deepseek-ai/dsh-credentials')
  const resolved = await credentials.resolve(credentialRef(refName))
  if (!resolved || resolved.source !== 'env' || !/^[a-f0-9]{64}$/i.test(resolved.value)) {
    throw new Error(`pairingPepperRef must resolve a 32-byte hex secret from the process environment (${refName})`)
  }
  return Buffer.from(resolved.value, 'hex')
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
  if (!loopback && (!rawConfig.tlsCertFile || !rawConfig.tlsKeyFile)) {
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
  const pairingPepper = await resolvePairingPepper(credentials, rawConfig.pairingPepperRef)
  const registry = new PairingRegistry({ instanceId, pairingCode: rawConfig.pairingCode, pairingPepper, record: stored })
  if (stored?.kind === 'grant' && stored.payload?.version >= 2
    && stored.payload.pairingPepperFingerprint !== registry.pepperFingerprint()) {
    throw new Error('pairing pepper changed or is unavailable; restore the original process-environment secret before starting this bridge')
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
  let persistedRecord = stored
  const currentRecord = () => {
    const record = registry.toRecord()
    record.payload.activePairingCodeHash = pairingCode ? registry.codeHash(pairingCode) : ''
    record.payload.activePairingCodeExpiresAt = pairingCodeExpiresAt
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
    pairingCodeExpiresAt = Date.now() + rawConfig.pairingCodeTtlMs
    rotateCode = false
  }
  const snapshotState = () => ({
    record: registry.toRecord(),
    pairingCode,
    pairingCodeExpiresAt,
    rotateCode,
  })
  const restoreState = snapshot => {
    registry.restore(snapshot.record, snapshot.pairingCode)
    pairingCode = snapshot.pairingCode
    pairingCodeExpiresAt = snapshot.pairingCodeExpiresAt
    rotateCode = snapshot.rotateCode
  }
  expireCode()
  await persist()

  const prefix = rawConfig.routePrefix.replace(/\/$/, '') || DEFAULT_ROUTE_PREFIX
  const route = suffix => routeFor(prefix, suffix)
  let certificatePin = null
  const routeDisposers = []
  const pairingCodeHandler = async (req, res) => {
    if (req.method !== 'GET') return sendError(res, 405, 'method-not-allowed', 'GET is required')
    if (!isLoopbackRequest(req)) return sendError(res, 403, 'loopback-required', 'pairing code can only be read on the Host machine')
    try {
      return await serializePairing(async () => {
        const snapshot = snapshotState()
        expireCode()
        if (snapshot.pairingCode !== pairingCode || snapshot.pairingCodeExpiresAt !== pairingCodeExpiresAt) {
          try {
            await persist()
          } catch (error) {
            restoreState(snapshot)
            throw error
          }
        }
        return sendJson(res, 200, {
          ok: true,
          instanceId: registry.instanceId,
          pairingCode,
          expiresAt: pairingCodeExpiresAt,
          certificatePin,
        })
      })
    } catch (error) {
      return handleFailure(ctx, res, error)
    }
  }
  const routes = new Map()
  const authorize = (req, res) => {
    if (!isPrivateRemoteAddress(requestRemoteAddress(req))) {
      sendError(res, 403, 'private-network-required', 'only loopback or private overlay sources are accepted')
      return false
    }
    if (!loopback && !isSecureRequest(req)) {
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
  const pendingInteractions = new Map()
  const terminalAttachments = new Map()
  const eventDisposers = []
  const delegate = Symbol('delegate')
  const waitForMobileInteraction = (kind, sessionId, details, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('request aborted'))
    const interactionId = randomUUID()
    let settled = false
    const cleanupPending = () => {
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
    const result = await serializePairing(async () => {
      signal.throwIfAborted()
      const snapshot = snapshotState()
      do { pairingCode = newPairingCode() } while (registry.hasUsedPairingCode(pairingCode))
      registry.setPairingCode(pairingCode)
      pairingCodeExpiresAt = Date.now() + rawConfig.pairingCodeTtlMs
      rotateCode = false
      try {
        await persist(signal)
        return { pairingCode, expiresAt: pairingCodeExpiresAt }
      } catch (error) {
        restoreState(snapshot)
        throw error
      }
    })
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, ...result })
  })

  register('pair', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    if (!loopback && !isPrivateRemoteAddress(requestRemoteAddress(req))) {
      return sendError(res, 403, 'private-network-required', 'only loopback or private overlay sources are accepted')
    }
    if (!loopback && !isSecureRequest(req)) {
      return sendError(res, 426, 'tls-required', 'pairing requires a TLS-protected listener')
    }
    const remoteAddress = requestRemoteAddress(req)
    const gate = pairingLimiter.take(remoteAddress)
    const globalGate = globalPairingLimiter.take('global')
    if (!gate.allowed || !globalGate.allowed) {
      const retryAfterMs = Math.max(gate.retryAfterMs, globalGate.retryAfterMs)
      res.setHeader('retry-after', String(Math.ceil(retryAfterMs / 1000)))
      return sendError(res, 429, 'pairing-rate-limited', 'too many pairing attempts; try again later')
    }
    const body = await readJsonBody(req, MAX_BODY_BYTES)
    if (typeof body.pairingNonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.pairingNonce)
      || Object.keys(body).some(key => !['pairingCode', 'pairingNonce', 'deviceName'].includes(key))) {
      return sendError(res, 400, 'bad-request', 'a 32-byte base64url pairingNonce is required')
    }
    const result = await serializePairing(async () => {
      signal.throwIfAborted()
      expireCode()
      const snapshot = snapshotState()
      const paired = registry.pair(body.pairingCode, body.deviceName, body.pairingNonce)
      if (!paired) return null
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
    return sendJson(res, 200, { ok: true, ...registry.publicInfo() })
  })
  register('devices/revoke', async (req, res, device, signal, ownController) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_BODY_BYTES)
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
    return sendJson(res, 200, { ok: true })
  })
  register('sessions', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'GET')) return
    const value = await ctx.sessionController.list({}, signal)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, items: value.items })
  })
  register('session/new', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_BODY_BYTES)
    if (Object.keys(body).some(key => !['sessionId', 'cwd', 'agentPreset'].includes(key))) {
      return sendError(res, 400, 'bad-request', 'only sessionId, cwd and agentPreset are accepted')
    }
    signal.throwIfAborted()
    const request = {}
    if (body.sessionId !== undefined) {
      const sessionId = safeSessionId(body.sessionId)
      if (!sessionId) return sendError(res, 400, 'bad-request', 'sessionId is invalid')
      request.sessionId = sessionId
    }
    if (body.cwd !== undefined) {
      if (typeof body.cwd !== 'string' || body.cwd.length === 0 || body.cwd.length > 4096 || body.cwd.includes('\0')) return sendError(res, 400, 'bad-request', 'cwd must be a non-empty string of at most 4096 characters without NUL')
      request.cwd = body.cwd
    }
    if (body.agentPreset !== undefined) {
      if (typeof body.agentPreset !== 'string' || body.agentPreset.length > 256 || body.agentPreset.includes('\0')) return sendError(res, 400, 'bad-request', 'agentPreset must be a string of at most 256 characters without NUL')
      request.agentPreset = body.agentPreset
    }
    const created = await ctx.sessionController.create(request)
    return sendJson(res, 201, { ok: true, instanceId: registry.instanceId, ...created })
  })
  register('commands', async (req, res) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const sessionId = safeSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    const agent = await agentFor(ctx.sessionController, sessionId)
    const items = ctx.commands.list(agent).map(command => ({
      ...(command.definitionId === undefined ? {} : { definitionId: command.definitionId }),
      name: command.name,
      description: command.description,
      ...(command.input ? { input: command.input } : {}),
    }))
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, sessionId, items })
  })
  register('session/send', async (req, res, device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_BODY_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    const content = Array.isArray(body.content) ? body.content : []
    const text = singleTextOf(content)
    if (!sessionId || text === null) return sendError(res, 400, 'bad-request', 'sessionId and one text block are required')
    if (body.requestId !== undefined && (typeof body.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId))) {
      return sendError(res, 400, 'bad-request', 'requestId must be a UUID')
    }
    if (isSlashCommand(text)) {
      const execution = await ctx.commands.execute(await agentFor(ctx.sessionController, sessionId), text, [], signal)
      if (!execution) return sendError(res, 404, 'command-not-found', 'unknown slash command')
      return sendJson(res, 200, {
        ok: true,
        instanceId: registry.instanceId,
        kind: 'command',
        commandId: execution.commandId,
        result: execution.result,
      })
    }
    const requestId = nativeRequestId(device.deviceId, body.requestId)
    const result = await ctx.sessionController.prompt({
      requestId,
      sessionId,
      mode: body.mode === 'steer' ? 'steer' : 'queue',
      content,
      ...(typeof body.clientTimeZone === 'string' ? { clientTimeZone: body.clientTimeZone } : {}),
    }, signal)
    return sendJson(res, 202, { ok: true, instanceId: registry.instanceId, kind: 'prompt', ...result, requestId })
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
    try {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.flushHeaders?.()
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
    const body = await readJsonBody(req, MAX_BODY_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, ...ctx.sessionController.cancel({ sessionId }) })
  })
  register('interactions', async (req, res) => {
    if (!allowMethod(req, res, 'GET')) return
    const url = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    const sessionId = safeSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendError(res, 400, 'session-required', 'sessionId is required')
    const items = [...pendingInteractions.values()].map(item => item.value).filter(item => item.sessionId === sessionId)
    return sendJson(res, 200, { ok: true, instanceId: registry.instanceId, sessionId, items })
  })
  register('interactions/respond', async (req, res, _device, signal) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_BODY_BYTES)
    const sessionId = safeSessionId(body.sessionId)
    if (typeof body.interactionId !== 'string' || !sessionId
      || Object.keys(body).some(key => !['interactionId', 'sessionId', 'outcome', 'answer'].includes(key))) {
      return sendError(res, 400, 'bad-request', 'interactionId, sessionId and a valid outcome or answer are required')
    }
    const pending = pendingInteractions.get(body.interactionId)
    if (!pending) return sendError(res, 409, 'interaction-expired', 'interaction is no longer pending')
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
    const body = await readJsonBody(req, MAX_BODY_BYTES)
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
    const body = await readJsonBody(req, MAX_BODY_BYTES)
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
    const body = await readJsonBody(req, MAX_BODY_BYTES)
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
    const body = await readJsonBody(req, MAX_BODY_BYTES)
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
    try {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.flushHeaders?.()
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
      queue.close()
      terminalAttachments.delete(attachmentId)
    }
  })
  register('terminal/input', async (req, res, device) => {
    if (!allowMethod(req, res, 'POST')) return
    const body = await readJsonBody(req, MAX_BODY_BYTES)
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
  const listener = cert && key
    ? createSecureServer({ cert, key, minVersion: 'TLSv1.2' }, dispatcher)
    : createServer(dispatcher)
  let closed = false
  const closeServer = () => new Promise(resolve => {
    if (closed) return resolve()
    closed = true
    if (listener.listening) listener.close(() => resolve())
    else resolve()
    for (const socket of sockets) socket.destroy()
  })
  const sockets = new Set()
  listener.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  const onListenerError = error => ctx.logger?.warn?.(`dsh-native-bridge listener error: ${error?.name || 'Error'}`)
  listener.on('error', onListenerError)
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
    disposeEventListeners()
    for (const pending of pendingInteractions.values()) pending.finish(delegate)
    pendingInteractions.clear()
    mobileSessions.clear()
    for (const attachment of terminalAttachments.values()) attachment.queue.close()
    terminalAttachments.clear()
    disposeRoutes()
    for (const controller of activeRequests.keys()) controller.abort()
    const closing = closeServer()
    await pairingQueue
    await persistQueue.catch(() => {})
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
    await new Promise((resolve, reject) => {
      const onError = error => { listener.off('listening', onListening); reject(error) }
      const onListening = () => { listener.off('error', onError); resolve() }
      listener.once('error', onError)
      listener.once('listening', onListening)
      listener.listen(rawConfig.listenPort, rawConfig.listenHost)
    })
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
