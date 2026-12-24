#!/usr/bin/env node
/**
 * Zero-dependency Node.js 20+/24+ WSS binary-multiplexed reverse tunnel client.
 *
 * Connects outbound over port 443 (TLS 1.3 + TCP_NODELAY) to the GCE wss-relay-server,
 * and proxies every multiplexed HTTP/SSE request to the local dsh-native-bridge HTTPS
 * listener through a pre-warmed persistent keep-alive Agent (~0.5ms local hop).
 */

import crypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'

const F_REQ_START = 0x01
const F_REQ_BODY = 0x02
const F_REQ_END = 0x03
const F_REQ_ABORT = 0x04
const F_RES_HEAD = 0x11
const F_RES_BODY = 0x12
const F_RES_END = 0x13
const F_RES_ERR = 0x14
const F_PING = 0x20
const F_PONG = 0x21

const TUNNEL_URL = process.env.TUNNEL_URL || ''
const LOCAL_ORIGIN = process.env.LOCAL_ORIGIN || ''
const TUNNEL_SECRET = (process.env.TUNNEL_SECRET || '').trim()

if (!TUNNEL_URL || !LOCAL_ORIGIN || TUNNEL_SECRET.length < 16) {
  console.error('TUNNEL_URL, LOCAL_ORIGIN and TUNNEL_SECRET (>=16 chars) are required')
  process.exit(2)
}

const remoteUrl = new URL(TUNNEL_URL)
const localUrl = new URL(LOCAL_ORIGIN)
const isLocalHttps = localUrl.protocol === 'https:'
const localAgent = isLocalHttps
  ? new https.Agent({ keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 64, rejectUnauthorized: false })
  : new http.Agent({ keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 64 })

const PING_INTERVAL_MS = 10_000
const DEAD_TIMEOUT_MS = 28_000

function log(msg) {
  const ts = new Date().toISOString()
  console.log(`[${ts}] ${msg}`)
}

function encodeWsClientFrame(opcode, payload) {
  const n = payload.length
  let headerLen = 2 + 4
  if (n >= 126 && n < 65536) headerLen = 4 + 4
  else if (n >= 65536) headerLen = 10 + 4

  const frame = Buffer.allocUnsafe(headerLen + n)
  frame[0] = 0x80 | opcode
  let offset = 2
  if (n < 126) {
    frame[1] = 0x80 | n
  } else if (n < 65536) {
    frame[1] = 0x80 | 126
    frame.writeUInt16BE(n, 2)
    offset = 4
  } else {
    frame[1] = 0x80 | 127
    frame.writeBigUInt64BE(BigInt(n), 2)
    offset = 10
  }
  const mask = crypto.randomBytes(4)
  mask.copy(frame, offset)
  offset += 4
  for (let i = 0; i < n; i++) {
    frame[offset + i] = payload[i] ^ mask[i & 3]
  }
  return frame
}

function encodeMux(type, streamId, payload = Buffer.alloc(0)) {
  const buf = Buffer.allocUnsafe(5 + payload.length)
  buf[0] = type
  buf.writeUInt32BE(streamId, 1)
  if (payload.length > 0) payload.copy(buf, 5)
  return buf
}

function warmLocalPool() {
  const lib = isLocalHttps ? https : http
  const req = lib.request(
    {
      hostname: localUrl.hostname,
      port: Number(localUrl.port) || (isLocalHttps ? 443 : 80),
      path: '/api/companion/v1/instance',
      method: 'GET',
      agent: localAgent,
      timeout: 3000,
    },
    res => {
      res.resume()
    },
  )
  req.on('error', () => {})
  req.end()
}

function connectOnce() {
  return new Promise(resolve => {
    const port = Number(remoteUrl.port) || (remoteUrl.protocol === 'wss:' ? 443 : 80)
    const wsKey = crypto.randomBytes(16).toString('base64')
    const socket = remoteUrl.protocol === 'wss:'
      ? tls.connect({
          host: remoteUrl.hostname,
          port,
          servername: remoteUrl.hostname,
          minVersion: 'TLSv1.2',
          ALPNProtocols: ['http/1.1'],
        })
      : new http.Agent().createConnection({ host: remoteUrl.hostname, port })

    socket.setNoDelay?.(true)
    socket.setKeepAlive?.(true, 10_000)

    let settled = false
    let upgraded = false
    let rxBuf = Buffer.alloc(0)
    let fragOpcode = null
    let fragChunks = []
    let lastSeen = Date.now()
    let pingTimer = null
    const activeLocalReqs = new Map()

    const cleanup = reason => {
      if (settled) return
      settled = true
      if (pingTimer) clearInterval(pingTimer)
      for (const req of activeLocalReqs.values()) {
        try { req.destroy() } catch {}
      }
      activeLocalReqs.clear()
      try { socket.destroy() } catch {}
      log(`disconnected (${reason})`)
      resolve(upgraded)
    }

    const sendWs = (opcode, payload) => {
      if (settled || socket.destroyed) return
      socket.write(encodeWsClientFrame(opcode, payload))
    }

    const sendMux = (type, streamId, payload) => {
      sendWs(0x02, encodeMux(type, streamId, payload))
    }

    const handleReqStart = (streamId, payload) => {
      let info
      try {
        info = JSON.parse(payload.toString('utf8'))
      } catch {
        sendMux(F_RES_ERR, streamId, Buffer.from(JSON.stringify({ status: 400, message: 'bad req meta' })))
        return
      }
      const lib = isLocalHttps ? https : http
      const reqHeaders = { ...(info.headers || {}) }
      delete reqHeaders.host
      delete reqHeaders.connection
      delete reqHeaders['keep-alive']
      delete reqHeaders['transfer-encoding']

      const localReq = lib.request(
        {
          hostname: localUrl.hostname,
          port: Number(localUrl.port) || (isLocalHttps ? 443 : 80),
          path: info.path || '/',
          method: info.method || 'GET',
          headers: reqHeaders,
          agent: localAgent,
        },
        localRes => {
          const outHeaders = {}
          for (const [k, v] of Object.entries(localRes.headers)) {
            if (v === undefined) continue
            outHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v)
          }
          sendMux(
            F_RES_HEAD,
            streamId,
            Buffer.from(JSON.stringify({ status: localRes.statusCode || 200, headers: outHeaders })),
          )
          localRes.on('data', chunk => {
            if (chunk.length > 0) sendMux(F_RES_BODY, streamId, chunk)
          })
          localRes.on('end', () => {
            activeLocalReqs.delete(streamId)
            sendMux(F_RES_END, streamId)
          })
          localRes.on('error', err => {
            activeLocalReqs.delete(streamId)
            sendMux(
              F_RES_ERR,
              streamId,
              Buffer.from(JSON.stringify({ status: 502, message: err?.message || 'local res error' })),
            )
          })
        },
      )

      localReq.setNoDelay?.(true)
      localReq.on('error', err => {
        activeLocalReqs.delete(streamId)
        sendMux(
          F_RES_ERR,
          streamId,
          Buffer.from(JSON.stringify({ status: 502, message: err?.message || 'local connect error' })),
        )
      })
      activeLocalReqs.set(streamId, localReq)
    }

    const handleMuxMessage = data => {
      if (data.length < 5) return
      const type = data[0]
      const streamId = data.readUInt32BE(1)
      const payload = data.subarray(5)

      if (type === F_PING) {
        sendMux(F_PONG, 0, payload)
        return
      }
      if (type === F_PONG) return
      if (type === F_REQ_START) {
        handleReqStart(streamId, payload)
        return
      }
      const req = activeLocalReqs.get(streamId)
      if (!req) return
      if (type === F_REQ_BODY) {
        if (payload.length > 0) req.write(payload)
      } else if (type === F_REQ_END) {
        req.end()
      } else if (type === F_REQ_ABORT) {
        activeLocalReqs.delete(streamId)
        try { req.destroy() } catch {}
      }
    }

    const drainWsFrames = () => {
      while (rxBuf.length >= 2) {
        const b0 = rxBuf[0]
        const b1 = rxBuf[1]
        const fin = (b0 & 0x80) !== 0
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let len = b1 & 0x7f
        let off = 2
        if (len === 126) {
          if (rxBuf.length < 4) return
          len = rxBuf.readUInt16BE(2)
          off = 4
        } else if (len === 127) {
          if (rxBuf.length < 10) return
          len = Number(rxBuf.readBigUInt64BE(2))
          off = 10
        }
        const maskLen = masked ? 4 : 0
        if (rxBuf.length < off + maskLen + len) return
        let payload = rxBuf.subarray(off + maskLen, off + maskLen + len)
        if (masked) {
          const mask = rxBuf.subarray(off, off + 4)
          payload = Buffer.from(payload)
          for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]
        }
        rxBuf = rxBuf.subarray(off + maskLen + len)
        lastSeen = Date.now()

        if (opcode === 0x08) {
          cleanup('server close')
          return
        }
        if (opcode === 0x09) {
          sendWs(0x0a, payload)
          continue
        }
        if (opcode === 0x0a) continue

        if (fragOpcode === null) fragOpcode = opcode
        fragChunks.push(payload)
        if (fin) {
          const full = fragChunks.length === 1 ? fragChunks[0] : Buffer.concat(fragChunks)
          const op = fragOpcode
          fragOpcode = null
          fragChunks = []
          if (op === 0x02) handleMuxMessage(full)
        }
      }
    }

    const onHandshakeReady = () => {
      const path = remoteUrl.pathname + (remoteUrl.search || '')
      const req =
        `GET ${path} HTTP/1.1\r\n` +
        `Host: ${remoteUrl.host}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${wsKey}\r\n` +
        `Sec-WebSocket-Version: 13\r\n` +
        `Authorization: Bearer ${TUNNEL_SECRET}\r\n\r\n`
      socket.write(req)
    }

    const connectTimer = setTimeout(() => cleanup('handshake timeout'), 12_000)

    if (remoteUrl.protocol === 'wss:') {
      socket.once('secureConnect', onHandshakeReady)
    } else {
      socket.once('connect', onHandshakeReady)
    }

    socket.on('data', chunk => {
      rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk])
      if (!upgraded) {
        const idx = rxBuf.indexOf('\r\n\r\n')
        if (idx === -1) {
          if (rxBuf.length > 16384) cleanup('bad handshake')
          return
        }
        clearTimeout(connectTimer)
        const head = rxBuf.subarray(0, idx).toString('latin1')
        if (!/^HTTP\/1\.1 101\b/i.test(head)) {
          cleanup(`upgrade rejected: ${head.split('\r\n')[0]}`)
          return
        }
        upgraded = true
        lastSeen = Date.now()
        rxBuf = rxBuf.subarray(idx + 4)
        log(`connected -> ${remoteUrl.host}${remoteUrl.pathname} (local=${LOCAL_ORIGIN})`)
        warmLocalPool()
        pingTimer = setInterval(() => {
          if (Date.now() - lastSeen > DEAD_TIMEOUT_MS) {
            cleanup('ping timeout')
            return
          }
          const ts = Buffer.allocUnsafe(8)
          ts.writeBigUInt64BE(BigInt(Date.now()), 0)
          sendMux(F_PING, 0, ts)
        }, PING_INTERVAL_MS)
        if (rxBuf.length > 0) drainWsFrames()
        return
      }
      drainWsFrames()
    })

    socket.on('error', err => {
      clearTimeout(connectTimer)
      cleanup(`socket error: ${err?.message || err}`)
    })
    socket.on('close', () => {
      clearTimeout(connectTimer)
      cleanup('socket close')
    })
  })
}

async function main() {
  let backoffMs = 500
  while (true) {
    const wasUp = await connectOnce()
    backoffMs = wasUp ? 500 : Math.min(5000, backoffMs * 2)
    await new Promise(r => setTimeout(r, backoffMs))
  }
}

main()
