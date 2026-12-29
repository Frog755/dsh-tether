import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  PairingAttemptLimiter,
  PairingRegistry,
  createInputQueue,
  deriveLegacyDeviceToken,
  isPrivateRemoteAddress,
  isSlashCommand,
  newPairingCode,
  safeTerminalId,
  tokenHash,
  tokenMatches,
  writeSseEvent,
} from '../core.js'
import { encodeQrMatrix, renderQrSvg } from '../qrcode-svg.js'
import { renderTetherWebUiHtml } from '../web-ui.js'

const PAIRING_PEPPER = Buffer.alloc(32, 0x5a)

test('private address policy accepts EasyTier and loopback, rejects public addresses', () => {
  assert.equal(isPrivateRemoteAddress('10.126.126.8'), true)
  assert.equal(isPrivateRemoteAddress('192.168.1.4'), true)
  assert.equal(isPrivateRemoteAddress('172.16.0.2'), true)
  assert.equal(isPrivateRemoteAddress('8.8.8.8'), false)
  assert.equal(isPrivateRemoteAddress('1.1.1.1'), false)
})

test('slash command detection keeps ordinary prompts on the prompt path', () => {
  assert.equal(isSlashCommand('/compact'), true)
  assert.equal(isSlashCommand('/my-command arg'), true)
  assert.equal(isSlashCommand('/UNKNOWN'), true)
  assert.equal(isSlashCommand('/ns:cmd'), true)
  assert.equal(isSlashCommand('/foo.bar'), true)
  assert.equal(isSlashCommand(' /compact'), false)
  assert.equal(isSlashCommand('/'), false)
  assert.equal(isSlashCommand('please /compact'), false)
})

test('pairing code is eight digits, one-use across persistence, and bearer token stays hashed', () => {
  const code = '00123456'
  assert.match(newPairingCode(), /^\d{8}$/)
  const registry = new PairingRegistry({ instanceId: 'rc4', pairingCode: code, pairingPepper: PAIRING_PEPPER })
  const pairingNonce = 'A'.repeat(43)
  const first = registry.pair(code, 'phone', pairingNonce)
  assert.ok(first)
  assert.equal(first.instanceId, 'rc4')
  assert.deepEqual(registry.pair(code, 'phone', pairingNonce), first)
  assert.equal(registry.pair(code, 'second', 'B'.repeat(43)), null)
  const restored = new PairingRegistry({ pairingPepper: PAIRING_PEPPER, record: registry.toRecord() })
  restored.setPairingCode(code)
  assert.deepEqual(restored.pair(code, 'phone', pairingNonce), first)
  assert.equal(restored.pair(code, 'third', 'C'.repeat(43)), null)
  const device = registry.authenticate(first.deviceToken)
  assert.equal(device.deviceId, first.deviceId)
  assert.equal(registry.authenticate('wrong-token'), null)
  assert.equal(tokenMatches(first.deviceToken, tokenHash(first.deviceToken)), true)
})

test('v1 records preserve consumed-code denial and deterministic retry recovery during HMAC migration', () => {
  const instanceId = 'legacy-host'
  const code = '00987654'
  const pairingNonce = 'Z'.repeat(43)
  const deviceToken = deriveLegacyDeviceToken(instanceId, code, pairingNonce)
  const legacy = new PairingRegistry({
    pairingPepper: PAIRING_PEPPER,
    pairingCode: code,
    record: {
      kind: 'grant',
      payload: {
        version: 1,
        instanceId,
        usedCodeHashes: [tokenHash(code)],
        devices: [{
          deviceId: 'device-legacy',
          name: 'legacy-phone',
          tokenHash: tokenHash(deviceToken),
          pairingCodeHash: tokenHash(code),
          pairingNonceHash: tokenHash(pairingNonce),
          createdAt: 1,
        }],
      },
    },
  })
  assert.equal(legacy.hasUsedPairingCode(code), true)
  assert.deepEqual(legacy.pair(code, 'legacy-phone', pairingNonce), {
    instanceId, deviceId: 'device-legacy', deviceToken,
  })
  assert.equal(legacy.pair(code, 'another-phone', 'X'.repeat(43)), null)
  const migrated = legacy.toRecord()
  assert.equal(migrated.payload.version, 2)
  assert.deepEqual(migrated.payload.legacyUsedCodeHashes, [tokenHash(code)])
})

test('pairing limiter enforces per-key and global fixed windows', () => {
  const limiter = new PairingAttemptLimiter({ limit: 2, windowMs: 100, maxKeys: 4 })
  assert.equal(limiter.take('10.0.0.1', 0).allowed, true)
  assert.equal(limiter.take('10.0.0.1', 1).allowed, true)
  assert.equal(limiter.take('10.0.0.1', 2).allowed, false)
  assert.equal(limiter.take('10.0.0.1', 101).allowed, true)
})

test('pairing record keeps instance identity and never stores raw token', () => {
  const registry = new PairingRegistry({ instanceId: 'main', pairingCode: '00654321', pairingPepper: PAIRING_PEPPER })
  const result = registry.pair('00654321', 'test', 'D'.repeat(43))
  const record = registry.toRecord()
  assert.equal(record.payload.instanceId, 'main')
  assert.equal(record.payload.devices[0].deviceId, result.deviceId)
  assert.equal(record.payload.devices[0].tokenHash.length, 64)
  assert.equal(JSON.stringify(record).includes(result.deviceToken), false)
})

test('v1 SHA-256 pairing records migrate without reopening consumed codes or breaking retry recovery', () => {
  const instanceId = 'legacy-host'
  const code = '00987654'
  const pairingNonce = 'Z'.repeat(43)
  const deviceToken = deriveLegacyDeviceToken(instanceId, code, pairingNonce)
  const registry = new PairingRegistry({
    pairingPepper: PAIRING_PEPPER,
    pairingCode: code,
    record: {
      kind: 'grant',
      payload: {
        version: 1,
        instanceId,
        usedCodeHashes: [tokenHash(code)],
        devices: [{
          deviceId: 'device-legacy',
          name: 'legacy-phone',
          tokenHash: tokenHash(deviceToken),
          pairingCodeHash: tokenHash(code),
          pairingNonceHash: tokenHash(pairingNonce),
          createdAt: 1,
        }],
      },
    },
  })
  assert.equal(registry.hasUsedPairingCode(code), true)
  assert.deepEqual(registry.pair(code, 'legacy-phone', pairingNonce), {
    instanceId, deviceId: 'device-legacy', deviceToken,
  })
  assert.equal(registry.pair(code, 'another-phone', 'X'.repeat(43)), null)
  const migrated = registry.toRecord()
  assert.equal(migrated.payload.version, 2)
  assert.deepEqual(migrated.payload.legacyUsedCodeHashes, [tokenHash(code)])
})

test('consumed pairing-code hashes remain one-use beyond 4096 entries', () => {
  const firstCode = '00000001'
  const usedCodeHashes = [tokenHash(firstCode), ...Array.from({ length: 4096 }, (_, index) => tokenHash(`code-${index}`))]
  const registry = new PairingRegistry({ pairingPepper: PAIRING_PEPPER, record: { kind: 'grant', payload: { version: 1, usedCodeHashes, devices: [] } } })
  assert.equal(registry.hasUsedPairingCode(firstCode), true)
  assert.equal(registry.toRecord().payload.legacyUsedCodeHashes.length, 4097)
})

test('safeTerminalId and createInputQueue enforce bounds and wake cleanly on close', async () => {
  assert.equal(safeTerminalId('term_1-abc'), 'term_1-abc')
  assert.equal(safeTerminalId('../bad'), '')
  assert.equal(safeTerminalId(''), '')

  const queue = createInputQueue({ maxItems: 2, maxBytes: 128 })
  const iterator = queue[Symbol.asyncIterator]()
  const pending = iterator.next()
  queue.push({ type: 'write', sequence: 1, data: 'hi' })
  assert.deepEqual(await pending, { value: { type: 'write', sequence: 1, data: 'hi' }, done: false })

  queue.push({ type: 'write', sequence: 2, data: 'a' })
  queue.push({ type: 'write', sequence: 3, data: 'b' })
  assert.throws(() => queue.push({ type: 'write', sequence: 4, data: 'c' }), { statusCode: 429, code: 'terminal-input-full' })
  assert.deepEqual(await iterator.next(), { value: { type: 'write', sequence: 2, data: 'a' }, done: false })
  const waitingClose = iterator.next()
  queue.close()
  assert.equal((await waitingClose).done, false)
  assert.equal((await iterator.next()).done, true)
  assert.throws(() => queue.push({ type: 'write', sequence: 5, data: 'x' }), { statusCode: 409, code: 'terminal-detached' })
})

test('writeSseEvent rejects oversized frames and times out on un-drained backpressure', async () => {
  let destroyed = 0
  const oversizedRes = {
    write() { throw new Error('must not write oversized frame') },
    destroy() { destroyed++ },
  }
  await assert.rejects(
    writeSseEvent(oversizedRes, { event: 'event', data: { text: 'x'.repeat(200) }, maxBytes: 64 }),
    { statusCode: 413 },
  )
  assert.equal(destroyed, 1)

  const stalledRes = Object.assign(new EventEmitter(), {
    write() { return false },
    destroy() { destroyed++ },
  })
  await assert.rejects(
    writeSseEvent(stalledRes, { event: 'output', data: { ok: true }, drainTimeoutMs: 40 }),
    error => error?.cause?.name === 'TimeoutError' || error?.name === 'TimeoutError',
  )
  assert.equal(destroyed, 2)
})

test('qrcode-svg encodes pairing URIs into valid square matrices and crisp SVG markup', () => {
  const shortUri = 'dshnative://pair?v=1&url=http%3A%2F%2F127.0.0.1%3A39841&code=12345678&id=dsh-local'
  const longUri = `dshnative://pair?v=1&url=https%3A%2F%2F192.168.110.75%3A39841&code=87654321&id=dsh-9292&pin=${'ab'.repeat(32)}&lan=https%3A%2F%2F192.168.110.75%3A39841&et=https%3A%2F%2F10.91.91.91%3A39841&relay=https%3A%2F%2Fbridge.example.com`
  const shortMatrix = encodeQrMatrix(shortUri)
  assert.equal(shortMatrix.length, shortMatrix[0].length)
  assert.ok(shortMatrix.length >= 21)

  const longMatrix = encodeQrMatrix(longUri)
  assert.equal(longMatrix.length, longMatrix[0].length)
  assert.ok(longMatrix.length >= 45)

  const svg = renderQrSvg(longUri)
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+"/)
  assert.match(svg, /<path d="M/)
  assert.match(svg, /<\/svg>$/)
})

test('web-ui renders self-contained HTML console with configured API prefix', () => {
  const html = renderTetherWebUiHtml({ apiPrefix: '/api/companion/v1' })
  assert.match(html, /DSH Tether 控制台/)
  assert.match(html, /"\/api\/companion\/v1"/)
  assert.match(html, /\/web\/status/)
  assert.match(html, /\/web\/remote/)
  assert.doesNotMatch(html, /未接入插件/)
  assert.equal((html.match(/id="remoteConnection"/g) || []).length, 1)
  assert.ok(html.indexOf('id="remoteConnection"') < html.indexOf('id="configForm"'))
  assert.match(html, /id="showProviders"/)
  assert.match(html, /\/web\/pairing-code\/rotate/)
  assert.match(html, /\/web\/config/)
  assert.match(html, /\/web\/devices\/revoke/)
})
