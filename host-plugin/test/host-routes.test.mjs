import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { createServer, get as httpGet } from 'node:http'
import https from 'node:https'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, Config, inject } from '../index.js'
import { tokenHash } from '../core.js'

const LOOPBACK = '127.0.0.1'
const PAIRING_NONCE = 'A'.repeat(43)
const PAIRING_PEPPER = 'f'.repeat(64)
const PAIRING_RECORD_KEY = ['dsh-native-bridge', 'pairing'].join('/')
const pairingCodeHash = code => createHmac('sha256', Buffer.from(PAIRING_PEPPER, 'hex')).update(code).digest('hex')

async function mount(t, configOverrides = {}, { credentialStore, throwOnEffect = false, pairingPepper = PAIRING_PEPPER, pairingPepperSource = 'env', withTerminal = true } = {}) {
  const storage = credentialStore || { records: new Map() }
  storage.records ||= new Map()
  let persistFailure = null
  let writeGate = null
  let listenerUrl
  let holdNextPrompt = false
  let promptStarted
  let promptAborted
  const localRoutes = new Map()
  const eventHandlers = new Map()
  const cleanups = []
  const calls = { prompt: [], execute: [], list: 0, create: [], follow: [], questionAnswer: [], terminalInputs: [], terminalCloses: [] }
  const terminals = new Map()
  let nextFollowFrame = null
  const terminalController = withTerminal ? {
    environment() {
      return { cwd: '/tmp/workspace', maxInputBytes: 65536, maxBufferedBytes: 2097152, maxCols: 500, maxRows: 200, scrollback: 1000 }
    },
    async shells() {
      return [{ path: '/bin/bash', args: ['-l'], name: 'bash' }]
    },
    list(sessionId) {
      return [...terminals.values()].filter(row => row.sessionId === sessionId).map(row => row.info)
    },
    async create(agent, request) {
      const existing = terminals.get(request.id)
      if (existing) return existing.info
      const info = {
        id: request.id,
        title: 'bash',
        shell: { path: request.shellPath || '/bin/bash', args: [], name: 'bash' },
        cwd: '/tmp/workspace',
        cols: request.cols,
        rows: request.rows,
        state: 'running',
        exitCode: null,
        origin: 'user',
        control: 'user',
      }
      terminals.set(request.id, { sessionId: agent.id, info })
      return info
    },
    rename(_agent, id, title) {
      const row = terminals.get(id)
      if (!row) throw Object.assign(new Error('missing terminal'), { isDSHRemoteError: true, code: 'terminal/unavailable' })
      row.info = { ...row.info, title }
    },
    async close(_agent, id) {
      calls.terminalCloses.push(id)
      terminals.delete(id)
    },
    attach() {
      throw new Error('attach must receive ctx.invocation via ctx.extend')
    },
  } : undefined
  const ctx = {
    credentials: {
      async resolve(ref) { return pairingPepper === null ? undefined : { value: pairingPepper, source: pairingPepperSource } },
      async readRecord(key) { return storage.records.get(String(key)) },
      async modifyRecord(_key, update) {
        if (persistFailure) throw persistFailure
        if (writeGate) {
          const gate = writeGate
          writeGate = null
          gate.started()
          await gate.wait
        }
        const key = String(_key)
        const next = await update(storage.records.get(key))
        if (next === undefined) storage.records.delete(key)
        else storage.records.set(key, next)
        return next
      },
    },
    sessionController: {
      async list(_request, signal) { calls.list++; calls.lastListSignal = signal; return { items: [{ sessionId: 'session-a', running: false }] } },
      async resolveAgent(sessionId) {
        return sessionId === 'session-a' ? { agent: { id: sessionId } } : { error: { code: 'session/not-found', message: 'missing' } }
      },
      async prompt(value, signal) {
        calls.prompt.push({ value, signal })
        if (calls.promptError) throw calls.promptError
        if (holdNextPrompt) {
          holdNextPrompt = false
          promptStarted(signal)
          await new Promise(resolve => signal.addEventListener('abort', () => {
            promptAborted(signal)
            resolve()
          }, { once: true }))
        }
        return { accepted: true }
      },
      async events(value, signal) { calls.lastEventsSignal = signal; calls.lastEventsRequest = value; return { records: [{ type: 'event', event: { type: 'user/message', seq: 1, data: {} } }], hasMore: false, cursor: value.throughSeq ?? 1, address: value.address } },
      async *follow(value, signal) {
        calls.follow.push(value)
        calls.lastFollowSignal = signal
        if (nextFollowFrame) {
          const frame = nextFollowFrame
          nextFollowFrame = null
          yield { type: 'snapshot', cursor: 4, records: [], hasMore: false, header: {}, projections: {} }
          await new Promise(resolve => setTimeout(resolve, 10))
          yield frame
          return
        }
        yield { type: 'snapshot', cursor: 4, records: [], hasMore: false, header: {}, projections: {} }
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      },
      cancel(value) { return { accepted: true, sessionId: value.sessionId } },
      async create(value) { calls.create.push(value); return { sessionId: 'session-new', agentPreset: value.agentPreset, cwd: value.cwd } },
    },
    commands: {
      list(agent) { return [{ definitionId: 'compact-definition', name: 'compact', description: `for ${agent.id}` }] },
      async execute(agent, line, _attachments, signal) {
        calls.execute.push({ agent, line, signal })
        return line === '/compact' ? { commandId: 'command-test', result: { kind: 'success', text: 'compacted' } } : undefined
      },
    },
    userQuestions: {
      answer(agent, callId, answer) {
        calls.questionAnswer.push({ agent, callId, answer })
        if (callId === 'bad-answer') throw Object.assign(new Error('answer does not match pending questions'), { code: 'BAD_ANSWER' })
        return callId !== 'expired-call'
      },
    },
    on(name, listener) {
      eventHandlers.set(name, listener)
      return () => eventHandlers.delete(name)
    },
    webServer: {
      register(route) {
        localRoutes.set(route.path, route.handler)
        return () => localRoutes.delete(route.path)
      },
    },
    get(name) {
      return name === 'terminalController' ? terminalController : undefined
    },
    extend({ invocation }) {
      return {
        get(name) {
          if (name !== 'terminalController' || !terminalController) return undefined
          return {
            async *attach(_agent, id, signal) {
              const row = terminals.get(id)
              if (!row) throw Object.assign(new Error('missing terminal'), { isDSHRemoteError: true, code: 'terminal/unavailable' })
              const out = []
              let wake
              let done = false
              const push = frame => { out.push(frame); wake?.() }
              const inputLoop = (async () => {
                const uplink = invocation.uplink()
                try {
                  for await (const item of uplink) {
                    calls.terminalInputs.push({ id, item })
                    if (item.type === 'write') push({ type: 'output', sequence: item.sequence, data: `echo:${item.data}` })
                    if (item.type === 'resize') row.info = { ...row.info, cols: item.cols, rows: item.rows }
                    push({ type: 'ack', sequence: item.sequence })
                  }
                } finally {
                  done = true
                  wake?.()
                }
              })()
              const onAbort = () => { done = true; wake?.() }
              signal.addEventListener('abort', onAbort, { once: true })
              try {
                yield { type: 'snapshot', sequence: 0, screen: '$ ', info: row.info, writable: true }
                while (!signal.aborted && (!done || out.length > 0)) {
                  if (out.length > 0) {
                    yield out.shift()
                    continue
                  }
                  await new Promise(resolve => { wake = resolve })
                  wake = undefined
                }
              } finally {
                signal.removeEventListener('abort', onAbort)
                await inputLoop.catch(() => {})
              }
            },
          }
        },
      }
    },
    effect(make) {
      if (throwOnEffect) throw new Error('fiber already closing')
      const cleanup = make()
      cleanups.push(cleanup)
      return cleanup
    },
    logger: {
      warn() {},
      info(message) {
        const listener = /listening=([^:]+):(\d+)/.exec(message)
        if (listener) listenerUrl = `http://${listener[1]}:${listener[2]}`
      },
    },
  }
  const config = Config({
    instanceId: 'test-host',
    listenHost: LOOPBACK,
    listenPort: 0,
    pairingCode: '00123456',
    ...configOverrides,
  })
  await apply(ctx, config)
  assert.ok(listenerUrl, 'the dedicated bridge listener should report its bound ephemeral loopback port')
  async function call(path, options = {}) {
    const { method = 'GET', token, body, baseUrl = listenerUrl, headers = {}, signal } = options
    const response = await fetch(`${baseUrl}${config.routePrefix}/${path}${options.query || ''}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    })
    const text = await response.text()
    return { res: response, value: text ? JSON.parse(text) : undefined }
  }

  async function callLocalPairingCode(address = LOOPBACK, method = 'GET') {
    const handler = localRoutes.get(`${config.routePrefix}/pairing-code`)
    assert.ok(handler, 'the DSH Web server exposes the loopback-only pairing-code route')
    const req = Object.assign(Readable.from([]), { method, url: '/', headers: {}, socket: { remoteAddress: address } })
    const res = {
      status: 200,
      headers: {},
      body: '',
      writeHead(status, headers = {}) { this.status = status; this.headers = headers },
      setHeader(name, value) { this.headers[name] = value },
      end(value = '') { this.body += value },
    }
    await handler(req, res)
    return { res, value: res.body ? JSON.parse(res.body) : undefined }
  }

  const close = async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
  }
  t.after(close)
  return {
    call,
    callLocalPairingCode,
    calls,
    config,
    close,
    eventHandlers,
    failPersistence(error = new Error('credential store unavailable')) { persistFailure = error },
    restorePersistence() { persistFailure = null },
    blockNextPersistence() {
      let release
      let started
      const wait = new Promise(resolve => { release = resolve })
      const startedPromise = new Promise(resolve => { started = resolve })
      writeGate = { wait, started }
      return { started: startedPromise, release }
    },
    blockNextPrompt() {
      holdNextPrompt = true
      return {
        started: new Promise(resolve => { promptStarted = resolve }),
        aborted: new Promise(resolve => { promptAborted = resolve }),
      }
    },
    setNextFollowFrame(frame) { nextFollowFrame = frame },
    get listenerUrl() { return listenerUrl },
    get record() { return storage.records.get(PAIRING_RECORD_KEY) },
  }
}

function requestTlsJson(url, { method = 'GET', body, token } = {}) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method,
      rejectUnauthorized: false,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
    }, response => {
      const chunks = []
      const certificate = response.socket.getPeerCertificate(true).raw
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => {
        const raw = Buffer.concat(chunks)
        resolve({
          status: response.statusCode,
          value: raw.length ? JSON.parse(raw.toString('utf8')) : undefined,
          certificatePin: createHash('sha256').update(certificate).digest('hex'),
        })
      })
    })
    request.once('error', reject)
    if (body !== undefined) request.end(JSON.stringify(body))
    else request.end()
  })
}

test('fresh loopback install needs no environment setup and keeps pairings on restart', async t => {
  const home = await mkdtemp(join(tmpdir(), 'tether-home-'))
  const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const previous = process.env[variable]
  process.env[variable] = home
  t.after(async () => {
    if (previous === undefined) delete process.env[variable]
    else process.env[variable] = previous
    await rm(home, { recursive: true, force: true })
  })
  const options = { pairingPepper: null, credentialStore: {} }
  const config = { instanceId: '', pairingCode: '' }
  const first = await mount(t, config, options)
  const { pairingCode, instanceId } = (await first.callLocalPairingCode()).value
  const { value } = await first.call('pair', {
    method: 'POST', body: { pairingCode, pairingNonce: PAIRING_NONCE, deviceName: 'Phone' },
  })
  assert.ok(value.deviceToken)
  const file = join(home, '.config', 'dsh-native-bridge', 'peppers', first.record.payload.pairingPepperFingerprint + '.key')
  const secret = await readFile(file, 'utf8')
  assert.match(secret, /^[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(first.record).includes(secret))
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o077, 0)
  await first.close()
  const next = await mount(t, config, options)
  assert.equal((await next.callLocalPairingCode()).value.instanceId, instanceId)
  assert.equal((await next.call('sessions', { token: value.deviceToken })).res.status, 200)
  await next.close()
  await writeFile(file, '0'.repeat(64))
  await assert.rejects(mount(t, config, options), /pairing pepper changed/)
  await rm(file)
  await assert.rejects(mount(t, config, options), { code: 'ENOENT' })
})

test('missing deployment secrets never switch to a managed pepper', async t => {
  const credentialStore = {}
  const first = await mount(t, {}, { credentialStore })
  await first.close()
  await assert.rejects(mount(t, {}, { credentialStore, pairingPepper: null }), /process environment/)
  await assert.rejects(mount(t, {
    extraListenHosts: ['192.168.1.2'], tlsCertFile: 'cert', tlsKeyFile: 'key',
  }, { pairingPepper: null }), /process environment/)
  await assert.rejects(mount(t, { pairingPepperRef: 'CUSTOM' }, { pairingPepper: null }), /process environment/)
})

test('explicit pairing pepper must be a 32-byte hex secret from process environment', async t => {
  await assert.rejects(mount(t, {}, { pairingPepperSource: 'file' }), /process environment/)
  await assert.rejects(mount(t, {}, { pairingPepper: 'not-hex' }), /32-byte hex secret/)
})

test('effect registration failure closes the listener and releases the pairing route', async t => {
  assert.ok(inject.includes('webServer'))
  await assert.rejects(mount(t, {}, { throwOnEffect: true }), /fiber already closing/)
})

test('HTTPS Host listener exports and serves the actual certificate fingerprint', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-native-bridge-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const certPath = join(directory, 'host.crt')
  const keyPath = join(directory, 'host.key')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath, '-days', '1', '-nodes', '-subj', '/CN=localhost'], { stdio: 'ignore' })
  const host = await mount(t, { tlsCertFile: certPath, tlsKeyFile: keyPath })
  const httpsBase = host.listenerUrl.replace(/^http:/, 'https:')
  const healthUrl = new URL(`${host.config.routePrefix}/health`, httpsBase)
  const health = await requestTlsJson(healthUrl)
  assert.equal(health.status, 200)
  const bootstrap = await host.callLocalPairingCode()
  assert.equal(bootstrap.res.status, 200)
  const paired = await requestTlsJson(new URL(`${host.config.routePrefix}/pair`, httpsBase), {
    method: 'POST',
    body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE, deviceName: 'pinned-test' },
  })
  assert.equal(paired.status, 201)
  assert.equal(paired.value.certificatePin, paired.certificatePin)
  const authenticated = await requestTlsJson(new URL(`${host.config.routePrefix}/instance`, httpsBase), { token: paired.value.deviceToken })
  assert.equal(authenticated.status, 200)
  assert.equal(authenticated.value.instanceId, 'test-host')
})

test('TLS certificate and key mismatch is rejected before listener activation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-native-bridge-mismatch-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const certPath = join(directory, 'host.crt')
  const keyPath = join(directory, 'host.key')
  const otherCertPath = join(directory, 'other.crt')
  const otherKeyPath = join(directory, 'other.key')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath, '-days', '1', '-nodes', '-subj', '/CN=localhost'], { stdio: 'ignore' })
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', otherKeyPath, '-out', otherCertPath, '-days', '1', '-nodes', '-subj', '/CN=other'], { stdio: 'ignore' })
  await assert.rejects(mount(t, { tlsCertFile: certPath, tlsKeyFile: otherKeyPath }), /TLS private key does not match/)
})

test('non-loopback private listener requires TLS and exposes the pinned certificate', async t => {
  const address = Object.values(networkInterfaces()).flatMap(rows => rows || [])
    .find(row => !row.internal && (row.family === 'IPv4' || row.family === 4)
      && (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(row.address)))?.address
  if (!address) return t.skip('no assigned private IPv4 interface')

  const directory = await mkdtemp(join(tmpdir(), 'dsh-native-bridge-private-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const certPath = join(directory, 'host.crt')
  const keyPath = join(directory, 'host.key')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath, '-days', '1', '-nodes', '-subj', '/CN=localhost'], { stdio: 'ignore' })
  const probe = createServer()
  await new Promise((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, address, resolve)
  })
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))

  const host = await mount(t, { listenHost: address, listenPort: port, tlsCertFile: certPath, tlsKeyFile: keyPath })
  const httpsBase = host.listenerUrl.replace(/^http:/, 'https:')
  assert.equal((await requestTlsJson(new URL(`${host.config.routePrefix}/health`, httpsBase))).status, 404)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await requestTlsJson(new URL(`${host.config.routePrefix}/pair`, httpsBase), {
    method: 'POST',
    body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE, deviceName: 'private-tls-test' },
  })
  assert.equal(paired.status, 201)
  assert.equal(paired.value.certificatePin, paired.certificatePin)
  const authenticated = await requestTlsJson(new URL(`${host.config.routePrefix}/instance`, httpsBase), { token: paired.value.deviceToken })
  assert.equal(authenticated.status, 200)

  await assert.rejects(new Promise((resolve, reject) => {
    const request = httpGet(`${httpsBase}${host.config.routePrefix}/health`, resolve)
    request.once('error', reject)
  }))
})

test('pair and advertise an instance without persisting a raw device token', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const { res, value } = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE, deviceName: 'phone' } })
  assert.equal(res.status, 201)
  assert.equal(value.instanceId, 'test-host')
  assert.match(value.deviceToken, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(value.certificatePin, null)
  assert.equal(JSON.stringify(host.record).includes(value.deviceToken), false)
  assert.equal(JSON.stringify(host.record).includes(PAIRING_NONCE), false)
  assert.match(host.record.payload.activePairingCodeHash, /^[a-f0-9]{64}$/)
  assert.ok(Number.isFinite(host.record.payload.activePairingCodeExpiresAt))
  assert.equal(host.record.payload.activePairingCodeHash, pairingCodeHash((await host.callLocalPairingCode()).value.pairingCode))
  const retry = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE, deviceName: 'phone' } })
  assert.equal(retry.res.status, 201)
  assert.equal(retry.value.deviceToken, value.deviceToken)
  assert.equal(retry.value.deviceId, value.deviceId)
  const second = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: 'B'.repeat(43), deviceName: 'other' } })
  assert.equal(second.res.status, 401)
  const info = await host.call('instance', { token: value.deviceToken })
  assert.equal(info.res.status, 200)
  assert.equal(info.value.pairedDevices.length, 1)
})

test('lost pair response can be recovered after Host restart with the same code and nonce', async t => {
  const credentialStore = { record: undefined }
  const first = await mount(t, {}, { credentialStore })
  const bootstrap = await first.callLocalPairingCode()
  const paired = await first.call('pair', {
    method: 'POST',
    body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE, deviceName: 'recoverable-phone' },
  })
  assert.equal(paired.res.status, 201)
  await first.close()
  const restarted = await mount(t, {}, { credentialStore })
  const recovered = await restarted.call('pair', {
    method: 'POST',
    body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE, deviceName: 'recoverable-phone' },
  })
  assert.equal(recovered.res.status, 201)
  assert.equal(recovered.value.deviceToken, paired.value.deviceToken)
  assert.equal(recovered.value.deviceId, paired.value.deviceId)
})

test('v1 SHA-256 pairing records migrate without reopening consumed codes or resetting expiry', async t => {
  const oldCode = '00123456'
  const expiresAt = Date.now() + 120_000
  const credentialStore = {
    records: new Map([[PAIRING_RECORD_KEY, {
      kind: 'grant',
      payload: {
        version: 1,
        instanceId: 'test-host',
        usedCodeHashes: [tokenHash(oldCode)],
        activePairingCodeHash: tokenHash(oldCode),
        activePairingCodeExpiresAt: expiresAt,
        devices: [],
      },
    }]]),
  }
  const host = await mount(t, { pairingCode: oldCode }, { credentialStore })
  const bootstrap = await host.callLocalPairingCode()
  assert.notEqual(bootstrap.value.pairingCode, oldCode)
  assert.equal(bootstrap.value.expiresAt > Date.now(), true)
  const migrated = credentialStore.records.get(PAIRING_RECORD_KEY)
  assert.equal(migrated.payload.version, 2)
  assert.ok(migrated.payload.legacyUsedCodeHashes.includes(tokenHash(oldCode)))
  const oldPair = await host.call('pair', {
    method: 'POST',
    body: { pairingCode: oldCode, pairingNonce: PAIRING_NONCE, deviceName: 'old-code' },
  })
  assert.equal(oldPair.res.status, 401)
})

test('HMAC pepper rotation is detected and fails closed', async t => {
  const credentialStore = { records: new Map() }
  const first = await mount(t, {}, { credentialStore })
  await first.callLocalPairingCode()
  await first.close()
  await assert.rejects(
    mount(t, {}, { credentialStore, pairingPepper: 'e'.repeat(64) }),
    /pairing pepper changed or is unavailable/,
  )
})

test('configured pairing-code expiry survives Host restart', async t => {
  const credentialStore = { record: undefined }
  const first = await mount(t, {}, { credentialStore })
  const record = () => credentialStore.records.get(PAIRING_RECORD_KEY)
  assert.equal(record().payload.activePairingCodeHash, pairingCodeHash('00123456'))
  record().payload.activePairingCodeExpiresAt = Date.now() - 1
  await first.close()
  const restarted = await mount(t, {}, { credentialStore })
  const current = await restarted.callLocalPairingCode()
  assert.notEqual(current.value.pairingCode, '00123456')
  assert.equal(record().payload.activePairingCodeHash, pairingCodeHash(current.value.pairingCode))
  await restarted.close()
  const restartedAgain = await mount(t, {}, { credentialStore })
  assert.notEqual((await restartedAgain.callLocalPairingCode()).value.pairingCode, '00123456')
})

test('pairing code is served only from loopback on the DSH Web server; a paired device can rotate it', async t => {
  const host = await mount(t)
  const remoteAdmin = await host.callLocalPairingCode('10.126.126.31')
  assert.equal(remoteAdmin.res.status, 403)
  const bootstrap = await host.callLocalPairingCode()
  assert.equal(bootstrap.res.status, 200)
  const absent = await host.call('pairing-code')
  assert.equal(absent.res.status, 404)
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const rotated = await host.call('pairing-code/rotate', { method: 'POST', token: paired.value.deviceToken })
  assert.equal(rotated.res.status, 200)
  assert.match(rotated.value.pairingCode, /^\d{8}$/)
  assert.notEqual(rotated.value.pairingCode, bootstrap.value.pairingCode)
  assert.equal(host.record.payload.activePairingCodeHash, pairingCodeHash(rotated.value.pairingCode))
})

test('device revocation closes that device active SSE stream', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const response = await fetch(`${host.listenerUrl}${host.config.routePrefix}/session/follow?sessionId=session-a`, {
    headers: { authorization: `Bearer ${paired.value.deviceToken}` },
  })
  const reader = response.body.getReader()
  await reader.read()
  const streamSignal = host.calls.lastFollowSignal
  assert.equal(streamSignal.aborted, false)
  const revoked = await host.call('devices/revoke', {
    method: 'POST', token: paired.value.deviceToken, body: { deviceId: paired.value.deviceId },
  })
  assert.equal(revoked.res.status, 200)
  if (!streamSignal.aborted) await new Promise(resolve => streamSignal.addEventListener('abort', resolve, { once: true }))
  assert.equal(streamSignal.aborted, true)
  await reader.cancel().catch(() => {})
})

test('device revocation immediately removes access', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const revoked = await host.call('devices/revoke', { method: 'POST', token: paired.value.deviceToken, body: { deviceId: paired.value.deviceId } })
  assert.equal(revoked.res.status, 200)
  const after = await host.call('sessions', { token: paired.value.deviceToken })
  assert.equal(after.res.status, 401)
})

test('shared credential stores reject stale concurrent pairing writes', async t => {
  const credentialStore = { record: undefined }
  const first = await mount(t, {}, { credentialStore })
  const second = await mount(t, {}, { credentialStore })
  const firstCode = await first.callLocalPairingCode()
  const firstPair = await first.call('pair', { method: 'POST', body: { pairingCode: firstCode.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  assert.equal(firstPair.res.status, 201)
  const secondCode = await second.callLocalPairingCode()
  const stalePair = await second.call('pair', { method: 'POST', body: { pairingCode: secondCode.value.pairingCode, pairingNonce: 'B'.repeat(43) } })
  assert.equal(stalePair.res.status, 409)
  assert.equal(stalePair.value.error.code, 'pairing/store-conflict')
  assert.equal(credentialStore.records.get(PAIRING_RECORD_KEY).payload.devices.length, 1)
})

test('pairing rolls back in-memory authorization when credential persistence fails', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  host.failPersistence()
  const failed = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  assert.equal(failed.res.status, 500)
  assert.equal((await host.call('instance', { token: failed.value?.deviceToken })).res.status, 401)
  host.restorePersistence()
  const retried = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  assert.equal(retried.res.status, 201)
})

test('revocation rolls back in-memory authorization when credential persistence fails', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  host.failPersistence()
  const failed = await host.call('devices/revoke', { method: 'POST', token: paired.value.deviceToken, body: { deviceId: paired.value.deviceId } })
  assert.equal(failed.res.status, 500)
  assert.equal((await host.call('sessions', { token: paired.value.deviceToken })).res.status, 200)
  host.restorePersistence()
  const revoked = await host.call('devices/revoke', { method: 'POST', token: paired.value.deviceToken, body: { deviceId: paired.value.deviceId } })
  assert.equal(revoked.res.status, 200)
  assert.equal((await host.call('sessions', { token: paired.value.deviceToken })).res.status, 401)
})

test('plugin cleanup waits for an in-flight credential mutation', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const blocked = host.blockNextPersistence()
  const revoke = host.call('devices/revoke', {
    method: 'POST', token: paired.value.deviceToken, body: { deviceId: paired.value.deviceId },
  })
  await blocked.started
  let closed = false
  const closing = host.close().then(() => { closed = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(closed, false)
  blocked.release()
  await closing
  await assert.rejects(revoke)
  assert.equal(closed, true)
})

test('session creation forwards validated cwd and agentPreset', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const created = await host.call('session/new', {
    method: 'POST',
    token: paired.value.deviceToken,
    body: { sessionId: 'client-session-id', cwd: '/tmp/project', agentPreset: 'code' },
  })
  assert.equal(created.res.status, 201)
  assert.deepEqual(host.calls.create[0], { sessionId: 'client-session-id', cwd: '/tmp/project', agentPreset: 'code' })
  const nulPath = await host.call('session/new', { method: 'POST', token: paired.value.deviceToken, body: { cwd: '/tmp/\0project' } })
  assert.equal(nulPath.res.status, 400)
  const unknown = await host.call('session/new', { method: 'POST', token: paired.value.deviceToken, body: { ignored: true } })
  assert.equal(unknown.res.status, 400)
  assert.equal(host.calls.create.length, 1)
})

test('slash commands execute through DSH registry and never become a prompt', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const token = paired.value.deviceToken
  const commands = await host.call('commands', { token, query: '?sessionId=session-a' })
  assert.equal(commands.res.status, 200)
  assert.equal(commands.value.items[0].name, 'compact')
  assert.equal(commands.value.items[0].definitionId, 'compact-definition')
  const result = await host.call('session/send', { method: 'POST', token, body: { sessionId: 'session-a', content: [{ type: 'text', text: '/compact' }] } })
  assert.equal(result.res.status, 200)
  assert.equal(result.value.kind, 'command')
  assert.equal(result.value.commandId, 'command-test')
  assert.equal(host.calls.execute.length, 1)
  assert.equal(host.calls.execute[0].signal.aborted, false)
  assert.equal(host.calls.prompt.length, 0)
  const clientRequestId = '0ca72a49-6f7f-4c73-9c36-4a5fb084d51a'
  const ordinary = await host.call('session/send', { method: 'POST', token, body: { sessionId: 'session-a', requestId: clientRequestId, content: [{ type: 'text', text: 'hello' }] } })
  assert.equal(ordinary.res.status, 202)
  assert.match(ordinary.value.requestId, new RegExp(`^native-${paired.value.deviceId}-${clientRequestId}$`))
  assert.equal(host.calls.prompt.length, 1)
  assert.equal(host.calls.prompt[0].value.requestId, ordinary.value.requestId)
  const unknown = await host.call('session/send', { method: 'POST', token, body: { sessionId: 'session-a', content: [{ type: 'text', text: '/unknown' }] } })
  assert.equal(unknown.res.status, 404)
  assert.equal(host.calls.prompt.length, 1)
})

test('Host errors retain stable RemoteError codes and hide internal messages', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const missing = await host.call('commands', { token: paired.value.deviceToken, query: '?sessionId=missing' })
  assert.equal(missing.res.status, 404)
  assert.equal(missing.value.error.code, 'session/not-found')

  host.calls.promptError = { isDSHRemoteError: true, code: 'session/invalid-time-zone', message: 'bad timezone' }
  const invalid = await host.call('session/send', {
    method: 'POST',
    token: paired.value.deviceToken,
    body: { sessionId: 'session-a', clientTimeZone: 'invalid', content: [{ type: 'text', text: 'hello' }] },
  })
  assert.equal(invalid.res.status, 400)
  assert.equal(invalid.value.error.code, 'session/invalid-time-zone')

  host.calls.promptError = { isDSHRemoteError: true, code: 'gateway/internal', message: 'internal secret' }
  const internal = await host.call('session/send', {
    method: 'POST',
    token: paired.value.deviceToken,
    body: { sessionId: 'session-a', content: [{ type: 'text', text: 'hello' }] },
  })
  assert.equal(internal.res.status, 503)
  assert.equal(internal.value.error.code, 'bridge-error')
  assert.equal(internal.value.error.message, 'internal bridge error')
})

test('session follow streams snapshot cursor and cancels on client disconnect', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const response = await fetch(`${host.listenerUrl}${host.config.routePrefix}/session/follow?sessionId=session-a&maxMessages=12`, {
    headers: { authorization: `Bearer ${paired.value.deviceToken}` },
  })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /text\/event-stream/)
  const reader = response.body.getReader()
  const first = await reader.read()
  const text = new TextDecoder().decode(first.value)
  assert.match(text, /id: 4\nevent: snapshot/)
  assert.equal(host.calls.follow[0].maxMessages, 12)
  assert.equal(host.calls.follow[0].assistantStream, true)
  await reader.cancel()
  const signal = host.calls.lastFollowSignal
  if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
  assert.equal(signal.aborted, true)
})

test('approval and open questions use the waterfall, first mobile reply wins, and continued answers use DSH service', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const token = paired.value.deviceToken
  const approvalHandler = host.eventHandlers.get('approval/request')
  const questionHandler = host.eventHandlers.get('user-questions/request')
  assert.equal(typeof approvalHandler, 'function')
  assert.equal(typeof questionHandler, 'function')

  let delegated = 0
  const fallback = await approvalHandler({ agent: { id: 'session-a' }, toolName: 'shell' }, async () => {
    delegated++
    return 'rejected-by-fallback'
  })
  assert.equal(fallback, 'rejected-by-fallback')
  assert.equal(delegated, 1)

  const response = await fetch(`${host.listenerUrl}${host.config.routePrefix}/session/follow?sessionId=session-a`, {
    headers: { authorization: `Bearer ${token}` },
  })
  const reader = response.body.getReader()
  await reader.read()

  const before = (await host.call('sessions', { token })).value
  const approval = approvalHandler({
    agent: { id: 'session-a' }, toolName: 'shell', callId: 'tool-a', reason: 'Run command?',
  }, async () => 'rejected-by-fallback')
  const listedApproval = await host.call('interactions', { token, query: '?sessionId=session-a' })
  const waiting = (await host.call('sessions', { token, query: '?rev=' + before.revision })).value
  assert.equal(waiting.items[0].hasPendingInput, true)
  assert.notEqual(waiting.revision, before.revision)
  assert.equal(listedApproval.value.items.length, 1)
  assert.equal(listedApproval.value.items[0].kind, 'approval')
  const wrongSession = await host.call('interactions/respond', {
    method: 'POST', token,
    body: { interactionId: listedApproval.value.items[0].interactionId, sessionId: 'other-session', outcome: 'allowed-once' },
  })
  assert.equal(wrongSession.res.status, 403)
  const responses = await Promise.all([
    host.call('interactions/respond', {
      method: 'POST', token,
      body: { interactionId: listedApproval.value.items[0].interactionId, sessionId: 'session-a', outcome: 'allowed-once' },
    }),
    host.call('interactions/respond', {
      method: 'POST', token,
      body: { interactionId: listedApproval.value.items[0].interactionId, sessionId: 'session-a', outcome: 'rejected' },
    }),
  ])
  assert.deepEqual(responses.map(result => result.res.status).sort(), [200, 409])
  const approved = responses.find(result => result.res.status === 200)
  assert.equal(approved.res.status, 200)
  assert.equal(await approval, approved.value.outcome)
  const cleared = (await host.call('sessions', { token, query: '?rev=' + waiting.revision })).value
  assert.equal(Boolean(cleared.items[0].hasPendingInput), false)
  assert.equal(cleared.revision, before.revision)
  const stale = await host.call('interactions/respond', {
    method: 'POST', token,
    body: { interactionId: listedApproval.value.items[0].interactionId, sessionId: 'session-a', outcome: 'allowed-once' },
  })
  assert.equal(stale.res.status, 409)

  const question = questionHandler({
    agent: { id: 'session-a' },
    questions: [{ id: 'choice', question: 'Choose', options: [{ label: 'yes' }, { label: 'no' }] }],
  }, async () => { throw new Error('mobile answerer should claim this request') })
  const listedQuestion = await host.call('interactions', { token, query: '?sessionId=session-a' })
  assert.equal(listedQuestion.value.items.length, 1)
  assert.equal(listedQuestion.value.items[0].kind, 'question')
  const answer = { answers: [{ id: 'choice', selected: ['yes'] }] }
  const answered = await host.call('interactions/respond', {
    method: 'POST', token, body: { interactionId: listedQuestion.value.items[0].interactionId, sessionId: 'session-a', answer }
  })
  assert.equal(answered.res.status, 200)
  assert.deepEqual(await question, answer)

  const continued = await host.call('question/answer', {
    method: 'POST', token,
    body: { sessionId: 'session-a', callId: 'call-continued', answer },
  })
  assert.equal(continued.res.status, 200)
  assert.equal(host.calls.questionAnswer[0].callId, 'call-continued')
  const expired = await host.call('question/answer', {
    method: 'POST', token,
    body: { sessionId: 'session-a', callId: 'expired-call', answer },
  })
  assert.equal(expired.res.status, 409)
  const invalidAnswer = await host.call('question/answer', {
    method: 'POST', token,
    body: { sessionId: 'session-a', callId: 'bad-answer', answer },
  })
  assert.equal(invalidAnswer.res.status, 400)
  assert.equal(invalidAnswer.value.error.code, 'BAD_ANSWER')
  await reader.cancel()
})

test('plugin cleanup delegates pending mobile interactions and removes waterfall listeners', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const response = await fetch(`${host.listenerUrl}${host.config.routePrefix}/session/follow?sessionId=session-a`, {
    headers: { authorization: `Bearer ${paired.value.deviceToken}` },
  })
  const reader = response.body.getReader()
  await reader.read()
  const handler = host.eventHandlers.get('approval/request')
  const pending = handler({ agent: { id: 'session-a' }, toolName: 'shell' }, async () => 'delegated')
  assert.equal((await host.call('interactions', { token: paired.value.deviceToken, query: '?sessionId=session-a' })).value.items.length, 1)
  await host.close()
  assert.equal(await pending, 'delegated')
  assert.equal(host.eventHandlers.size, 0)
})

test('request abort reaches DSH prompt and event page calls', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const token = paired.value.deviceToken
  await host.call('sessions', { token })
  await host.call('session/messages', { token, query: '?sessionId=session-a&beforeSeq=12&throughSeq=20&maxMessages=3' })
  assert.equal(host.calls.lastListSignal.aborted, false)
  assert.equal(host.calls.lastEventsSignal.aborted, false)
  assert.equal(host.calls.lastEventsRequest.beforeSeq, 12)
  assert.equal(host.calls.lastEventsRequest.throughSeq, 20)
  assert.equal(host.calls.lastEventsRequest.maxMessages, 3)

  const held = host.blockNextPrompt()
  const controller = new AbortController()
  const request = host.call('session/send', {
    method: 'POST', token, signal: controller.signal,
    body: { sessionId: 'session-a', content: [{ type: 'text', text: 'held prompt' }] },
  })
  await held.started
  controller.abort()
  await assert.rejects(request)
  const serviceSignal = await held.aborted
  assert.equal(serviceSignal.aborted, true)
})

test('only single-text prompts are admitted and HTTP verbs are checked', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const token = paired.value.deviceToken
  const wrongVerb = await host.call('sessions', { method: 'POST', token })
  assert.equal(wrongVerb.res.status, 405)
  const multi = await host.call('session/send', { method: 'POST', token, body: { sessionId: 'session-a', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] } })
  assert.equal(multi.res.status, 400)
  const invalidRequestId = await host.call('session/send', {
    method: 'POST', token,
    body: { sessionId: 'session-a', requestId: 'same-id-forever', content: [{ type: 'text', text: 'hello' }] },
  })
  assert.equal(invalidRequestId.res.status, 400)
  assert.equal(host.calls.prompt.length, 0)
})

test('session follow destroys stream when a single SSE frame exceeds 2 MiB', async t => {
  const host = await mount(t)
  const bootstrap = await host.callLocalPairingCode()
  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: bootstrap.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  host.setNextFollowFrame({ type: 'event', event: { seq: 9, data: 'x'.repeat(2 * 1024 * 1024 + 128) } })
  const response = await fetch(`${host.listenerUrl}${host.config.routePrefix}/session/follow?sessionId=session-a`, {
    headers: { authorization: `Bearer ${paired.value.deviceToken}` },
  })
  assert.equal(response.status, 200)
  await assert.rejects(() => response.text())
})

test('terminal routes enforce availability, ownership, lifecycle, input ordering, and revoke cleanup', async t => {
  const missingHost = await mount(t, {}, { withTerminal: false })
  const missingBoot = await missingHost.callLocalPairingCode()
  const missingPair = await missingHost.call('pair', { method: 'POST', body: { pairingCode: missingBoot.value.pairingCode, pairingNonce: PAIRING_NONCE } })
  const unavailable = await missingHost.call('terminals', { token: missingPair.value.deviceToken, query: '?sessionId=session-a' })
  assert.equal(unavailable.res.status, 503)
  assert.equal(unavailable.value.error.code, 'terminal-unavailable')

  const host = await mount(t)
  const boot1 = await host.callLocalPairingCode()
  const device1 = await host.call('pair', { method: 'POST', body: { pairingCode: boot1.value.pairingCode, pairingNonce: PAIRING_NONCE, deviceName: 'phone-1' } })
  const boot2 = await host.callLocalPairingCode()
  const device2 = await host.call('pair', { method: 'POST', body: { pairingCode: boot2.value.pairingCode, pairingNonce: 'B'.repeat(43), deviceName: 'phone-2' } })
  const token1 = device1.value.deviceToken
  const token2 = device2.value.deviceToken

  const env = await host.call('terminal/env', { token: token1, query: '?sessionId=session-a' })
  assert.equal(env.res.status, 200)
  assert.equal(env.value.shells[0].name, 'bash')

  const created = await host.call('terminal/new', {
    method: 'POST', token: token1,
    body: { sessionId: 'session-a', terminalId: 'term-1', cols: 80, rows: 24 },
  })
  assert.equal(created.res.status, 201)
  assert.equal(created.value.terminal.id, 'term-1')

  const renamed = await host.call('terminal/rename', {
    method: 'POST', token: token1,
    body: { sessionId: 'session-a', terminalId: 'term-1', title: 'build' },
  })
  assert.equal(renamed.res.status, 200)
  const listed = await host.call('terminals', { token: token1, query: '?sessionId=session-a' })
  assert.equal(listed.value.items[0].title, 'build')

  const sseRes = await fetch(`${host.listenerUrl}${host.config.routePrefix}/terminal/follow?sessionId=session-a&terminalId=term-1`, {
    headers: { authorization: `Bearer ${token1}` },
  })
  assert.equal(sseRes.status, 200)
  const reader = sseRes.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const readUntil = async pattern => {
    while (!pattern.test(buffer)) {
      const { value, done } = await reader.read()
      if (done) throw new Error(`stream ended before ${pattern}`)
      buffer += decoder.decode(value, { stream: true })
    }
    return buffer
  }
  await readUntil(/event: snapshot/)
  const attachmentMatch = /"attachmentId":"([^"]+)"/.exec(buffer)
  assert.ok(attachmentMatch, 'expected attachmentId in attached SSE event')
  const attachmentId = attachmentMatch[1]

  const foreignInput = await host.call('terminal/input', {
    method: 'POST', token: token2,
    body: { sessionId: 'session-a', terminalId: 'term-1', attachmentId, type: 'write', data: 'whoami\n' },
  })
  assert.equal(foreignInput.res.status, 403)

  const writeRes = await host.call('terminal/input', {
    method: 'POST', token: token1,
    body: { sessionId: 'session-a', terminalId: 'term-1', attachmentId, type: 'write', data: 'ls\n', typed: true },
  })
  assert.equal(writeRes.res.status, 202)
  assert.equal(writeRes.value.sequence, 1)
  await readUntil(/echo:ls\\n/)

  const resizeRes = await host.call('terminal/input', {
    method: 'POST', token: token1,
    body: { sessionId: 'session-a', terminalId: 'term-1', attachmentId, type: 'resize', cols: 100, rows: 32 },
  })
  assert.equal(resizeRes.res.status, 202)
  assert.equal(resizeRes.value.sequence, 2)
  await readUntil(/event: ack\ndata: \{"type":"ack","sequence":2\}/)

  const revoked = await host.call('devices/revoke', { method: 'POST', token: token1, body: { deviceId: device1.value.deviceId } })
  assert.equal(revoked.res.status, 200)
  await assert.rejects(() => readUntil(/never-arrives/))
  const closed = await host.call('terminal/close', { method: 'POST', token: token2, body: { sessionId: 'session-a', terminalId: 'term-1' } })
  assert.equal(closed.res.status, 200)
  assert.deepEqual(host.calls.terminalCloses, ['term-1'])
})

test('discovery routes (workspaces, directories, agent-presets, models) and pairUri work safely', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-bridge-dir-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const host = await mount(t, { listenHost: LOOPBACK, listenPort: 0, pairingCode: '00998877' })
  const code = await host.callLocalPairingCode()
  assert.equal(code.res.status, 200)
  assert.equal(typeof code.value.hostUrl, 'string')
  assert.ok(String(code.value.pairUri).startsWith('dshnative://pair?'))

  const paired = await host.call('pair', { method: 'POST', body: { pairingCode: '00998877', pairingNonce: PAIRING_NONCE, deviceName: 'phone' } })
  assert.equal(paired.res.status, 201)
  const token = paired.value.deviceToken

  // Graceful empty responses when optional DSH services aren't mounted
  const ws = await host.call('workspaces', { token })
  assert.equal(ws.res.status, 200)
  assert.equal(ws.value.available, false)
  assert.deepEqual(ws.value.items, [])

  const presets = await host.call('agent-presets', { token })
  assert.equal(presets.res.status, 200)
  assert.equal(presets.value.available, false)
  assert.deepEqual(presets.value.items, [])

  const models = await host.call('models', { token })
  assert.equal(models.res.status, 200)
  assert.equal(models.value.available, false)
  assert.deepEqual(models.value.providers, [])

  // Directory create + browse fallback via node:fs
  const created = await host.call('directory/create', { method: 'POST', token, body: { path: dir, name: 'my-proj' } })
  assert.equal(created.res.status, 201)
  assert.ok(created.value.path.endsWith('/my-proj'))

  const badCreate = await host.call('directory/create', { method: 'POST', token, body: { path: dir, name: '../escape' } })
  assert.equal(badCreate.res.status, 400)

  const listed = await host.call(`directories?path=${encodeURIComponent(dir)}`, { token })
  assert.equal(listed.res.status, 200)
  assert.equal(listed.value.entries.length, 1)
  assert.equal(listed.value.entries[0].name, 'my-proj')
})
