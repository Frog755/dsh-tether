import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { serveChannel, createRemoteHost } from '../remote/host.js'
import { negotiate } from '../remote/stream.js'
import { Account } from '../remote/account.js'

function channels() {
  const client = { peer: { deviceId: 'host' }, closed: false }
  const host = { peer: { deviceId: 'phone' }, closed: false }
  for (const [a, b] of [[client, host], [host, client]]) {
    a.post = message => queueMicrotask(() => b.onmessage(message))
    a.close = () => { if (!a.closed) { a.closed = true; a.onclose?.(); b.close() } }
  }
  return { client, host }
}

test('built-in transport negotiates and serves Tether without a Remote plugin', async () => {
  const { client, host } = channels()
  let calls = 0
  serveChannel(host, (_req, res) => { calls++; res.end('sessions') })
  assert.equal(await negotiate(client, randomUUID), client)
  assert.equal(calls, 0)
  const response = new Promise(resolve => { client.onmessage = resolve })
  client.post({ id: 'request', type: 'rpc.request', payload: {
    method: 'tether.request', params: { method: 'GET', path: '/api/companion/v1/sessions' },
  } })
  assert.deepEqual((await response).payload.result, { status: 200, body: 'sessions' })
  assert.equal(calls, 1)
  client.close()
})

test('0.2.2 clients retain the empty 400 discovery response on a new built-in host', async () => {
  const { client, host } = channels()
  serveChannel(host, () => assert.fail('discovery cannot enter HTTP dispatch'))
  const response = new Promise(resolve => { client.onmessage = resolve })
  client.post({ id: 'old-client', type: 'rpc.request', payload: {
    method: 'harness.transport.describe', params: {},
  } })
  assert.deepEqual((await response).payload.result, { status: 400, body: '' })
  client.close()
})

test('new clients still negotiate with 0.2.0–0.2.2 built-in hosts', async () => {
  const { client, host } = channels()
  host.onmessage = ({ id }) => host.post({ type: 'rpc.response', payload: {
    requestId: id, result: { status: 400, body: '' },
  } })
  assert.equal(await negotiate(client, randomUUID), client)
  client.close()
})

test('a cancelled built-in browser login cannot register a device', async t => {
  t.mock.method(Account.prototype, 'startLogin', async () => ({ scanUrl: 'https://example.org', expiresAt: Date.now() + 60000 }))
  t.mock.method(Account.prototype, 'pollLogin', async (_session, _name, active) => {
    assert.equal(active(), true)
    return false
  })
  const credentials = { readRecord: async () => null, modifyRecord: async () => assert.fail('no device registration') }
  const host = await createRemoteHost(credentials, 'Lab', () => {})
  t.after(() => host.stop())
  assert.equal(host.info().registered, false)
  const login = await host.configure({ action: 'start', provider: 'example' })
  await host.configure({ action: 'cancel', attempt: 'unrelated' })
  assert.deepEqual(await host.configure({ action: 'poll', attempt: login.attempt }), { pending: true })
  await host.configure({ action: 'cancel', attempt: login.attempt })
  await assert.rejects(host.configure({ action: 'poll', attempt: login.attempt }), /重新选择/)
  assert.equal(host.info().registered, false)
})
