import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'

export const PROTOCOL_VERSION = '0.1'
export const LEGACY_PAIRING_RECORD_VERSION = 1
export const PAIRING_RECORD_VERSION = 2
export const DEFAULT_ROUTE_PREFIX = '/api/companion/v1'

export function newPairingCode() {
  return String(randomInt(0, 100_000_000)).padStart(8, '0')
}

export class PairingAttemptLimiter {
  constructor({ limit = 5, windowMs = 300_000, maxKeys = 256 } = {}) {
    this.limit = limit
    this.windowMs = windowMs
    this.maxKeys = maxKeys
    this.attempts = new Map()
  }

  take(key, now = Date.now()) {
    const cutoff = now - this.windowMs
    for (const [candidate, times] of this.attempts) {
      const recent = times.filter(time => time > cutoff)
      if (recent.length === 0) this.attempts.delete(candidate)
      else this.attempts.set(candidate, recent)
    }
    if (!this.attempts.has(key) && this.attempts.size >= this.maxKeys) {
      const oldest = this.attempts.keys().next().value
      if (oldest !== undefined) this.attempts.delete(oldest)
    }
    const times = this.attempts.get(key) || []
    if (times.length >= this.limit) {
      return { allowed: false, retryAfterMs: Math.max(0, times[0] + this.windowMs - now) }
    }
    times.push(now)
    this.attempts.set(key, times)
    return { allowed: true, retryAfterMs: 0 }
  }
}

export function normalizeInstanceId(value) {
  const id = typeof value === 'string' ? value.trim() : ''
  if (id && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) return id
  return `dsh-${randomBytes(6).toString('hex')}`
}

export function normalizeDeviceName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
  return (name || 'native-client').slice(0, 80)
}

export function tokenHash(token) {
  return createHash('sha256').update(String(token), 'utf8').digest('hex')
}

export function tokenMatches(token, expectedHash) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{24,256}$/.test(token)) return false
  if (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash)) return false
  const left = Buffer.from(tokenHash(token), 'hex')
  const right = Buffer.from(expectedHash, 'hex')
  return timingSafeEqual(left, right)
}

export function deriveLegacyDeviceToken(instanceId, pairingCode, pairingNonce) {
  return createHash('sha256')
    .update('dsh-native-pairing-token\0')
    .update(instanceId).update('\0')
    .update(pairingCode).update('\0')
    .update(pairingNonce)
    .digest('base64url')
}

export function deriveDeviceToken(instanceId, pairingCode, pairingNonce, pepper) {
  return createHmac('sha256', pepper)
    .update('dsh-native-pairing-token\0')
    .update(instanceId).update('\0')
    .update(pairingCode).update('\0')
    .update(pairingNonce)
    .digest('base64url')
}

function deriveDeviceId(instanceId, pairingCode, pairingNonce, pepper) {
  const id = createHmac('sha256', pepper)
    .update('dsh-native-pairing-device\0')
    .update(instanceId).update('\0')
    .update(pairingCode).update('\0')
    .update(pairingNonce)
    .digest('hex')
    .slice(0, 32)
  return `device-${id}`
}

export function parseBearer(headers) {
  const raw = headers?.authorization ?? headers?.Authorization
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return ''
  const match = /^Bearer\s+([^\s]+)$/i.exec(value.trim())
  return match?.[1] ?? ''
}

export function isPrivateRemoteAddress(value) {
  let host = typeof value === 'string' ? value.trim() : ''
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (host.startsWith('::ffff:')) host = host.slice(7)
  const kind = isIP(host)
  if (kind === 4) {
    const parts = host.split('.').map(Number)
    if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false
    const [a, b] = parts
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  }
  if (kind === 6) {
    const lower = host.toLowerCase()
    return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')
  }
  return false
}

export function isSecureRequest(req) {
  return Boolean(req?.socket?.encrypted)
}

export function singleTextOf(content) {
  if (!Array.isArray(content) || content.length !== 1) return null
  const block = content[0]
  return block?.type === 'text' && typeof block.text === 'string' ? block.text : null
}

export function isSlashCommand(text) {
  return typeof text === 'string' && /^\/[A-Za-z0-9][A-Za-z0-9_.:-]*(?:[\t\n\r ]|$)/.test(text)
}

export function sessionAddress(sessionId) {
  return { kind: 'session', sessionId }
}

export function safeTerminalId(value) {
  return typeof value === 'string' && /^[\w-]{1,128}$/.test(value) ? value : ''
}

export function createInputQueue({ maxItems = 64, maxBytes = 256 * 1024 } = {}) {
  const items = new Array(maxItems)
  let head = 0
  let count = 0
  let queuedBytes = 0
  let closed = false
  let waiter = null

  const wake = () => {
    const resolve = waiter
    waiter = null
    resolve?.()
  }

  const close = () => {
    if (closed) return
    closed = true
    items.fill(undefined)
    count = 0
    queuedBytes = 0
    wake()
  }

  const push = item => {
    if (closed) throw Object.assign(new Error('terminal attachment is closed'), { statusCode: 409, code: 'terminal-detached' })
    const bytes = Buffer.byteLength(JSON.stringify(item), 'utf8')
    if (count >= maxItems || queuedBytes + bytes > maxBytes) {
      throw Object.assign(new Error('terminal input buffer is full'), { statusCode: 429, code: 'terminal-input-full' })
    }
    items[(head + count) % maxItems] = { item, bytes }
    count++
    queuedBytes += bytes
    wake()
  }

  return {
    push,
    close,
    get closed() { return closed },
    [Symbol.asyncIterator]() {
      return {
        async next() {
          while (!closed && count === 0) {
            await new Promise(resolve => { waiter = resolve })
          }
          if (count === 0) return { value: undefined, done: true }
          const next = items[head]
          items[head] = undefined
          head = (head + 1) % maxItems
          count--
          queuedBytes -= next.bytes
          return { value: next.item, done: false }
        },
        async return() {
          close()
          return { value: undefined, done: true }
        },
      }
    },
  }
}

const sseWriters = new WeakMap()

function waitForDrain(res, signal, timeoutMs) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      res.off('drain', onDrain)
      res.off('close', onClose)
      res.off('error', onError)
      signal?.removeEventListener('abort', onAbort)
    }
    const onDrain = () => { cleanup(); resolve() }
    const onError = error => { cleanup(); reject(error) }
    const onClose = () => onError(new Error('SSE connection closed'))
    const onAbort = () => onError(signal.reason || new Error('SSE write aborted'))
    const timer = setTimeout(() => onError(Object.assign(new Error('SSE drain timed out'), { name: 'TimeoutError' })), timeoutMs)
    res.once('drain', onDrain)
    res.once('close', onClose)
    res.once('error', onError)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
    else if (res.destroyed || res.writableEnded) onClose()
  })
}

async function writeFrame(res, { id, event, data, comment, signal, maxBytes = 2 * 1024 * 1024, drainTimeoutMs = 5000 }) {
  signal?.throwIfAborted()
  if (res.destroyed || res.writableEnded) throw new Error('SSE connection closed')
  const payload = comment !== undefined
    ? `: ${comment}\n\n`
    : `${id === undefined ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  if (Buffer.byteLength(payload) > maxBytes) {
    throw Object.assign(new Error('SSE frame exceeds the bridge limit'), { statusCode: 413 })
  }
  if (!res.write(payload)) await waitForDrain(res, signal, drainTimeoutMs)
}

export function writeSseEvent(res, frame) {
  const previous = sseWriters.get(res)
  const task = previous
    ? previous.then(() => writeFrame(res, frame))
    : writeFrame(res, frame)
  sseWriters.set(res, task)
  const release = () => {
    if (sseWriters.get(res) === task) sseWriters.delete(res)
  }
  void task.then(release, () => {
    release()
    if (!res.destroyed) res.destroy()
  })
  return task
}

export function startSseHeartbeat(res, makeFrame, intervalMs = 15_000) {
  const timer = setInterval(() => {
    if (res.destroyed || res.writableEnded) {
      clearInterval(timer)
      return
    }
    if (sseWriters.has(res)) return
    void writeSseEvent(res, makeFrame()).catch(() => clearInterval(timer))
  }, intervalMs)
  timer.unref?.()
  return timer
}

export function routeFor(prefix, suffix = '') {
  return `${prefix.replace(/\/$/, '')}/${suffix.replace(/^\//, '')}`
}

export class PairingRegistry {
  constructor({ instanceId, pairingCode, pairingPepper, record } = {}) {
    const payload = record?.kind === 'grant' && record.payload && typeof record.payload === 'object'
      ? record.payload
      : {}
    const storedInstanceId = [LEGACY_PAIRING_RECORD_VERSION, PAIRING_RECORD_VERSION].includes(payload.version)
      && typeof payload.instanceId === 'string' ? payload.instanceId : undefined
    this.instanceId = normalizeInstanceId(instanceId || storedInstanceId)
    if (!Buffer.isBuffer(pairingPepper) || pairingPepper.length !== 32) throw new TypeError('pairingPepper must contain exactly 32 random bytes')
    this.pairingPepper = pairingPepper
    this.pairingCode = typeof pairingCode === 'string' && /^\d{8}$/.test(pairingCode) ? pairingCode : ''
    this.devices = new Map()
    this.usedCodes = new Set()
    const validHashes = values => Array.isArray(values)
      ? values.filter(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
      : []
    this.usedCodeHashes = new Set(payload.version === PAIRING_RECORD_VERSION ? validHashes(payload.usedCodeHashes) : [])
    this.legacyUsedCodeHashes = new Set([
      ...(payload.version === LEGACY_PAIRING_RECORD_VERSION ? validHashes(payload.usedCodeHashes) : []),
      ...validHashes(payload.legacyUsedCodeHashes),
    ])
    this.load(record)
  }

  load(record) {
    if (!record || record.kind !== 'grant' || !record.payload
      || ![LEGACY_PAIRING_RECORD_VERSION, PAIRING_RECORD_VERSION].includes(record.payload.version)) return
    const rows = Array.isArray(record.payload.devices) ? record.payload.devices : []
    for (const row of rows) {
      if (!row || typeof row.deviceId !== 'string' || typeof row.tokenHash !== 'string') continue
      this.devices.set(row.deviceId, {
        deviceId: row.deviceId,
        name: normalizeDeviceName(row.name),
        tokenHash: row.tokenHash,
        createdAt: Number.isFinite(row.createdAt) ? row.createdAt : Date.now(),
        ...(typeof row.pairingCodeHash === 'string' && /^[a-f0-9]{64}$/.test(row.pairingCodeHash) ? { pairingCodeHash: row.pairingCodeHash } : {}),
        ...(typeof row.pairingNonceHash === 'string' && /^[a-f0-9]{64}$/.test(row.pairingNonceHash) ? { pairingNonceHash: row.pairingNonceHash } : {}),
      })
    }
  }

  restore(record, pairingCode = this.pairingCode) {
    this.devices.clear()
    this.usedCodes.clear()
    const payload = record?.payload
    const validHashes = values => Array.isArray(values)
      ? values.filter(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
      : []
    this.usedCodeHashes = new Set(payload?.version === PAIRING_RECORD_VERSION ? validHashes(payload.usedCodeHashes) : [])
    this.legacyUsedCodeHashes = new Set([
      ...(payload?.version === LEGACY_PAIRING_RECORD_VERSION ? validHashes(payload.usedCodeHashes) : []),
      ...validHashes(payload?.legacyUsedCodeHashes),
    ])
    this.pairingCode = typeof pairingCode === 'string' && /^\d{8}$/.test(pairingCode) ? pairingCode : ''
    this.load(record)
  }

  setPairingCode(value) {
    this.pairingCode = typeof value === 'string' && /^\d{8}$/.test(value) ? value : ''
  }

  markPairingCodeUsed(value) {
    if (typeof value !== 'string' || !/^\d{8}$/.test(value)) return
    this.usedCodeHashes.add(this.codeHash(value))
    this.usedCodes.add(value)
  }

  codeHash(value) {
    return createHmac('sha256', this.pairingPepper).update(String(value), 'utf8').digest('hex')
  }

  pepperFingerprint() {
    return createHash('sha256').update(this.pairingPepper).digest('hex')
  }

  hasUsedPairingCode(value) {
    return typeof value === 'string'
      && (this.usedCodeHashes.has(this.codeHash(value)) || this.legacyUsedCodeHashes.has(tokenHash(value)))
  }

  toRecord() {
    return {
      kind: 'grant',
      payload: {
        version: PAIRING_RECORD_VERSION,
        instanceId: this.instanceId,
        pairingPepperFingerprint: this.pepperFingerprint(),
        usedCodeHashes: [...this.usedCodeHashes],
        legacyUsedCodeHashes: [...this.legacyUsedCodeHashes],
        devices: [...this.devices.values()].map(device => ({ ...device })),
      },
    }
  }

  publicInfo() {
    return {
      instanceId: this.instanceId,
      protocolVersion: PROTOCOL_VERSION,
      pairedDevices: [...this.devices.values()].map(({ deviceId, name, createdAt }) => ({ deviceId, name, createdAt })),
    }
  }

  pair(code, deviceName, pairingNonce) {
    if (typeof code !== 'string' || !/^\d{8}$/.test(code)
      || typeof pairingNonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(pairingNonce)) return null
    const codeHash = this.codeHash(code)
    const legacyCodeHash = tokenHash(code)
    const nonceHash = tokenHash(pairingNonce)
    const normalizedName = normalizeDeviceName(deviceName)
    const token = deriveDeviceToken(this.instanceId, code, pairingNonce, this.pairingPepper)
    const prior = [...this.devices.values()].find(device =>
      (device.pairingCodeHash === codeHash || device.pairingCodeHash === legacyCodeHash)
      && device.pairingNonceHash === nonceHash)
    if (prior) {
      const expectedToken = prior.pairingCodeHash === legacyCodeHash
        ? deriveLegacyDeviceToken(this.instanceId, code, pairingNonce)
        : token
      if (prior.name !== normalizedName || !tokenMatches(expectedToken, prior.tokenHash)) return null
      return { instanceId: this.instanceId, deviceId: prior.deviceId, deviceToken: expectedToken }
    }
    if (!this.pairingCode) return null
    const candidate = Buffer.from(code, 'utf8')
    const active = Buffer.from(this.pairingCode, 'utf8')
    if (!timingSafeEqual(candidate, active) || this.usedCodes.has(code) || this.hasUsedPairingCode(code)) return null
    this.usedCodes.add(code)
    this.usedCodeHashes.add(codeHash)
    const device = {
      deviceId: deriveDeviceId(this.instanceId, code, pairingNonce, this.pairingPepper),
      name: normalizedName,
      tokenHash: tokenHash(token),
      pairingCodeHash: codeHash,
      pairingNonceHash: nonceHash,
      createdAt: Date.now(),
    }
    this.devices.set(device.deviceId, device)
    return { instanceId: this.instanceId, deviceId: device.deviceId, deviceToken: token }
  }

  authenticate(token) {
    for (const device of this.devices.values()) {
      if (!tokenMatches(token, device.tokenHash)) continue
      return { ...device }
    }
    return null
  }

  revoke(deviceId) {
    return this.devices.delete(deviceId)
  }
}

export async function readJsonValue(req, maxBytes = 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > maxBytes) throw Object.assign(new Error('request body too large'), { statusCode: 413 })
    chunks.push(buffer)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    throw Object.assign(new Error('invalid JSON body', { cause: error }), { statusCode: 400 })
  }
}

export async function readJsonBody(req, maxBytes = 1024 * 1024) {
  const value = await readJsonValue(req, maxBytes)
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error('JSON body must be an object'), { statusCode: 400 })
  }
  return value
}

export function sendJson(res, status, body) {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(data),
  })
  res.end(data)
}

export function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store' })
  res.end(text)
}
