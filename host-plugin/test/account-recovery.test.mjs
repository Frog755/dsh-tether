import test from 'node:test'
import assert from 'node:assert/strict'
import { Account, SERVER } from '../remote/account.js'

const fresh = {
  accessToken: 'fresh'.repeat(5), refreshToken: 'next'.repeat(5),
  accessTokenExpiresAt: Date.now() + 3600000, refreshTokenExpiresAt: Date.now() + 7200000,
}
const device = { role: 'client', deviceId: '917e4e2c-bbb5-445e-a030-b01662a569ab', identityKey: 'unchanged' }
const session = { expiresAt: Date.now() + 60000, qrId: 'private-session' }
const complete = { status: 'complete', token: 'web-session'.repeat(3) }
const hosts = [{ role: 'host', deviceId: '85b11296-7eba-4a30-a552-12f9d95e6820', online: true }]
function fixture(t, handler) {
  const initial = { server: SERVER, enabled: true, device, pins: { host: 'pin' }, privateKey: 'original',
    tokens: { ...fresh, accessToken: 'old'.repeat(8) } }
  const calls = [], saved = []
  const account = new Account({ role: 'client', state: initial, save: async value => saved.push(value) })
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const path = url.split('/api/v1/')[1]
    calls.push(path)
    const [status, body] = await handler(path, opts, calls.length)
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  })
  return { account, saved, calls, initial }
}

test('concurrent directory 401s share one refresh and retry once each', async t => {
  const { account, calls, saved } = fixture(t, (path, opts) => path === 'auth/refresh' ? [200, fresh]
    : opts.headers.authorization.endsWith(fresh.accessToken) ? [200, { items: hosts }] : [401, {}])
  assert.deepEqual(await Promise.all([account.directory(), account.directory()]), [hosts, hosts])
  assert.equal(calls.filter(v => v === 'auth/refresh').length, 1)
  assert.equal(saved.length, 1)
})

test('second 401 asks for login and never loops', async t => {
  const { account, calls } = fixture(t, path => path === 'auth/refresh' ? [200, fresh] : [401, {}])
  await assert.rejects(account.directory(), { phase: 'directory', signIn: true })
  assert.deepEqual(calls, ['device-directory', 'auth/refresh', 'device-directory'])
})

test('401 → browser complete → missing device 404 → independent confirmed sign-in → online directory', async t => {
  const { account, calls, saved, initial } = fixture(t, (path, opts) => {
    if (path === 'auth/refresh') return [401, { error: { code: 'TOKEN_EXPIRED' } }]
    if (path.startsWith('auth/oauth/qr/')) return [200, complete]
    if (path === 'devices/reauthorize') return [404, { error: { code: 'DEVICE_NOT_FOUND' } }]
    if (path === 'devices/register') {
      assert.deepEqual(JSON.parse(opts.body).device, device)
      return [200, fresh]
    }
    return [200, { items: hosts }]
  })
  initial.tokens.accessTokenExpiresAt = 1
  await assert.rejects(account.directory(), { phase: 'refresh', status: 401, signIn: true })
  await assert.rejects(account.pollLogin(session, 'Android', () => true), { phase: 'renew', status: 404, reason: 'DEVICE_NOT_FOUND' })
  assert.equal(saved.length, 0)
  assert.equal(calls.includes('devices/register'), false)
  assert.equal(await account.pollLogin({ ...session, qrId: 'separate-login' }, 'Android', () => true, true), true)
  assert.deepEqual(saved, [{ ...initial, tokens: fresh }])
  assert.deepEqual(await account.directory(), hosts)
})

test('renewal fails closed on unsupported, revoked, conflict or unstructured errors', async t => {
  const failures = [[404, { error: { code: 'METHOD_NOT_FOUND' } }], [403, { error: { code: 'DEVICE_REVOKED' } }],
    [409, { error: { code: 'PEER_IDENTITY_MISMATCH' } }], [404, '<html>secret</html>']]
  const { account, calls, saved } = fixture(t, () => failures.shift())
  for (const status of [404, 403, 409, 404]) await assert.rejects(account.login({ accountToken: complete.token }), { phase: 'renew', status })
  assert.deepEqual(calls, Array(4).fill('devices/reauthorize'))
  assert.equal(saved.length, 0)
})

test('QR 404 is distinct and never includes session id or server content', async t => {
  const { account } = fixture(t, () => [404, { error: { code: 'private-value', message: 'secret' } }])
  await assert.rejects(account.pollLogin(session, 'Android', () => true), err => {
    assert.equal(err.phase, 'poll')
    assert.doesNotMatch(err.message + JSON.stringify(err), /private|secret/)
    return true
  })
})

test('refresh 404 cannot enable the directory or gateway compatibility fallback', async t => {
  const { account, calls, initial } = fixture(t, () => [404, {}])
  initial.tokens.accessTokenExpiresAt = 1
  await assert.rejects(account.gateway(hosts[0].deviceId), { phase: 'refresh' })
  await assert.rejects(account.directory(), { phase: 'refresh' })
  assert.deepEqual(calls, ['auth/refresh', 'auth/refresh'])
})

test('cancel before poll completes or failed enrollment keeps the original local credentials', async t => {
  const { account, calls, saved, initial } = fixture(t, path => path.startsWith('auth/') ? [200, complete] : [403, {}])
  assert.equal(await account.pollLogin(session, 'Android', () => false), false)
  assert.equal(calls.length, 1)
  await assert.rejects(account.login({ accountToken: complete.token }, { enroll: true }), { status: 403 })
  assert.equal(saved.length, 0)
  assert.equal(account.state, initial)
})
