import { base64, x25519Keygen } from './vendor.js'
import { parseWireJson } from './codec.js'

export const SERVER = 'https://dsh.r2049.cn'
export const VERSION = '0.2.5'
export const deviceIdPattern = /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[0-9A-HJKMNP-TV-Z]{26})$/i
const origin = /^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?$/i

export function gatewayUrl(server, route) {
  const { lane, gatewayId, apiBaseUrl, deviceWsUrl } = route
  const direct = server.replace(/^http/, 'ws') + '/ws/v1/connect'
  if (lane === 'standard' && gatewayId === undefined && deviceWsUrl === undefined &&
      (apiBaseUrl === undefined || apiBaseUrl === server)) return direct
  if (['standard', 'pro'].includes(lane) &&
      (gatewayId === undefined || (lane === 'standard' && typeof gatewayId === 'string' && gatewayId.trim())) &&
      typeof apiBaseUrl === 'string' && (origin.test(apiBaseUrl) || apiBaseUrl === server) &&
      deviceWsUrl === apiBaseUrl.replace(/^http/, 'ws') + '/ws/v1/connect') return deviceWsUrl
  throw new Error('DSH Remote 网关地址无效')
}

function validateTokens(tokens) {
  for (const key of ['accessToken', 'refreshToken']) {
    if (typeof tokens?.[key] !== 'string' || tokens[key].length < 16 || tokens[key].length > 8192 ||
        !Number.isSafeInteger(tokens[key + 'ExpiresAt']) || tokens[key + 'ExpiresAt'] <= 0) {
      throw new Error('DSH Remote 返回了无效凭据')
    }
  }
  return tokens
}

// Keep diagnostics useful without attaching the URL, QR id, response or credentials.
function requestError(path, status, code) {
  const phase = path.startsWith('auth/oauth/qr/start?') ? 'start'
    : path.startsWith('auth/oauth/qr/') ? 'poll'
    : path.startsWith('routing/') ? 'routing'
    : ({
        'auth/login': 'email', 'auth/refresh': 'refresh', 'auth/oauth/providers': 'providers',
        'devices/register': 'register', 'devices/register-with-code': 'register',
        'devices/reauthorize': 'renew', 'device-directory': 'directory', devices: 'directory',
      })[path] ?? 'peer'
  const stage = {
    start: '发起授权', poll: '查询授权', email: '邮箱登录', refresh: '更新登录凭据',
    providers: '获取登录平台', register: '登记设备', renew: '恢复设备授权',
    directory: '获取电脑列表', peer: '验证设备', routing: '获取线路',
  }[phase]
  const reason = ['AUTH_INVALID', 'TOKEN_EXPIRED', 'DEVICE_NOT_FOUND', 'METHOD_NOT_FOUND',
    'ACCOUNT_AUTH_REQUIRED', 'DEVICE_REVOKED', 'PEER_IDENTITY_MISMATCH', 'DEVICE_SCOPE_REQUIRED'].includes(code)
    ? code : undefined
  const signIn = status === 401 && ['refresh', 'directory', 'peer', 'routing'].includes(phase)
  let hint = { 401: '请检查账号或重新登录', 403: '未获授权，请检查账号及设备权限',
    409: '设备冲突或名额不足', 429: '请求过多，请稍后重试' }[status] || '请求失败'
  if (status === 404) {
    if (phase === 'renew') hint = reason === 'DEVICE_NOT_FOUND' ? '当前账号下找不到原设备'
      : reason === 'METHOD_NOT_FOUND' ? '服务器不支持恢复授权' : '恢复接口或设备记录不可用'
    if (phase === 'poll') hint = '找不到本次授权，请重新选择登录平台'
    if (phase === 'start') hint = '平台入口不可用，请刷新登录平台或稍后再试'
    if (phase === 'refresh') hint = '无法更新本机授权，请重新登录'
  }
  return Object.assign(new Error('DSH Remote · ' + hint + ' · ' + stage + ' (' + status + ')'),
    { status, phase, reason, signIn: signIn || (phase === 'refresh' && status === 404) })
}

// One identity per installation and role. Only device credentials are persisted.
export class Account {
  constructor({ role, save, state, rng, uuid, server = SERVER }) {
    if (!origin.test(server) && !/^http:\/\/127\.0\.0\.1:\d+$/.test(server)) throw new Error('无效的服务地址')
    if (state && (state.server !== server || state.device.role !== role)) throw new Error('DSH Remote 身份与服务器不匹配')
    Object.assign(this, { role, save, state, rng, uuid, server })
    this.queue = Promise.resolve()
  }

  async api(path, body, token, headers = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10000)
    try {
      const response = await fetch(this.server + '/api/v1/' + path, {
        method: body ? 'POST' : 'GET', credentials: 'omit', redirect: 'error',
        headers: { ...headers, ...(token && { authorization: 'Bearer ' + token }), ...(body && { 'content-type': 'application/json' }) },
        body: body && JSON.stringify(body), signal: controller.signal,
      })
      if (!response.ok) {
        let code
        try { code = parseWireJson(await response.text())?.error?.code } catch { /* non-JSON response */ }
        throw requestError(path, response.status, code)
      }
      return parseWireJson(await response.text())
    } finally { clearTimeout(timer) }
  }

  update(change) {
    const task = this.queue.then(async () => {
      const next = await change(this.state)
      if (next !== this.state) {
        await this.save(next)
        this.state = next
      }
      return next
    })
    this.queue = task.catch(() => {})
    return task
  }

  async providers() {
    const { items } = await this.api('auth/oauth/providers')
    if (!Array.isArray(items)) throw new Error('DSH Remote 登录平台列表无效')
    const seen = new Set()
    return items.filter(({ id, displayName, qrStartUrl }) => {
      if (typeof id !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(id) || seen.has(id) ||
          typeof displayName !== 'string' || !displayName.trim() || displayName.length > 128 ||
          qrStartUrl !== '/api/v1/auth/oauth/qr/start?provider=' + id) return false
      seen.add(id)
      return true
    }).map(({ id, displayName }) => ({ id, displayName }))
  }

  async startLogin(id) {
    if (typeof id !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(id)) throw new Error('DSH Remote 登录平台无效')
    const { qrId, expiresIn, scanUrl, provider } = await this.api('auth/oauth/qr/start?provider=' + id, {})
    if (typeof qrId !== 'string' || !/^[a-z0-9_-]{20,256}$/i.test(qrId) ||
        typeof scanUrl !== 'string' || !scanUrl.startsWith(this.server + '/') || /[\s\\]/.test(scanUrl) ||
        !Number.isSafeInteger(expiresIn) || expiresIn <= 0 || (provider ?? id) !== id) {
      throw new Error('DSH Remote 授权链接无效')
    }
    return { qrId, scanUrl, expiresAt: Date.now() + expiresIn * 1000 }
  }

  async pollLogin(session, name, active, enroll = false) {
    const expired = new Error('DSH Remote 授权已过期，请重新选择平台')
    if (session.expiresAt <= Date.now()) throw expired
    const { status, token } = await this.api('auth/oauth/qr/' + encodeURIComponent(session.qrId))
    if (!active() || status === 'pending') return false
    if (status === 'expired') throw expired
    if (status !== 'complete' || typeof token !== 'string' || token.length < 16) {
      throw new Error('DSH Remote 授权未完成，请重试')
    }
    await this.login({ name, accountToken: token }, { enroll, active })
    return true
  }

  login({ email, password, code, name, accountToken }, { enroll = false, active = () => true } = {}) {
    return this.update(async previous => {
      const { role, server } = this
      if (!active()) throw new Error('授权已取消')
      if (enroll && role !== 'client') throw new Error('仅手机可发起登记')
      const keys = previous ? null : x25519Keygen(this.rng)
      const device = previous?.device ?? {
        deviceId: this.uuid(), name: name.slice(0, 64), role, platform: role === 'client' ? 'android' : 'desktop',
        identityKey: base64.encode(keys.publicKey), clientVersion: VERSION,
      }
      const body = { v: 1, device }
      let tokens
      if (code && !previous && role === 'host') {
        if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) throw new Error('主机匹配码格式应为 XXXX-XXXX')
        tokens = await this.api('devices/register-with-code', { ...body, code })
      } else {
        const token = accountToken ?? (await this.api('auth/login', { email, password })).token
        if (typeof token !== 'string' || !token) throw new Error('请使用支持邮箱密码登录的账号')
        if (!active()) throw new Error('授权已取消')
        // Enrollment is a separate, confirmed account login. Never fall back on renewal failure.
        // Keep the installation identity so the server can enforce revocation and ownership.
        tokens = await this.api(previous && !enroll ? 'devices/reauthorize' : 'devices/register', body, token)
      }
      return { server, device, privateKey: previous?.privateKey ?? base64.encode(keys.secretKey),
        pins: previous?.pins ?? {}, tokens: validateTokens(tokens), enabled: true }
    })
  }

  async token(rejected) {
    const state = await this.update(async current => {
      if (!current?.enabled) throw new Error('请先登录 DSH Remote')
      if (rejected !== undefined ? current.tokens.accessToken !== rejected
        : current.tokens.accessTokenExpiresAt > Date.now() + 60000) return current
      const tokens = await this.api('auth/refresh', { deviceId: current.device.deviceId, refreshToken: current.tokens.refreshToken })
      return { ...current, tokens: validateTokens(tokens) }
    })
    return state.tokens.accessToken
  }

  async read(path, headers) {
    const token = await this.token()
    try { return await this.api(path, null, token, headers) }
    catch (error) {
      if (error.status !== 401 || this.role !== 'client') throw error
      // Only retry a GET once. The serialized update reuses another reader's refresh.
      return this.api(path, null, await this.token(token), headers)
    }
  }

  async directory() {
    let list
    try { list = await this.read('device-directory') }
    catch (error) {
      if (error.status !== 404 || error.phase === 'refresh') throw error
      list = await this.read('devices')
    }
    return list.items.filter(d => d.role === 'host' && deviceIdPattern.test(d.deviceId))
  }

  async gateway(hostId) {
    const host = this.role === 'host'
    let route
    try {
      route = await this.read(host ? 'routing/host' : 'routing/hosts/' + encodeURIComponent(hostId),
        host ? { 'X-DSH-Shared-Gateway': '1' } : {})
    } catch (error) {
      if (error.status !== 404 || error.phase === 'refresh') throw error
      route = { lane: 'standard' }
    }
    return gatewayUrl(this.server, route)
  }

  async verify(id, expected) {
    if (!deviceIdPattern.test(id)) throw new Error('无效的设备 ID')
    const peer = await this.read('devices/' + id)
    if (peer.deviceId !== id || peer.role !== (this.role === 'host' ? 'client' : 'host') ||
        !peer.membershipId || base64.decode(peer.identityKey).length !== 32 ||
        (expected !== undefined && expected !== peer.identityKey)) throw new Error('DSH Remote 设备身份校验失败')
    await this.update(state => {
      const pin = state.pins[id]
      if (pin && pin !== peer.identityKey) throw new Error('设备公钥已更改，已拒绝连接')
      return pin ? state : { ...state, pins: { ...state.pins, [id]: peer.identityKey } }
    })
    return peer
  }
}
