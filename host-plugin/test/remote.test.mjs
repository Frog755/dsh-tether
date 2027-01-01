import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { Account, gatewayUrl, SERVER } from '../remote/account.js'
import { Channel, envelope } from '../remote/channel.js'
import { parseWireJson } from '../remote/codec.js'
import { negotiate, streamChannel } from '../remote/stream.js'
import { serveChannel, remotePeer } from '../remote/host.js'
import { base64, x25519Keygen } from '../remote/vendor.js'

function identity(role, start) {
  const bytes = offset => Uint8Array.from({ length: 32 }, (_, i) => offset + i)
  const pair = x25519Keygen(() => bytes(start))
  const device = { deviceId: 'noise-vector-' + role, role, identityKey: base64.encode(pair.publicKey) }
  return { state: { device, privateKey: base64.encode(pair.secretKey) }, rng: () => bytes(start + 64) }
}

function pair() {
  const client = identity('client', 0)
  const host = identity('host', 32)
  const outgoing = [], incoming = []
  const id = 'noise-vector-connection'
  const tx = new Channel(client, host.state.device, id, (_, p) => outgoing.push(p))
  const rx = new Channel(host, client.state.device, id, (_, p) => incoming.push(p))
  return { tx, rx, outgoing, incoming }
}

test('upstream v1 Noise IK vector (ds-harness-remote packages/protocol/fixtures/crypto/v1)', () => {
  const { tx } = pair()
  const buf = new Uint8Array(256)
  const n = tx.handshake.writeMessage(Buffer.from('client-init'), buf)
  assert.equal(base64.encode(buf.slice(0, n)), 'eaYx7t4b-cmPEgMs3q3Q56B5OY_HhriMyEbsia-FpRp-kjJIiJmQmwjR-nKoDj1SL3vwITlzJcTi-x6Vk919oaRIWCFMjsMQmpXAzkidWgV1MTVaK2PLopKyb8sR-tY1Foz-zbR5aoVUwtc')
  const response = base64.decode('Z13VdO13iTELPS52gfN5C0ZsdzsVIf7PNld5WDcepS_C2QNpZJIbEbA4SFnxGH_ZLHRrScqJPg8')
  const size = tx.handshake.readMessage(response, buf)
  assert.equal(new TextDecoder().decode(buf.slice(0, size)), 'host-ack')
  assert.equal(base64.encode(tx.handshake.finalize().sendVec(Buffer.from('client transport 0'))),
    'sG_tz-hUa8eiulwCZPVQoe-Pg0FsJ-AN7VvOtq724CfMNw')
})

test('encrypted multi-frame Tether request, restricted dispatch, replay rejection', async () => {
  const { tx, rx, outgoing, incoming } = pair()
  tx.write(1)
  rx.accept(outgoing.shift(), true)
  tx.accept(incoming.shift(), false)
  let calls = 0
  serveChannel(rx, async (req, res) => {
    assert.equal(req[remotePeer], 'noise-vector-client')
    assert.equal(req.headers.authorization, 'Bearer sample')
    assert.equal(req.socket, undefined)
    for await (const chunk of req) assert.equal(chunk, '中文'.repeat(32000))
    calls++
    res.writeHead(200)
    res.end('ok')
  })
  const message = path => envelope(randomUUID(), 'rpc.request', {
    method: 'tether.request', params: { path, method: 'POST', authorization: 'Bearer sample', body: '中文'.repeat(32000) },
  })
  tx.post(message('/api/companion/v1/sessions'))
  assert.ok(outgoing.length > 1)
  assert.ok(!JSON.stringify(outgoing).includes('Bearer'))
  const first = outgoing[0]
  for (const p of outgoing.splice(0)) rx.receive(p)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  tx.onmessage = m => assert.equal(m.payload.result.status, 200)
  tx.receive(incoming.shift())
  tx.post(message('https://example.org'))
  for (const p of outgoing) rx.receive(p)
  tx.onmessage = m => assert.equal(m.payload.result.status, 400)
  tx.receive(incoming.shift())
  assert.equal(calls, 1)
  assert.throws(() => rx.receive(first))
})

test('validate gateway origin pairing and duplicate JSON keys', () => {
  const direct = gatewayUrl(SERVER, { lane: 'standard' })
  assert.equal(direct, 'wss://dsh.r2049.cn/ws/v1/connect')
  assert.throws(() => gatewayUrl(SERVER, { lane: 'pro', apiBaseUrl: 'https://example.org', deviceWsUrl: direct }))
  assert.throws(() => parseWireJson('{"v":1,"v":2}'))
})

test('concurrent refresh is serialized and a changed peer key cannot replace a local pin', async () => {
  const matching = { deviceId: randomUUID(), membershipId: 'member', identityKey: base64.encode(randomBytes(32)), role: 'host' }
  const account = new Account({ role: 'client', uuid: randomUUID, rng: randomBytes, save: async () => {} })
  let refreshes = 0
  const tokens = { accessToken: randomUUID(), refreshToken: randomUUID(),
    accessTokenExpiresAt: Date.now() + 3600000, refreshTokenExpiresAt: Date.now() + 86400000 }
  account.api = async path => {
    if (path === 'auth/login') return { token: 'temporary' }
    if (path === 'devices/register') return { ...tokens, accessTokenExpiresAt: 1 }
    if (path === 'auth/refresh') { refreshes++; return tokens }
    return matching
  }
  await account.login({ email: 'test', password: 'not-stored', name: 'test' })
  assert.ok(!JSON.stringify(account.state).includes('not-stored'))
  await Promise.all([account.token(), account.token()])
  assert.equal(refreshes, 1)
  await account.verify(matching.deviceId)
  matching.identityKey = base64.encode(randomBytes(32))
  await assert.rejects(account.verify(matching.deviceId), /公钥/)
})

test('provider login validates browser destination and ignores cancelled authorization', async () => {
  const account = new Account({ role: 'client' })
  const provider = { id: 'test', displayName: 'Example', qrStartUrl: '/api/v1/auth/oauth/qr/start?provider=test' }
  account.api = async () => ({ items: [provider, provider, { ...provider, id: 'other' }] })
  assert.deepEqual(await account.providers(), [{ id: 'test', displayName: 'Example' }])

  const qrId = randomUUID()
  const start = { qrId, expiresIn: 60, provider: 'test', scanUrl: SERVER + '.example.org/login' }
  account.api = async () => start
  await assert.rejects(account.startLogin('test'), /授权链接无效/)
  start.scanUrl = SERVER + '/login'
  const session = await account.startLogin('test')
  const token = randomUUID()
  account.api = async () => ({ status: 'complete', token })
  const logins = []
  account.login = async value => logins.push(value)
  assert.equal(await account.pollLogin(session, 'Phone', () => false), false)
  assert.deepEqual(logins, [])
  assert.equal(await account.pollLogin(session, 'Phone', () => true), true)
  assert.deepEqual(logins, [{ name: 'Phone', accountToken: token }])
})

test('plugin stream reassembles split headers and UTF-8 payloads in order', async () => {
  const frames = []
  const stream = streamChannel({}, async packet => frames.push(packet), () => {})
  const received = []
  stream.onmessage = message => received.push(message)
  const messages = ['你好'.repeat(15000), 'done'].map(text => envelope(randomUUID(), 'event', { text }))
  for (const message of messages) stream.post(message)
  await new Promise(resolve => setImmediate(resolve))
  const wire = Buffer.concat(frames)
  stream.receive(wire.subarray(0, 2))
  for (let i = 2; i < wire.length; i += 1021) stream.receive(wire.subarray(i, i + 1021))
  assert.deepEqual(received, messages)
  assert.throws(() => stream.receive(new Uint8Array(4)), /长度无效/)
})

test('only the legacy empty 400 selects standalone Tether when opening a stream', async () => {
  const raw = {
    peer: { deviceId: randomUUID() },
    close() { this.onclose() },
    post({ id, payload }) {
      if (payload.method === 'harness.transport.describe') {
        this.onmessage(envelope(randomUUID(), 'rpc.response', { requestId: id, result: this.description }))
      } else {
        assert.equal(payload.method, 'plugin.stream')
        assert.equal(payload.params.endpoint, 'tether/companion')
        assert.equal(payload.params.packageName, 'dsh-native-bridge')
        this.onmessage(envelope(randomUUID(), 'rpc.error', { requestId: id }))
      }
    },
  }
  raw.description = { status: 400, body: '' }
  assert.equal(await negotiate(raw, randomUUID), raw)
  raw.description = { capabilities: ['plugin.stream.v1'] }
  await assert.rejects(negotiate(raw, randomUUID), /第三方插件授权/)
})

test('a timed out probe replaces only an idle peer and leaves concurrent work intact', async () => {
  const { RemoteClient } = await import('../remote/client.js')
  const { Control } = await import('../remote/channel.js')
  const url = 'wss://example.org'
  const client = new RemoteClient({ uuid: randomUUID, verify: async deviceId => ({ deviceId }), gateway: async () => url })
  const control = Object.create(Control.prototype)
  let writes = 0
  Object.assign(control, {
    ready: { promise: Promise.resolve(), reject() {} }, channels: new Map(), socket: { close() {} },
    async connect(peer) {
      const link = {
        id: randomUUID(), peer,
        close() { if (!this.closed) { this.closed = true; this.onclose() } },
        post({ id, payload }) {
          if (payload.method === 'harness.transport.describe') {
            this.onmessage(envelope(randomUUID(), 'rpc.response', { requestId: id, result: { status: 400, body: '' } }))
          } else if (payload.params.method === 'POST') writes++
        },
      }
      this.channels.set(link.id, link)
      return link
    },
  })
  client.controls.set(url, control)
  const a = await client.channel('a'), b = await client.channel('b')
  const cancel = async (host, probe, method = 'GET') => {
    const ctrl = new AbortController()
    const request = client.request(host, {method, path: '/api/companion/v1/instance'}, ctrl.signal, undefined, probe)
    await new Promise(resolve => setImmediate(resolve))
    ctrl.abort()
    await assert.rejects(request, /取消或超时/)
  }
  await cancel('a', false)
  assert.equal(await client.channel('a'), a)
  const ctrl = new AbortController()
  const write = client.request('a', {method:'POST',path:'/api/companion/v1/send'}, ctrl.signal)
  await cancel('a', true)
  assert.equal(a.pending.size, 1)
  assert.equal(a.closed, undefined)
  ctrl.abort()
  await assert.rejects(write, /取消或超时/)
  await cancel('a', true)
  assert.equal(a.closed, true)
  assert.equal(client.channels.has('a'), false)
  assert.equal(await client.channel('b'), b)
  assert.notEqual(await client.channel('a'), a)
  assert.equal(writes, 1)
  await cancel('b', true)
  await cancel('a', true)
  assert.equal(control.closed, true)
  assert.equal(client.channels.size, 0)
})

test('oversized outbound message rejects without closing shared Remote stream channel', async () => {
  let shutdownCalled = 0
  const frames = []
  const stream = streamChannel({}, async packet => frames.push(packet), () => { shutdownCalled += 1 })
  const received = []
  stream.onmessage = message => received.push(message)

  // Construct an envelope exceeding MAX_SECURE_MESSAGE_BYTES (4 MiB), matching a 3 MiB raw JPEG (~4 MiB Base64 + JSON).
  const huge = envelope(randomUUID(), 'rpc.request', {
    method: 'tether.request',
    params: { method: 'POST', path: '/api/companion/v1/session/send', body: 'A'.repeat(4 * 1024 * 1024) },
  })
  assert.throws(() => stream.post(huge), /DSH Remote 消息过大/)
  assert.equal(stream.closed, false)
  assert.equal(shutdownCalled, 0)

  // Shared channel remains healthy for subsequent messages / SSE frames.
  const okMsg = envelope(randomUUID(), 'event', { text: 'still alive' })
  stream.post(okMsg)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(frames.length, 1)
  stream.receive(frames[0])
  assert.deepEqual(received, [okMsg])
})
