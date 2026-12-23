import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PairingAttemptLimiter,
  PairingRegistry,
  deriveLegacyDeviceToken,
  isPrivateRemoteAddress,
  isSlashCommand,
  newPairingCode,
  tokenHash,
  tokenMatches,
} from '../core.js'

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
