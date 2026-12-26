import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPhoneMcpGateway, isAllowedLocalMcpRequest, TIER1_TOOLS } from '../phone-mcp.js'

function startTestServer(t, gateway) {
  const device = { deviceId: 'dev-phone-1', deviceName: 'Redmi K70 Ultra' }
  const srv = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname
    if (pathname === '/tether/mcp') return gateway.handleMcpRequest(req, res)
    if (pathname === '/node/events') return gateway.handleNodeEvents(req, res, device)
    if (pathname === '/node/rpc/ack') return gateway.handleNodeRpcAck(req, res, device)
    if (pathname === '/node/rpc/result') return gateway.handleNodeRpcResult(req, res, device)
    if (pathname === '/node/transfer/upload') return gateway.handleTransferUpload(req, res, device)
    if (pathname === '/node/transfer/download') return gateway.handleTransferDownload(req, res, device)
    res.writeHead(404)
    res.end()
  })
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      t.after(() => {
        gateway.close()
        srv.close()
      })
      const { port } = srv.address()
      resolve(`http://127.0.0.1:${port}`)
    })
  })
}

test('DNS rebinding & Origin guard blocks non-loopback headers', () => {
  const alwaysLoopback = () => true
  assert.equal(isAllowedLocalMcpRequest({ headers: { host: '127.0.0.1:9292' } }, alwaysLoopback).ok, true)
  assert.equal(isAllowedLocalMcpRequest({ headers: { host: 'localhost:9292', origin: 'http://127.0.0.1:9292' } }, alwaysLoopback).ok, true)
  assert.equal(isAllowedLocalMcpRequest({ headers: { host: 'evil.example.com:9292' } }, alwaysLoopback).ok, false)
  assert.equal(isAllowedLocalMcpRequest({ headers: { host: '127.0.0.1:9292', origin: 'https://evil.example.com' } }, alwaysLoopback).ok, false)
  assert.equal(isAllowedLocalMcpRequest({ headers: { host: '127.0.0.1:9292' } }, () => false).ok, false)
})

test('MCP initialize, tools/list, and offline phone_list_devices work over Streamable HTTP', async t => {
  const gateway = createPhoneMcpGateway({
    registry: { publicInfo: () => ({ devices: [{ deviceId: 'dev-phone-1', deviceName: 'Redmi' }] }) },
    isLoopbackRequest: () => true,
  })
  const baseUrl = await startTestServer(t, gateway)

  const initRes = await fetch(`${baseUrl}/tether/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  })
  assert.equal(initRes.status, 200)
  assert.ok(initRes.headers.get('mcp-session-id'))
  const initBody = await initRes.json()
  assert.equal(initBody.result.protocolVersion, '2025-03-26')

  const listRes = await fetch(`${baseUrl}/tether/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  })
  const listBody = await listRes.json()
  assert.equal(listBody.result.tools.length, TIER1_TOOLS.length)

  const devRes = await fetch(`${baseUrl}/tether/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'phone_list_devices', arguments: {} } }),
  })
  const devBody = await devRes.json()
  const parsed = JSON.parse(devBody.result.content[0].text)
  assert.equal(parsed.online_count, 0)
  assert.equal(parsed.devices[0].online, false)
})

test('Reverse RPC dispatch + Claim-Check pull/push binary transfer roundtrip', async t => {
  const gateway = createPhoneMcpGateway({
    registry: { publicInfo: () => ({ devices: [{ deviceId: 'dev-phone-1', deviceName: 'Redmi' }] }) },
    isLoopbackRequest: () => true,
  })
  const baseUrl = await startTestServer(t, gateway)
  const workDir = await mkdtemp(join(tmpdir(), 'tether-mcp-test-'))
  t.after(() => rm(workDir, { recursive: true, force: true }))

  // Connect simulated phone Outbound Worker SSE stream
  const ac = new AbortController()
  t.after(() => ac.abort())
  const sseRes = await fetch(`${baseUrl}/node/events?model=2407FRK8EC&androidVersion=15`, { signal: ac.signal })
  assert.equal(sseRes.status, 200)

  const reader = sseRes.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  const nextEvent = async () => {
    while (true) {
      const idx = buf.indexOf('\n\n')
      if (idx !== -1) {
        const block = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        if (block.startsWith(':')) continue
        let event = 'message'
        let data = ''
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          if (line.startsWith('data:')) data += line.slice(5).trim()
        }
        return { event, data: JSON.parse(data) }
      }
      const { value, done } = await reader.read()
      if (done) throw new Error('SSE closed unexpectedly')
      buf += decoder.decode(value, { stream: true })
    }
  }

  const readyEv = await nextEvent()
  assert.equal(readyEv.event, 'ready')

  // 1) Standard RPC tool call: phone_device_info
  const infoPromise = fetch(`${baseUrl}/tether/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'phone_device_info', arguments: {} } }),
  }).then(r => r.json())

  const callEv = await nextEvent()
  assert.equal(callEv.event, 'rpc_call')
  assert.equal(callEv.data.tool, 'phone_device_info')

  await fetch(`${baseUrl}/node/rpc/result`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ callId: callEv.data.callId, ok: true, result: { battery: 88, model: '2407FRK8EC' } }),
  })
  const infoReply = await infoPromise
  assert.equal(JSON.parse(infoReply.result.content[0].text).battery, 88)

  // 2) Claim-Check pull file: phone uploads directly to host_dest_path
  const destFile = join(workDir, 'pulled.txt')
  const pullPromise = fetch(`${baseUrl}/tether/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'phone_pull_file', arguments: { phone_path: '/sdcard/hello.txt', host_dest_path: destFile } },
    }),
  }).then(r => r.json())

  const pullEv = await nextEvent()
  assert.equal(pullEv.event, 'rpc_call')
  assert.equal(pullEv.data.tool, 'phone_pull_file')
  const uploadRes = await fetch(`${baseUrl}/node/transfer/upload?transferId=${pullEv.data.args.transfer_id}`, {
    method: 'POST',
    body: 'hello-from-phone-tier1',
  })
  assert.equal(uploadRes.status, 200)
  await fetch(`${baseUrl}/node/rpc/result`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ callId: pullEv.data.callId, ok: true, result: { uploaded: true } }),
  })
  const pullReply = await pullPromise
  const pullParsed = JSON.parse(pullReply.result.content[0].text)
  assert.equal(pullParsed.ok, true)
  assert.equal(await readFile(destFile, 'utf8'), 'hello-from-phone-tier1')

  // 3) Claim-Check push file: phone downloads directly from host_src_path
  const srcFile = join(workDir, 'to-push.txt')
  await writeFile(srcFile, 'hello-from-host-dsh', 'utf8')
  const pushPromise = fetch(`${baseUrl}/tether/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'phone_push_file', arguments: { host_src_path: srcFile, phone_dest_path: '/sdcard/from-host.txt' } },
    }),
  }).then(r => r.json())

  const pushEv = await nextEvent()
  assert.equal(pushEv.event, 'rpc_call')
  const dlRes = await fetch(`${baseUrl}/node/transfer/download?transferId=${pushEv.data.args.transfer_id}`)
  assert.equal(dlRes.status, 200)
  assert.equal(await dlRes.text(), 'hello-from-host-dsh')
  await fetch(`${baseUrl}/node/rpc/result`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ callId: pushEv.data.callId, ok: true, result: { written: true } }),
  })
  const pushReply = await pushPromise
  assert.equal(JSON.parse(pushReply.result.content[0].text).ok, true)
})
