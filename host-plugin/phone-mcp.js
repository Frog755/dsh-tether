import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, stat, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { readJsonBody, readJsonValue, sendJson, startSseHeartbeat, writeSseEvent } from './core.js'

const MAX_RPC_RESULT_BYTES = 2 * 1024 * 1024 // 2 MiB
const MAX_TRANSFER_BYTES = 100 * 1024 * 1024 // 100 MiB
const DEFAULT_RPC_TIMEOUT_MS = 90_000
const TRANSFER_TTL_MS = 5 * 60_000
const MCP_PROTOCOL_VERSION = '2025-03-26'

export const TIER1_TOOLS = [
  {
    name: 'phone_list_devices',
    description: 'List paired phone nodes and their online status, model, Android version, and capabilities.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'phone_device_info',
    description: 'Get live phone environment info: battery, charging, network, storage, screen/lock state, Android version, All Files Access status, and MCP policy.',
    inputSchema: {
      type: 'object',
      properties: {
        device_id: { type: 'string', description: 'Optional target device ID (auto-selected when 1 phone is online).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_list_dir',
    description: 'List files and directories on the phone shared storage (/storage/emulated/0).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path on phone (relative to /storage/emulated/0 or absolute /sdcard/...). Defaults to root.' },
        max_entries: { type: 'integer', description: 'Max entries to return (default 200, max 1000).' },
        include_hidden: { type: 'boolean', description: 'Include dot-files/dirs (default false).' },
        device_id: { type: 'string', description: 'Optional target device ID.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'phone_read_file',
    description: 'Read a UTF-8 text file on the phone with line numbers and byte budget truncation.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path on phone.' },
        start_line: { type: 'integer', description: '1-based start line (default 1).' },
        end_line: { type: 'integer', description: '1-based inclusive end line.' },
        max_bytes: { type: 'integer', description: 'Max UTF-8 bytes to return (default 65536, max 262144).' },
        device_id: { type: 'string', description: 'Optional target device ID.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_write_file',
    description: 'Create, overwrite, or append a UTF-8 text file on the phone. Automatically saves a pre-write snapshot before overwriting.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path on phone.' },
        content: { type: 'string', description: 'UTF-8 content to write.' },
        append: { type: 'boolean', description: 'Append instead of overwriting (default false).' },
        device_id: { type: 'string', description: 'Optional target device ID.' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_edit_file',
    description: 'Replace exact target text in a phone file with automatic pre-write snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path on phone.' },
        target: { type: 'string', description: 'Exact text to find.' },
        replacement: { type: 'string', description: 'Replacement text.' },
        replace_all: { type: 'boolean', description: 'Replace all occurrences (default false; fails if target matches >1 time when false).' },
        device_id: { type: 'string', description: 'Optional target device ID.' },
      },
      required: ['path', 'target', 'replacement'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_search_files',
    description: 'Search phone shared storage by filename substring or regex. Skips .tether-trash and Android/data.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Filename substring or regex pattern.' },
        path: { type: 'string', description: 'Starting directory on phone (defaults to shared storage root).' },
        regex: { type: 'boolean', description: 'Treat query as regex (default false).' },
        max_results: { type: 'integer', description: 'Max results (default 100, max 500).' },
        device_id: { type: 'string', description: 'Optional target device ID.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_grep_files',
    description: 'Search UTF-8 text content across files on the phone. Skips binaries, .tether-trash, and files > 5 MiB.',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Text or regex pattern to match.' },
        path: { type: 'string', description: 'Starting file or directory on phone.' },
        regex: { type: 'boolean', description: 'Treat pattern as regex (default false).' },
        case_sensitive: { type: 'boolean', description: 'Case-sensitive match (default false).' },
        max_results: { type: 'integer', description: 'Max matched lines (default 100, max 300).' },
        device_id: { type: 'string', description: 'Optional target device ID.' },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_trash_delete',
    description: 'Soft-delete a file or directory on the phone into .tether-trash with .trashinfo metadata for rollback.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path on phone to move to trash.' },
        device_id: { type: 'string', description: 'Optional target device ID.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_rollback',
    description: 'List or restore entries from .tether-trash (soft-deleted files and pre-write snapshots).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'restore'], description: 'list recent entries or restore a specific entry by id.' },
        id: { type: 'string', description: 'Entry ID to restore (required when action=restore).' },
        device_id: { type: 'string', description: 'Optional target device ID.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_pull_file',
    description: 'Out-of-band Claim-Check binary transfer: stream a file directly from the phone to a local host path without putting file contents into LLM context.',
    inputSchema: {
      type: 'object',
      properties: {
        phone_path: { type: 'string', description: 'Source file path on phone.' },
        host_dest_path: { type: 'string', description: 'Absolute destination file path on the host computer.' },
        device_id: { type: 'string', description: 'Optional target device ID.' },
      },
      required: ['phone_path', 'host_dest_path'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_push_file',
    description: 'Out-of-band Claim-Check binary transfer: stream a file directly from the host computer to the phone without putting file contents into LLM context.',
    inputSchema: {
      type: 'object',
      properties: {
        host_src_path: { type: 'string', description: 'Absolute source file path on the host computer.' },
        phone_dest_path: { type: 'string', description: 'Destination file path on phone.' },
        device_id: { type: 'string', description: 'Optional target device ID.' },
      },
      required: ['host_src_path', 'phone_dest_path'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_notify',
    description: 'Post a local notification on the phone.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Notification title.' },
        body: { type: 'string', description: 'Notification body text.' },
        device_id: { type: 'string', description: 'Optional target device ID.' },
      },
      required: ['title', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'phone_open_url',
    description: 'Open an HTTP(S) URL or Android DeepLink intent on the phone.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL or DeepLink URI to open.' },
        device_id: { type: 'string', description: 'Optional target device ID.' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
]

const VALID_TOOL_NAMES = new Set(TIER1_TOOLS.map(t => t.name))

function isLoopbackHostHeader(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return false
  const raw = hostHeader.trim().toLowerCase()
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']')
    if (end === -1) return false
    const host = raw.slice(1, end)
    return host === '::1'
  }
  const host = raw.split(':')[0]
  return host === '127.0.0.1' || host === 'localhost'
}

function isAllowedOriginHeader(originHeader) {
  if (originHeader === undefined || originHeader === '') return true
  if (typeof originHeader !== 'string') return false
  try {
    const parsed = new URL(originHeader)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const h = parsed.hostname.toLowerCase()
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]'
  } catch {
    return false
  }
}

export function isAllowedLocalMcpRequest(req, isLoopbackRequestFn) {
  if (!isLoopbackRequestFn(req)) {
    return { ok: false, status: 403, message: 'MCP endpoint is loopback-only' }
  }
  if (!isLoopbackHostHeader(req.headers.host)) {
    return { ok: false, status: 403, message: 'Host header must be loopback (DNS rebinding guard)' }
  }
  if (!isAllowedOriginHeader(req.headers.origin)) {
    return { ok: false, status: 403, message: 'Cross-origin browser requests are forbidden on local MCP endpoint' }
  }
  return { ok: true }
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result }
}

function jsonRpcError(id, code, message, data) {
  const err = { code, message }
  if (data !== undefined) err.data = data
  return { jsonrpc: '2.0', id: id ?? null, error: err }
}

function mcpTextResult(payload, isError = false) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2)
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  }
}

function createTransferMeter(expectedBytes) {
  const hash = createHash('sha256')
  let bytes = 0
  const stream = new Transform({
    transform(chunk, encoding, done) {
      bytes += chunk.length
      if (bytes > MAX_TRANSFER_BYTES || (expectedBytes !== undefined && bytes > expectedBytes)) {
        return done(new Error('Transfer exceeds declared size or bridge limit'))
      }
      hash.update(chunk)
      done(null, chunk)
    },
    flush(done) {
      if (expectedBytes !== undefined && bytes !== expectedBytes) {
        return done(new Error('Transfer length mismatch'))
      }
      done()
    },
  })
  return { stream, result: () => ({ bytes, sha256: hash.digest('hex') }) }
}

export function createPhoneMcpGateway({ registry, isLoopbackRequest, logger } = {}) {
  const onlineNodes = new Map() // deviceId -> node record
  const pendingRpcs = new Map() // callId -> pending rpc state
  const pendingTransfers = new Map() // transferId -> transfer ticket
  const mcpSseClients = new Set() // res
  const mcpSessions = new Set() // sessionId
  let closed = false

  function sendNodeEvent(node, frame) {
    if (closed || onlineNodes.get(node.deviceId) !== node) {
      return Promise.reject(new Error('Phone connection is no longer active'))
    }
    return writeSseEvent(node.res, { ...frame, signal: node.signal }).then(() => {
      node.lastWriteAt = Date.now()
    })
  }

  function broadcastToolsListChanged() {
    const payload = {
      jsonrpc: '2.0',
      method: 'notifications/tools/list_changed',
      params: {},
    }
    for (const res of mcpSseClients) {
      void writeSseEvent(res, { event: 'message', data: payload })
        .catch(() => mcpSseClients.delete(res))
    }
  }

  function nodeStatus(node) {
    if (!node || node.res.destroyed || node.res.writableEnded) return 'offline'
    const age = Date.now() - node.lastSeenAt
    return age <= 60_000 ? 'online' : age <= 180_000 ? 'idle' : 'stale'
  }

  function listDevicesSummary() {
    const info = registry?.publicInfo?.()
    const paired = info?.pairedDevices ?? info?.devices ?? []
    const seen = new Set()
    const devices = paired.map(d => {
      seen.add(d.deviceId)
      const node = onlineNodes.get(d.deviceId)
      return {
        device_id: d.deviceId,
        device_name: d.name ?? d.deviceName,
        status: nodeStatus(node),
        online: nodeStatus(node) === 'online',
        connected: Boolean(node),
        ...(node ? {
          last_ack_at: node.lastAckAt,
          last_result_at: node.lastResultAt,
          last_write_at: node.lastWriteAt,
          model: node.model,
          android_version: node.androidVersion,
          capabilities: node.capabilities,
          connected_at: node.connectedAt,
          last_seen_at: node.lastSeenAt,
        } : {}),
      }
    })
    for (const [deviceId, node] of onlineNodes) {
      if (seen.has(deviceId)) continue
      devices.push({
        device_id: deviceId,
        device_name: node.deviceName,
        status: nodeStatus(node),
        online: nodeStatus(node) === 'online',
        connected: true,
        model: node.model,
        android_version: node.androidVersion,
        capabilities: node.capabilities,
        connected_at: node.connectedAt,
        last_seen_at: node.lastSeenAt,
      })
    }
    return {
      online_count: devices.filter(d => d.online).length,
      connected_count: onlineNodes.size,
      devices,
    }
  }

  function resolveTargetNode(deviceId) {
    if (deviceId) {
      const node = onlineNodes.get(deviceId)
      if (!node) {
        return { error: `Target phone device '${deviceId}' is offline or not connected.` }
      }
      return { node }
    }
    if (onlineNodes.size === 0) {
      return { error: 'No phone node is currently online. Open Tether on your phone and ensure remote MCP is enabled.' }
    }
    if (onlineNodes.size === 1) {
      return { node: onlineNodes.values().next().value }
    }
    const ids = [...onlineNodes.keys()].join(', ')
    return { error: `Multiple phone nodes are online (${ids}); please specify device_id.` }
  }

  function cancelPendingRpc(callId, reason = 'cancelled') {
    const entry = pendingRpcs.get(callId)
    if (!entry) return false
    pendingRpcs.delete(callId)
    clearTimeout(entry.timer)
    const node = entry.node
    if (onlineNodes.get(entry.deviceId) === node && !node.res.writableEnded && !node.res.destroyed) {
      void sendNodeEvent(node, { event: 'rpc_cancel', data: { callId, reason } }).catch(() => {})
    }
    entry.reject(new Error(reason))
    return true
  }

  function invokePhoneRpc(node, tool, args, { timeoutMs = DEFAULT_RPC_TIMEOUT_MS, mcpRequestId = null, ticket } = {}) {
    return new Promise((resolvePromise, rejectPromise) => {
      const callId = `rpc_${randomUUID().replace(/-/g, '').slice(0, 16)}`
      if (ticket) ticket.callId = callId
      const resetTimer = ms => {
        const current = pendingRpcs.get(callId)
        if (!current) return
        clearTimeout(current.timer)
        current.timer = setTimeout(() => {
          cancelPendingRpc(callId, `Phone tool '${tool}' timed out after ${ms}ms`)
        }, ms)
      }
      const timer = setTimeout(() => {
        cancelPendingRpc(callId, `Phone tool '${tool}' timed out after ${timeoutMs}ms`)
      }, timeoutMs)
      pendingRpcs.set(callId, {
        callId,
        node,
        deviceId: node.deviceId,
        tool,
        mcpRequestId,
        resolve: resolvePromise,
        reject: rejectPromise,
        timer,
        resetTimer,
        timeoutMs,
      })
      void sendNodeEvent(node, {
        event: 'rpc_call',
        data: { callId, tool, args, timeoutMs },
      }).catch(error => {
        const entry = pendingRpcs.get(callId)
        if (!entry) return
        pendingRpcs.delete(callId)
        clearTimeout(entry.timer)
        entry.reject(new Error('Phone RPC dispatch failed', { cause: error }))
      })
    })
  }

  function createTransferTicket(spec) {
    const transferId = `xf_${randomUUID().replace(/-/g, '')}`
    let complete, reject
    const completion = new Promise((resolve, fail) => { complete = resolve; reject = fail })
    const controller = new AbortController()
    const ticket = {
      ...spec, transferId, controller, completion, createdAt: Date.now(), state: 'created',
      complete(meta) {
        controller.signal.throwIfAborted()
        ticket.state = 'verified'
        complete(meta)
      },
      fail(error) {
        if (controller.signal.aborted || ticket.state === 'completed') return
        ticket.state = 'failed'
        controller.abort(error)
        reject(error)
        if (ticket.callId) cancelPendingRpc(ticket.callId, 'File transfer cancelled')
      },
    }
    ticket.timer = setTimeout(() => {
      ticket.fail(new Error('File transfer expired'))
    }, TRANSFER_TTL_MS)
    ticket.timer.unref?.()
    pendingTransfers.set(transferId, ticket)
    return ticket
  }

  function consumeTransferTicket(transferId, expectedDirection, deviceId) {
    const ticket = pendingTransfers.get(transferId)
    if (!ticket) return { error: 'Transfer ticket not found or expired' }
    if (ticket.state !== 'dispatched') return { error: 'Transfer ticket already used or cancelled' }
    if (ticket.direction !== expectedDirection) return { error: 'Transfer direction mismatch' }
    if (ticket.deviceId !== deviceId) return { error: 'Transfer device mismatch' }
    ticket.state = 'transferring'
    return { ticket }
  }

  async function runTransfer(node, ticket, tool, args, paths, mcpRequestId) {
    ticket.node = node
    ticket.mcpRequestId = mcpRequestId
    ticket.state = 'dispatched'
    try {
      const [rpc, meta] = await Promise.all([
        invokePhoneRpc(node, tool, { ...args, transfer_id: ticket.transferId }, {
          timeoutMs: 180_000, mcpRequestId, ticket,
        }),
        ticket.completion,
      ])
      ticket.controller.signal.throwIfAborted()
      if (rpc?.ok === false) throw new Error('Phone rejected the transfer')
      if (typeof rpc?.sha256 === 'string' && rpc.sha256.toLowerCase() !== meta.sha256) {
        throw new Error('Transfer checksum mismatch')
      }
      if (Number.isSafeInteger(rpc?.bytes) && rpc.bytes !== meta.bytes) throw new Error('Transfer length mismatch')
      if (ticket.direction === 'pull') await rename(ticket.stagedPath, ticket.hostPath)
      ticket.state = 'completed'
      return mcpTextResult({ ...(rpc && typeof rpc === 'object' ? rpc : {}), ...paths, ...meta, ok: true })
    } catch (error) {
      ticket.fail(error)
      return mcpTextResult({ ok: false, error: error?.message || 'File transfer failed' }, true)
    } finally {
      clearTimeout(ticket.timer)
      pendingTransfers.delete(ticket.transferId)
      if (ticket.stagedPath && ticket.state !== 'completed') {
        await unlink(ticket.stagedPath).catch(() => {})
      }
    }
  }

  async function executeToolCall(name, rawArgs, mcpRequestId) {
    if (!VALID_TOOL_NAMES.has(name)) {
      return mcpTextResult({ ok: false, error: `Unknown tool: ${name}` }, true)
    }
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {}

    if (name === 'phone_list_devices') {
      return mcpTextResult({ ok: true, ...listDevicesSummary() })
    }

    const deviceId = typeof args.device_id === 'string' && args.device_id.trim() ? args.device_id.trim() : undefined
    const resolved = resolveTargetNode(deviceId)
    if (resolved.error) {
      return mcpTextResult({ ok: false, error: resolved.error }, true)
    }
    const { node } = resolved

    // Claim-Check out-of-band transfers
    if (name === 'phone_pull_file') {
      const phonePath = typeof args.phone_path === 'string' ? args.phone_path.trim() : ''
      const hostDestRaw = typeof args.host_dest_path === 'string' ? args.host_dest_path.trim() : ''
      if (!phonePath || !hostDestRaw) {
        return mcpTextResult({ ok: false, error: 'phone_path and host_dest_path are required' }, true)
      }
      if (!isAbsolute(hostDestRaw)) {
        return mcpTextResult({ ok: false, error: 'host_dest_path must be an absolute path on the host computer' }, true)
      }
      const hostDestPath = resolve(hostDestRaw)
      const ticket = createTransferTicket({
        direction: 'pull',
        deviceId: node.deviceId,
        hostPath: hostDestPath,
      })
      return runTransfer(node, ticket, name, { phone_path: phonePath }, {
        phone_path: phonePath, host_dest_path: hostDestPath,
      }, mcpRequestId)
    }

    if (name === 'phone_push_file') {
      const hostSrcRaw = typeof args.host_src_path === 'string' ? args.host_src_path.trim() : ''
      const phoneDest = typeof args.phone_dest_path === 'string' ? args.phone_dest_path.trim() : ''
      if (!hostSrcRaw || !phoneDest) {
        return mcpTextResult({ ok: false, error: 'host_src_path and phone_dest_path are required' }, true)
      }
      if (!isAbsolute(hostSrcRaw)) {
        return mcpTextResult({ ok: false, error: 'host_src_path must be an absolute path on the host computer' }, true)
      }
      const hostSrcPath = resolve(hostSrcRaw)
      let st
      try {
        st = await stat(hostSrcPath)
      } catch {
        return mcpTextResult({ ok: false, error: `Host source file not found: ${hostSrcPath}` }, true)
      }
      if (!st.isFile()) {
        return mcpTextResult({ ok: false, error: `Host source path is not a regular file: ${hostSrcPath}` }, true)
      }
      if (st.size > MAX_TRANSFER_BYTES) {
        return mcpTextResult({ ok: false, error: `Host file exceeds max transfer size (${MAX_TRANSFER_BYTES} bytes)` }, true)
      }
      const ticket = createTransferTicket({
        direction: 'push',
        deviceId: node.deviceId,
        hostPath: hostSrcPath,
        size: st.size,
      })
      return runTransfer(node, ticket, name, { phone_dest_path: phoneDest, size: st.size }, {
        host_src_path: hostSrcPath, phone_dest_path: phoneDest,
      }, mcpRequestId)
    }

    // Standard Tier 1 RPC forwarding
    const forwardArgs = { ...args }
    delete forwardArgs.device_id
    try {
      const rpcRes = await invokePhoneRpc(node, name, forwardArgs, { mcpRequestId })
      return mcpTextResult(rpcRes)
    } catch (err) {
      return mcpTextResult({ ok: false, error: err?.message || String(err) }, true)
    }
  }

  async function handleJsonRpcMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return jsonRpcError(msg?.id ?? null, -32600, 'Invalid JSON-RPC 2.0 Request')
    }
    const { id, method, params } = msg
    const isNotification = id === undefined

    if (method === 'notifications/initialized') {
      return null
    }
    if (method === 'notifications/cancelled') {
      const targetReqId = params?.requestId
      if (targetReqId !== undefined) {
        for (const ticket of pendingTransfers.values()) {
          if (ticket.mcpRequestId === targetReqId) ticket.fail(new Error('Transfer cancelled by MCP client'))
        }
        for (const [callId, entry] of pendingRpcs) {
          if (entry.mcpRequestId === targetReqId) {
            cancelPendingRpc(callId, params?.reason || 'cancelled by MCP client')
          }
        }
      }
      return null
    }
    if (method === 'ping') {
      return isNotification ? null : jsonRpcResult(id, {})
    }
    if (method === 'initialize') {
      const result = {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: true },
        },
        serverInfo: {
          name: 'dsh-tether-phone-mcp',
          version: '0.1.1',
        },
      }
      return isNotification ? null : jsonRpcResult(id, result)
    }
    if (method === 'tools/list') {
      return isNotification ? null : jsonRpcResult(id, { tools: TIER1_TOOLS })
    }
    if (method === 'tools/call') {
      const toolName = params?.name
      if (typeof toolName !== 'string' || !toolName) {
        return isNotification ? null : jsonRpcError(id, -32602, 'tools/call requires params.name')
      }
      const toolResult = await executeToolCall(toolName, params?.arguments, id)
      return isNotification ? null : jsonRpcResult(id, toolResult)
    }
    return isNotification ? null : jsonRpcError(id, -32601, `Method not found: ${method}`)
  }

  // --- Route handlers ---

  async function handleNodeEvents(req, res, device, signal) {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      return sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'GET required' } })
    }
    let parsedUrl
    try {
      parsedUrl = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    } catch {
      return sendJson(res, 400, { ok: false, error: { code: 'bad-url', message: 'invalid URL' } })
    }
    const model = (parsedUrl.searchParams.get('model') || '').trim().slice(0, 80) || 'Android'
    const androidVersion = (parsedUrl.searchParams.get('androidVersion') || '').trim().slice(0, 32) || ''
    const capRaw = (parsedUrl.searchParams.get('capabilities') || 'tier1').trim()
    const capabilities = capRaw ? capRaw.split(',').map(s => s.trim()).filter(Boolean).slice(0, 32) : ['tier1']

    // Replace previous stale SSE connection for the same deviceId
    const existing = onlineNodes.get(device.deviceId)
    if (closed || signal?.aborted) return res.end()
    existing?.disconnect()

    req.socket?.setNoDelay?.(true)
    res.setTimeout?.(0)
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.flushHeaders?.()

    const node = {
      deviceId: device.deviceId,
      deviceName: device.name ?? device.deviceName,
      model,
      androidVersion,
      capabilities,
      connectedAt: Date.now(),
      lastSeenAt: Date.now(),
      lastWriteAt: null,
      lastAckAt: null,
      lastResultAt: null,
      signal,
      res,
      heartbeatTimer: null,
    }

    return new Promise(resolveDisconnect => {
      let settled = false
      const onDisconnect = () => {
        if (settled) return
        settled = true
        clearInterval(node.heartbeatTimer)
        signal?.removeEventListener('abort', onDisconnect)
        res.off('close', onDisconnect)
        res.off('error', onDisconnect)
        if (onlineNodes.get(device.deviceId) === node) {
          onlineNodes.delete(device.deviceId)
          for (const ticket of pendingTransfers.values()) {
            if (ticket.node === node) ticket.fail(new Error('Phone disconnected during transfer'))
          }
          for (const [callId, entry] of pendingRpcs) {
            if (entry.node === node) {
              pendingRpcs.delete(callId)
              clearTimeout(entry.timer)
              entry.reject(new Error('Phone node disconnected while executing tool'))
            }
          }
          logger?.info?.(`[dsh-native-bridge] phone MCP node offline: ${device.deviceId}`)
          broadcastToolsListChanged()
        }
        if (!res.writableEnded) {
          try { res.end() } catch { /* ignore */ }
        }
        resolveDisconnect()
      }

      node.disconnect = onDisconnect
      onlineNodes.set(device.deviceId, node)
      res.once('close', onDisconnect)
      res.once('error', onDisconnect)
      signal?.addEventListener('abort', onDisconnect, { once: true })
      if (signal?.aborted || res.destroyed) return onDisconnect()
      node.heartbeatTimer = startSseHeartbeat(res, () => ({ comment: 'keepalive', signal }))
      void sendNodeEvent(node, {
        event: 'ready',
        data: { ok: true, deviceId: device.deviceId, serverTime: Date.now() },
      }).then(() => {
        if (settled) return
        logger?.info?.(`[dsh-native-bridge] phone MCP node connected: ${device.deviceId}`)
        broadcastToolsListChanged()
      }).catch(onDisconnect)
    })
  }

  async function handleNodeRpcAck(req, res, device) {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      return sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'POST required' } })
    }
    const body = await readJsonBody(req, 16 * 1024)
    const callId = typeof body?.callId === 'string' ? body.callId : ''
    const entry = pendingRpcs.get(callId)
    if (!entry || entry.deviceId !== device.deviceId) {
      return sendJson(res, 404, { ok: false, error: { code: 'rpc-not-found', message: 'callId not found' } })
    }
    const node = onlineNodes.get(device.deviceId)
    if (node === entry.node) node.lastAckAt = node.lastSeenAt = Date.now()
    entry.resetTimer(entry.timeoutMs)
    return sendJson(res, 200, { ok: true })
  }

  async function handleNodeRpcResult(req, res, device) {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      return sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'POST required' } })
    }
    const body = await readJsonBody(req, MAX_RPC_RESULT_BYTES)
    const callId = typeof body?.callId === 'string' ? body.callId : ''
    const entry = pendingRpcs.get(callId)
    if (!entry || entry.deviceId !== device.deviceId) {
      return sendJson(res, 404, { ok: false, error: { code: 'rpc-not-found', message: 'callId not found or already settled' } })
    }
    pendingRpcs.delete(callId)
    clearTimeout(entry.timer)
    const node = onlineNodes.get(device.deviceId)
    if (node === entry.node) node.lastResultAt = node.lastSeenAt = Date.now()

    if (body.ok === true && body.result?.ok !== false) {
      entry.resolve(body.result ?? { ok: true })
    } else {
      const errMsg = body?.error?.message || body?.error || 'Phone tool execution failed'
      const errCode = body?.error?.code ? `[${body.error.code}] ` : ''
      entry.reject(new Error(`${errCode}${errMsg}`))
    }
    return sendJson(res, 200, { ok: true })
  }

  async function handleTransferUpload(req, res, device) {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      return sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'POST required' } })
    }
    let parsedUrl
    try {
      parsedUrl = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    } catch {
      return sendJson(res, 400, { ok: false, error: { code: 'bad-url', message: 'invalid URL' } })
    }
    const transferId = parsedUrl.searchParams.get('transferId') || ''
    const consumed = consumeTransferTicket(transferId, 'pull', device.deviceId)
    if (consumed.error) {
      return sendJson(res, 403, { ok: false, error: { code: 'transfer-invalid', message: consumed.error } })
    }
    const { ticket } = consumed
    const destPath = ticket.hostPath
    const tmpPath = `${destPath}.tether-tmp-${randomUUID()}`
    const { signal } = ticket.controller
    try {
      await mkdir(dirname(destPath), { recursive: true })
      signal.throwIfAborted()
      const length = req.headers['content-length']
      const expected = length === undefined ? undefined : Number(length)
      if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 0 || expected > MAX_TRANSFER_BYTES)) {
        throw new Error('Invalid transfer size')
      }
      const meter = createTransferMeter(expected)
      const out = createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 })
      await pipeline(req, meter.stream, out, { signal })
      signal.throwIfAborted()
      const meta = meter.result()
      ticket.stagedPath = tmpPath
      ticket.complete(meta)
      return sendJson(res, 200, { ok: true, ...meta })
    } catch (err) {
      ticket.fail(err)
      try { await unlink(tmpPath) } catch { /* ignore */ }
      if (!res.destroyed && !res.headersSent) return sendJson(res, 500, { ok: false, error: { code: 'transfer-failed', message: 'upload failed' } })
    }
  }

  async function handleTransferDownload(req, res, device) {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET')
      return sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'GET required' } })
    }
    let parsedUrl
    try {
      parsedUrl = new URL(req.url || '/', 'http://dsh-native-bridge.invalid')
    } catch {
      return sendJson(res, 400, { ok: false, error: { code: 'bad-url', message: 'invalid URL' } })
    }
    const transferId = parsedUrl.searchParams.get('transferId') || ''
    const consumed = consumeTransferTicket(transferId, 'push', device.deviceId)
    if (consumed.error) {
      return sendJson(res, 403, { ok: false, error: { code: 'transfer-invalid', message: consumed.error } })
    }
    const { ticket } = consumed
    try {
      const st = await stat(ticket.hostPath)
      const { signal } = ticket.controller
      signal.throwIfAborted()
      if (!st.isFile() || st.size !== ticket.size) throw new Error('Host source file changed')
      const meter = createTransferMeter(ticket.size)
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': String(st.size),
        'cache-control': 'no-store',
      })
      await pipeline(createReadStream(ticket.hostPath), meter.stream, res, { signal })
      ticket.complete(meter.result())
    } catch (err) {
      ticket.fail(err)
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: { code: 'transfer-failed', message: err?.message || 'download failed' } })
      } else {
        try { res.destroy() } catch { /* ignore */ }
      }
    }
  }

  async function handleMcpRequest(req, res) {
    if (closed) return sendJson(res, 503, jsonRpcError(null, -32603, 'Gateway closed'))
    const guard = isAllowedLocalMcpRequest(req, isLoopbackRequest)
    if (!guard.ok) {
      return sendJson(res, guard.status, { ok: false, error: { code: 'forbidden', message: guard.message } })
    }

    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id']
      if (typeof sid === 'string') mcpSessions.delete(sid)
      res.writeHead(204)
      res.end()
      return
    }

    if (req.method === 'GET') {
      req.socket?.setNoDelay?.(true)
      res.setTimeout?.(0)
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      res.flushHeaders?.()
      mcpSseClients.add(res)
      const hb = startSseHeartbeat(res, () => ({ comment: 'keepalive' }), 20_000)
      const cleanupSse = () => {
        clearInterval(hb)
        mcpSseClients.delete(res)
        res.off('close', cleanupSse)
        res.off('finish', cleanupSse)
        res.off('error', cleanupSse)
      }
      res.once('close', cleanupSse)
      res.once('finish', cleanupSse)
      res.once('error', cleanupSse)
      void writeSseEvent(res, { comment: 'mcp-sse-ready' }).catch(cleanupSse)
      return
    }

    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, POST, DELETE')
      return sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'GET, POST, or DELETE required' } })
    }

    let body
    try {
      body = await readJsonValue(req, MAX_RPC_RESULT_BYTES)
    } catch (err) {
      return sendJson(res, err?.statusCode === 413 ? 413 : 400, jsonRpcError(null, -32700, 'Invalid JSON request'))
    }

    let sessionId = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : ''
    if (!sessionId) {
      sessionId = `tether-mcp-${randomUUID().slice(0, 12)}`
      mcpSessions.add(sessionId)
    }
    res.setHeader('mcp-session-id', sessionId)

    if (Array.isArray(body)) {
      if (body.length > 64) return sendJson(res, 413, jsonRpcError(null, -32600, 'Batch limit is 64 requests'))
      if (body.length === 0) {
        return sendJson(res, 400, jsonRpcError(null, -32600, 'Empty JSON-RPC batch'))
      }
      const responses = []
      for (const item of body) {
        const reply = await handleJsonRpcMessage(item)
        if (reply !== null) responses.push(reply)
      }
      if (responses.length === 0) {
        res.writeHead(202)
        res.end()
        return
      }
      return sendJson(res, 200, responses)
    }

    const reply = await handleJsonRpcMessage(body)
    if (reply === null) {
      res.writeHead(202)
      res.end()
      return
    }
    return sendJson(res, 200, reply)
  }

  function close() {
    if (closed) return
    closed = true
    for (const [callId, entry] of pendingRpcs) {
      clearTimeout(entry.timer)
      entry.reject(new Error('Host MCP gateway shutting down'))
    }
    pendingRpcs.clear()
    for (const [, ticket] of pendingTransfers) {
      clearTimeout(ticket.timer)
      ticket.fail(new Error('Host MCP gateway shutting down'))
    }
    pendingTransfers.clear()
    for (const node of onlineNodes.values()) node.disconnect()
    onlineNodes.clear()
    for (const res of mcpSseClients) {
      try { res.end() } catch { /* ignore */ }
    }
    mcpSseClients.clear()
    mcpSessions.clear()
  }

  return {
    handleNodeEvents,
    handleNodeRpcAck,
    handleNodeRpcResult,
    handleTransferUpload,
    handleTransferDownload,
    handleMcpRequest,
    listDevicesSummary,
    close,
  }
}
