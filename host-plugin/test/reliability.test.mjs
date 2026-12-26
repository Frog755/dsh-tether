import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createInputQueue, readJsonBody, readJsonValue, writeSseEvent } from '../core.js'
import { parseBranches, parseGitStatusPorcelain } from '../services/git.js'
import { createRequestCache, mapLimit, saveSessionLimit } from '../services/operations.js'
import { createPhoneMcpGateway } from '../phone-mcp.js'
import { encodeQrMatrix } from '../qrcode-svg.js'

test('REST rejects arrays without preventing MCP batches', async () => {
  const stream = () => Readable.from(['[{"jsonrpc":"2.0","method":"ping","id":1}]'])
  await assert.rejects(readJsonBody(stream()), { statusCode: 400 })
  assert.equal((await readJsonValue(stream()))[0].method, 'ping')
})

test('porcelain v2 preserves literal paths, rename source and conflicts', () => {
  const output = [
    '# branch.head 开发', '# branch.upstream origin/开发', '# branch.ab +3 -2',
    '1 .M N... 100644 100644 100644 abc def 中文 -> 文件\n名',
    '2 R. N... 100644 100644 100644 abc def R100 新名字', '旧名字',
    'u UU N... 100644 100644 100644 100644 abc def 012 冲突',
    '? 未跟踪 "文件"', '',
  ].join('\0')
  const result = parseGitStatusPorcelain(output)
  assert.equal(result.branch, '开发')
  assert.equal(result.ahead, 3)
  assert.equal(result.behind, 2)
  assert.equal(result.unstaged[0].path, '中文 -> 文件\n名')
  assert.equal(result.staged[0].originalPath, '旧名字')
  assert.equal(result.conflicts[0].conflicted, true)
  assert.equal(result.untracked[0].path, '未跟踪 "文件"')
  assert.equal(parseGitStatusPorcelain('# branch.head (detached)\0').detached, true)
  assert.equal(parseGitStatusPorcelain('# branch.oid (initial)\0# branch.head main\0').branch, 'main')
})

test('ref-filter records support non-ASCII branches and absent upstream', () => {
  const result = parseBranches('*\x1f开发\x1forigin/开发\n \x1fmain\x1f\n')
  assert.equal(result.current, '开发')
  assert.equal(result.branches[1].upstream, undefined)
  assert.equal(parseBranches(' \x1fmain\x1f\n').current, '')
})

test('complete business operation is deduplicated and failed operations can retry', async () => {
  const run = createRequestCache()
  let calls = 0
  const operation = async () => {
    calls++
    await new Promise(resolve => setImmediate(resolve))
    return { status: 202, body: { ok: true, kind: 'prompt' } }
  }
  const [first, repeat] = await Promise.all([run('a', '/skill', operation), run('a', '/skill', operation)])
  assert.equal(calls, 1)
  assert.equal(first.status, 202)
  assert.equal(repeat.status, 202)
  assert.equal(repeat.body.kind, 'prompt')
  assert.equal(repeat.body.deduplicated, true)
  await assert.rejects(run('a', '/different', operation), { statusCode: 409 })
  await assert.rejects(run('b', 'x', async () => { throw new Error('failed') }))
  assert.equal((await run('b', 'x', operation)).status, 202)
})

test('context-limit writes serialize and publish only after rename', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tether-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'limits.json')
  const state = { limits: {}, sessionLimits: {} }
  await Promise.all([saveSessionLimit(file, state, 'a', 10), saveSessionLimit(file, state, 'b', 20)])
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).sessionLimits, { a: 10, b: 20 })
  await writeFile(join(dir, 'not-a-dir'), 'x')
  await assert.rejects(saveSessionLimit(join(dir, 'not-a-dir', 'file'), state, 'c', 30))
  assert.equal(Object.hasOwn(state.sessionLimits, 'c'), false)
})

test('SSE disconnect rejects a pending drain and removes listeners', async () => {
  const res = Object.assign(new EventEmitter(), { write: () => false, destroy() { this.destroyed = true } })
  const pending = writeSseEvent(res, { event: 'test', data: {}, drainTimeoutMs: 1000 })
  res.emit('close')
  await assert.rejects(pending)
  assert.equal(res.listenerCount('drain'), 0)
  assert.equal(res.listenerCount('error'), 0)
})

test('bounded mapping preserves result order', async () => {
  let active = 0, peak = 0
  const result = await mapLimit([1, 2, 3, 4, 5], 2, async value => {
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    return value * 2
  })
  assert.deepEqual(result, [2, 4, 6, 8, 10])
  assert.equal(peak, 2)
})

test('paired offline phone retains its name', () => {
  const registry = { publicInfo: () => ({ pairedDevices: [{ deviceId: 'a', name: '测试手机' }] }) }
  const gateway = createPhoneMcpGateway({ registry })
  const summary = gateway.listDevicesSummary()
  assert.equal(summary.devices[0].device_name, '测试手机')
  assert.equal(summary.devices[0].status, 'offline')
  gateway.close()
})

test('QR encoder is deterministic and rejects oversized payloads', () => {
  const text = 'dshnative://pair?v=1&url=https%3A%2F%2Fexample.test&code=12345678'
  assert.deepEqual(encodeQrMatrix(text), encodeQrMatrix(text))
  assert.throws(() => encodeQrMatrix('x'.repeat(1000)), RangeError)
})
