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

test('cancelling a request on a saturated Remote stream queue keeps shared channel and concurrent SSE alive', async () => {
  const { RemoteClient } = await import('../remote/client.js')
  const { Control } = await import('../remote/channel.js')
  const url = 'wss://example.org'

  let releaseWrite
  const writeHold = new Promise(resolve => { releaseWrite = resolve })
  const written = []
  let shutdownCalled = 0

  function fillDataQueue(stream) {
    const big = envelope(randomUUID(), 'rpc.request', {
      method: 'tether.request',
      params: { method: 'POST', path: '/api/companion/v1/session/send', body: 'X'.repeat(4 * 1024 * 1024 - 1024) },
    })
    stream.post(big)
    stream.post(big)
    // Fill remaining few KiB up to the 8 MiB data limit.
    const small = envelope(randomUUID(), 'event', { pad: 's'.repeat(128) })
    while (true) {
      try { stream.post(small) }
      catch (err) {
        assert.equal(err?.code, 'remote/queue-full')
        break
      }
    }
  }

  function fillControlReserve(stream) {
    const ctrl = envelope(randomUUID(), 'rpc.error', { pad: 'C'.repeat(4000) })
    while (true) {
      try { stream.post(ctrl, { control: true }) }
      catch (err) {
        assert.equal(err?.code, 'remote/queue-full')
        break
      }
    }
    const tiny = envelope(randomUUID(), 'rpc.error', { pad: 'c'.repeat(64) })
    while (true) {
      try { stream.post(tiny, { control: true }) }
      catch (err) {
        assert.equal(err?.code, 'remote/queue-full')
        break
      }
    }
  }

  const stream = streamChannel({ deviceId: 'host-q' }, async packet => {
    written.push(packet)
    await writeHold
  }, () => { shutdownCalled += 1 })
  fillDataQueue(stream)
  assert.equal(stream.closed, false)

  const client = new RemoteClient({ uuid: randomUUID, verify: async deviceId => ({ deviceId }), gateway: async () => url })
  const control = Object.create(Control.prototype)
  Object.assign(control, {
    ready: { promise: Promise.resolve(), reject() {} },
    channels: new Map(),
    socket: { close() {} },
  })
  client.controls.set(url, control)
  client.attach(stream)
  client.channels.set('host-q', Promise.resolve(stream))

  // New data requests fail cleanly with remote/queue-full without closing the shared channel.
  const req1 = client.request('host-q', { method: 'GET', path: '/api/companion/v1/sessions' })
  await assert.rejects(req1, err => err?.code === 'remote/queue-full')
  assert.equal(stream.closed, false)
  assert.equal(shutdownCalled, 0)

  // Two requests already in-flight BEFORE queue saturates:
  const stream2 = streamChannel({ deviceId: 'host-q2' }, async packet => {
    written.push(packet)
    await writeHold
  }, () => { shutdownCalled += 1 })
  client.attach(stream2)
  client.channels.set('host-q2', Promise.resolve(stream2))

  const acA = new AbortController()
  const acB = new AbortController()
  const acC = new AbortController()
  const sseB = []
  const pA = client.request('host-q2', { method: 'GET', path: '/api/companion/v1/sessions' }, acA.signal)
  const pB = client.request('host-q2', { method: 'GET', path: '/api/companion/v1/session/follow' }, acB.signal, c => sseB.push(c))
  const pC = client.request('host-q2', { method: 'GET', path: '/api/companion/v1/workspaces' }, acC.signal)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stream2.pending.size, 3)

  // 1) Saturate the 8 MiB data queue: cancelling A uses the dedicated 256 KiB control reserve and succeeds!
  fillDataQueue(stream2)
  acA.abort()
  await assert.rejects(pA, /取消或超时/)
  assert.equal(stream2.closed, false)
  assert.equal(stream2.pending.size, 2)

  // 2) Now ALSO exhaust the 256 KiB control reserve completely: cancelling C hits remote/queue-full,
  //    but client.js MUST NOT close the shared channel and concurrent SSE B MUST remain alive!
  fillControlReserve(stream2)
  acC.abort()
  await assert.rejects(pC, /取消或超时/)
  assert.equal(stream2.closed, false)
  assert.equal(stream2.pending.size, 1)
  assert.equal(shutdownCalled, 0)

  // Concurrent SSE request B still receives chunks and completes cleanly!
  const [idB] = stream2.pending.keys()
  stream2.onmessage(envelope(randomUUID(), 'event', { name: 'tether.data', requestId: idB, data: { status: 200, body: 'data: ok\n\n' } }))
  stream2.onmessage(envelope(randomUUID(), 'rpc.response', { requestId: idB, result: { status: 200, body: '' } }))
  const resB = await pB
  assert.equal(resB.status, 200)
  assert.deepEqual(sseB, ['data: ok\n\n'])

  releaseWrite()
  await new Promise(resolve => setImmediate(resolve))
})

test('serveChannel on saturated Remote queue never leaks unhandledRejection and handles drain backpressure', async () => {
  const { serveChannel } = await import('../remote/host.js')
  const unhandled = []
  const onUnhandled = reason => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)

  let releaseWrite
  const hold = new Promise(resolve => { releaseWrite = resolve })
  let shutdownCalled = 0
  const stream = streamChannel({ deviceId: 'peer-host-sat' }, async () => { await hold }, () => { shutdownCalled += 1 })

  // Fill both the 8 MiB data queue and the 256 KiB control reserve to 100%.
  const big = envelope(randomUUID(), 'event', { data: 'Z'.repeat(4 * 1024 * 1024 - 1024) })
  stream.post(big)
  stream.post(big)
  const small = envelope(randomUUID(), 'event', { data: 'z'.repeat(128) })
  while (true) {
    try { stream.post(small) } catch { break }
  }
  const ctrl = envelope(randomUUID(), 'rpc.error', { pad: 'C'.repeat(4000) })
  while (true) {
    try { stream.post(ctrl, { control: true }) } catch { break }
  }
  const tiny = envelope(randomUUID(), 'rpc.error', { pad: 'c'.repeat(64) })
  while (true) {
    try { stream.post(tiny, { control: true }) } catch { break }
  }

  let closedCount = 0
  serveChannel(stream, async (req, res) => {
    res.on('close', () => { closedCount += 1 })
    if (req.url === '/api/companion/v1/fail') {
      throw new Error('handler failure while queue full')
    }
    if (req.url === '/api/companion/v1/sse') {
      res.writeHead(200)
      const ok = res.write('data: chunk\n\n')
      assert.equal(ok, false)
      return
    }
    res.writeHead(200)
    res.end(JSON.stringify({ ok: true, payload: 'ok' }))
  })

  // Trigger all 3 paths while queue + control reserve are 100% saturated:
  stream.onmessage(envelope('req-fail', 'rpc.request', {
    method: 'tether.request',
    params: { method: 'GET', path: '/api/companion/v1/fail' },
  }))
  stream.onmessage(envelope('req-end', 'rpc.request', {
    method: 'tether.request',
    params: { method: 'GET', path: '/api/companion/v1/end' },
  }))
  stream.onmessage(envelope('req-sse', 'rpc.request', {
    method: 'tether.request',
    params: { method: 'GET', path: '/api/companion/v1/sse' },
  }))

  await new Promise(resolve => setTimeout(resolve, 30))
  process.off('unhandledRejection', onUnhandled)

  assert.deepEqual(unhandled, [])
  assert.equal(stream.closed, false)
  assert.equal(shutdownCalled, 0)
  assert.equal(closedCount, 3)

  releaseWrite()
  await new Promise(resolve => setImmediate(resolve))
})

test('coalesced request + cancel in one stream chunk never invokes host dispatch', async () => {
  const { serveChannel } = await import('../remote/host.js')
  const packets = []
  const sender = streamChannel({ deviceId: 'c1' }, async packet => packets.push(packet), () => {})
  const hostStream = streamChannel({ deviceId: 'c1' }, async () => {}, () => {})

  let dispatched = 0
  serveChannel(hostStream, async (_req, res) => {
    dispatched += 1
    res.writeHead(200)
    res.end(JSON.stringify({ ok: true }))
  })

  const reqId = randomUUID()
  sender.post(envelope(reqId, 'rpc.request', {
    method: 'tether.request',
    params: { method: 'POST', path: '/api/companion/v1/session/send', body: '{"sessionId":"s1","content":[{"type":"text","text":"hi"}]}' },
  }))
  sender.post(envelope(randomUUID(), 'rpc.request', {
    method: 'tether.cancel',
    params: { requestId: reqId },
  }), { control: true })
  await new Promise(resolve => setImmediate(resolve))

  // Deliver BOTH packets coalesced in a single receive() call.
  hostStream.receive(Buffer.concat(packets))
  await new Promise(resolve => setTimeout(resolve, 20))

  assert.equal(dispatched, 0)
  assert.equal(hostStream.closed, false)
})

test('dual-endpoint RemoteClient + serveChannel replays deferred cancel on drain and releases host SSE subscription', async () => {
  const { RemoteClient } = await import('../remote/client.js')
  const { Control } = await import('../remote/channel.js')
  const { serveChannel } = await import('../remote/host.js')
  const url = 'wss://example.org'

  let gate = null
  const blockClientSend = () => {
    let release
    gate = new Promise(resolve => { release = resolve })
    return () => { const r = release; gate = null; r() }
  }

  let clientStream, hostStream
  clientStream = streamChannel({ deviceId: 'host-dual' }, async packet => {
    if (gate) await gate
    hostStream.receive(packet)
  }, () => { hostStream?.close() })
  hostStream = streamChannel({ deviceId: 'client-dual' }, async packet => {
    clientStream.receive(packet)
  }, () => { clientStream?.close() })

  const activeHostRequests = new Map()
  serveChannel(hostStream, async (req, res) => {
    const token = randomUUID()
    activeHostRequests.set(token, res)
    res.on('close', () => activeHostRequests.delete(token))
    if (req.url === '/api/companion/v1/session/follow') {
      res.writeHead(200)
      res.write('event: session/heartbeat\ndata: {}\n\n')
      return
    }
    res.writeHead(200)
    res.end(JSON.stringify({ ok: true, path: req.url }))
  })

  const client = new RemoteClient({ uuid: randomUUID, verify: async deviceId => ({ deviceId }), gateway: async () => url })
  const control = Object.create(Control.prototype)
  Object.assign(control, { ready: { promise: Promise.resolve(), reject() {} }, channels: new Map(), socket: { close() {} } })
  client.controls.set(url, control)
  client.attach(clientStream)
  client.channels.set('host-dual', Promise.resolve(clientStream))

  // 1. Establish an active SSE subscription across client and host.
  const sseChunks = []
  const sseAc = new AbortController()
  const ssePromise = client.request(
    'host-dual',
    { method: 'GET', path: '/api/companion/v1/session/follow' },
    sseAc.signal,
    chunk => sseChunks.push(chunk),
  )
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(activeHostRequests.size, 1)
  assert.equal(clientStream.pending.size, 1)
  assert.equal(sseChunks.length, 1)

  // 2. Block client transport and saturate BOTH 8 MiB data queue and 256 KiB control reserve.
  const unblock = blockClientSend()
  const big = envelope(randomUUID(), 'event', { pad: 'X'.repeat(4 * 1024 * 1024 - 1024) })
  clientStream.post(big)
  clientStream.post(big)
  const small = envelope(randomUUID(), 'event', { pad: 's'.repeat(128) })
  while (true) { try { clientStream.post(small) } catch { break } }
  const ctrl = envelope(randomUUID(), 'rpc.error', { pad: 'C'.repeat(4000) })
  while (true) { try { clientStream.post(ctrl, { control: true }) } catch { break } }
  const tiny = envelope(randomUUID(), 'rpc.error', { pad: 'c'.repeat(64) })
  while (true) { try { clientStream.post(tiny, { control: true }) } catch { break } }

  // 3. Client cancels SSE while queues are 100% full -> queued in pendingCancels, shared channel stays open.
  sseAc.abort()
  await assert.rejects(ssePromise, /取消或超时/)
  assert.equal(clientStream.closed, false)
  assert.equal(clientStream.pending.size, 0)
  assert.equal(clientStream.pendingCancels.size, 1)
  assert.equal(activeHostRequests.size, 1)

  // 4. Unblock transport -> queue drains -> ondrain replays tether.cancel -> host releases SSE subscription!
  unblock()
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(clientStream.pendingCancels.size, 0)
  assert.equal(activeHostRequests.size, 0)
  assert.equal(clientStream.closed, false)
  assert.equal(hostStream.closed, false)

  // 5. Subsequent normal request on the exact same shared channel succeeds end-to-end.
  const res = await client.request('host-dual', { method: 'GET', path: '/api/companion/v1/sessions' })
  assert.equal(res.status, 200)
  assert.equal(JSON.parse(res.body).ok, true)
})

test('dual-endpoint host SSE overflow notifies client immediately via control lane without closing channel', async () => {
  const { RemoteClient } = await import('../remote/client.js')
  const { Control } = await import('../remote/channel.js')
  const { serveChannel } = await import('../remote/host.js')
  const url = 'wss://example.org'

  let hostGate = null
  const blockHostSend = () => {
    let release
    hostGate = new Promise(resolve => { release = resolve })
    return () => { const r = release; hostGate = null; r() }
  }

  let clientStream, hostStream
  clientStream = streamChannel({ deviceId: 'host-sse-ovf' }, async packet => {
    hostStream.receive(packet)
  }, () => { hostStream?.close() })
  hostStream = streamChannel({ deviceId: 'client-sse-ovf' }, async packet => {
    if (hostGate) await hostGate
    clientStream.receive(packet)
  }, () => { clientStream?.close() })

  let sseRes = null
  serveChannel(hostStream, async (req, res) => {
    if (req.url === '/api/companion/v1/session/follow') {
      sseRes = res
      res.writeHead(200)
      res.write('event: session/heartbeat\ndata: {}\n\n')
      return
    }
    res.writeHead(200)
    res.end(JSON.stringify({ ok: true, data: 'hello' }))
  })

  const client = new RemoteClient({ uuid: randomUUID, verify: async deviceId => ({ deviceId }), gateway: async () => url })
  const control = Object.create(Control.prototype)
  Object.assign(control, { ready: { promise: Promise.resolve(), reject() {} }, channels: new Map(), socket: { close() {} } })
  client.controls.set(url, control)
  client.attach(clientStream)
  client.channels.set('host-sse-ovf', Promise.resolve(clientStream))

  // Establish SSE stream first.
  const sseChunks = []
  const ssePromise = client.request(
    'host-sse-ovf',
    { method: 'GET', path: '/api/companion/v1/session/follow' },
    undefined,
    chunk => sseChunks.push(chunk),
  )
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.ok(sseRes)
  assert.equal(sseChunks.length, 1)

  // Block host send and fill ONLY the 8 MiB data queue (control reserve still has space).
  const unblockHost = blockHostSend()
  const big = envelope(randomUUID(), 'event', { pad: 'H'.repeat(4 * 1024 * 1024 - 1024) })
  hostStream.post(big)
  hostStream.post(big)
  const small = envelope(randomUUID(), 'event', { pad: 'h'.repeat(128) })
  while (true) { try { hostStream.post(small) } catch { break } }

  // Trigger a normal GET AND an SSE chunk write while host data queue is 100% full.
  const getPromise = client.request('host-sse-ovf', { method: 'GET', path: '/api/companion/v1/sessions' })
  await new Promise(resolve => setTimeout(resolve, 15))
  const wrote = sseRes.write('event: assistant-stream\ndata: {"delta":"overflow"}\n\n')
  assert.equal(wrote, false)
  assert.equal(sseRes.destroyed, true)

  // Unblock host -> BOTH GET and terminated SSE immediately receive HTTP 503 via control lane!
  unblockHost()
  const [getRes, sseEndRes] = await Promise.all([getPromise, ssePromise])
  assert.equal(getRes.status, 503)
  assert.equal(sseEndRes.status, 503)
  assert.equal(clientStream.closed, false)
  assert.equal(hostStream.closed, false)

  // Shared channel remains healthy for new requests.
  const healthy = await client.request('host-sse-ovf', { method: 'GET', path: '/api/companion/v1/sessions' })
  assert.equal(healthy.status, 200)
})
