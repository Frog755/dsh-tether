import { consumeSseStream } from './sse.ts';
import { DEFAULT_ROUTE_PREFIX } from './types.ts';
import type {
  CommandEntry,
  HostProfile,
  MessagesPage,
  PendingInteraction,
  QuestionAnswerEntry,
  SessionFollowFrame,
  SessionSummary,
  TerminalEnvironment,
  TerminalFrame,
  TerminalInfo,
  TerminalShell,
} from './types.ts';

export class BridgeApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'BridgeApiError';
    this.status = status;
    this.code = code;
  }
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+$/i.test(trimmed)) {
    throw new Error('请输入有效的 Host 地址，例如 https://10.126.126.8:39841');
  }
  return trimmed;
}

export function buildEndpoint(baseUrl: string, routePrefix: string, suffix: string): string {
  const prefix = (routePrefix || DEFAULT_ROUTE_PREFIX).replace(/\/+$/, '');
  const tail = suffix.replace(/^\/+/, '');
  return `${normalizeBaseUrl(baseUrl)}${prefix}/${tail}`;
}

export class DshBridgeClient {
  private readonly baseUrl: string;
  private readonly routePrefix: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    baseUrl: string;
    routePrefix?: string;
    deviceToken?: string;
    fetchImpl?: typeof fetch;
  }) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.routePrefix = options.routePrefix || DEFAULT_ROUTE_PREFIX;
    this.token = options.deviceToken || '';
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  static fromProfile(profile: HostProfile, deviceToken: string, fetchImpl?: typeof fetch): DshBridgeClient {
    return new DshBridgeClient({
      baseUrl: profile.baseUrl,
      routePrefix: profile.routePrefix,
      deviceToken,
      fetchImpl,
    });
  }

  private async request<T>(
    suffix: string,
    {
      method = 'GET',
      query,
      body,
      authenticated = true,
      signal,
    }: {
      method?: 'GET' | 'POST';
      query?: Record<string, string | number | undefined>;
      body?: Record<string, unknown>;
      authenticated?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const params = new URLSearchParams();
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) params.set(key, String(value));
      }
    }
    const qs = params.toString();
    const url = `${buildEndpoint(this.baseUrl, this.routePrefix, suffix)}${qs ? `?${qs}` : ''}`;
    const headers: Record<string, string> = {};
    if (authenticated && this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';

    const response = await this.fetchImpl(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
    const text = await response.text();
    let json: Record<string, unknown> = {};
    if (text) {
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new BridgeApiError(response.status, 'invalid-response', `服务器返回非 JSON 响应 (${response.status})`);
      }
    }
    if (!response.ok || json.ok === false) {
      const error = (json.error ?? {}) as { code?: string; message?: string };
      throw new BridgeApiError(
        response.status,
        error.code || `http-${response.status}`,
        error.message || `请求失败 (${response.status})`,
      );
    }
    return json as T;
  }

  pair(params: { pairingCode: string; pairingNonce: string; deviceName: string; signal?: AbortSignal }) {
    return this.request<{
      ok: true;
      instanceId: string;
      deviceId: string;
      deviceToken: string;
      certificatePin: string | null;
    }>('pair', {
      method: 'POST',
      authenticated: false,
      body: {
        pairingCode: params.pairingCode.trim(),
        pairingNonce: params.pairingNonce,
        deviceName: params.deviceName.trim() || 'android-client',
      },
      signal: params.signal,
    });
  }

  instance(signal?: AbortSignal) {
    return this.request<{
      ok: true;
      instanceId: string;
      protocolVersion: string;
      pairedDevices: Array<{ deviceId: string; name: string; createdAt: number }>;
    }>('instance', { signal });
  }

  rotatePairingCode(signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; pairingCode: string; expiresAt: number }>(
      'pairing-code/rotate',
      { method: 'POST', body: {}, signal },
    );
  }

  revokeDevice(deviceId: string, signal?: AbortSignal) {
    return this.request<{ ok: true }>('devices/revoke', { method: 'POST', body: { deviceId }, signal });
  }

  sessions(signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; items: SessionSummary[] }>('sessions', { signal });
  }

  createSession(params: { sessionId?: string; cwd?: string; agentPreset?: string } = {}, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; sessionId: string; cwd?: string; agentPreset?: string }>(
      'session/new',
      {
        method: 'POST',
        body: {
          ...(params.sessionId ? { sessionId: params.sessionId } : {}),
          ...(params.cwd ? { cwd: params.cwd } : {}),
          ...(params.agentPreset ? { agentPreset: params.agentPreset } : {}),
        },
        signal,
      },
    );
  }

  commands(sessionId: string, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; sessionId: string; items: CommandEntry[] }>('commands', {
      query: { sessionId },
      signal,
    });
  }

  sendMessage(params: {
    sessionId: string;
    text: string;
    mode?: 'queue' | 'steer';
    requestId?: string;
    clientTimeZone?: string;
    signal?: AbortSignal;
  }) {
    return this.request<{
      ok: true;
      instanceId: string;
      kind: 'command' | 'prompt';
      commandId?: string;
      requestId?: string;
      result?: unknown;
    }>('session/send', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        content: [{ type: 'text', text: params.text }],
        ...(params.mode ? { mode: params.mode } : {}),
        ...(params.requestId ? { requestId: params.requestId } : {}),
        ...(params.clientTimeZone ? { clientTimeZone: params.clientTimeZone } : {}),
      },
      signal: params.signal,
    });
  }

  messages(
    params: { sessionId: string; throughSeq?: number; beforeSeq?: number; maxMessages?: number },
    signal?: AbortSignal,
  ): Promise<MessagesPage> {
    return this.request<MessagesPage>('session/messages', {
      query: {
        sessionId: params.sessionId,
        throughSeq: params.throughSeq,
        beforeSeq: params.beforeSeq,
        maxMessages: params.maxMessages ?? 50,
      },
      signal,
    });
  }

  stopSession(sessionId: string, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; accepted?: boolean }>('session/stop', {
      method: 'POST',
      body: { sessionId },
      signal,
    });
  }

  interactions(sessionId: string, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; sessionId: string; items: PendingInteraction[] }>(
      'interactions',
      { query: { sessionId }, signal },
    );
  }

  respondApproval(params: {
    sessionId: string;
    interactionId: string;
    outcome: 'allowed-once' | 'rejected' | 'cancelled';
    signal?: AbortSignal;
  }) {
    return this.request<{ ok: true; outcome: string }>('interactions/respond', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        interactionId: params.interactionId,
        outcome: params.outcome,
      },
      signal: params.signal,
    });
  }

  respondQuestion(params: {
    sessionId: string;
    interactionId: string;
    answers: QuestionAnswerEntry[];
    signal?: AbortSignal;
  }) {
    return this.request<{ ok: true; accepted: true }>('interactions/respond', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        interactionId: params.interactionId,
        answer: { answers: params.answers },
      },
      signal: params.signal,
    });
  }

  answerContinuedQuestion(params: {
    sessionId: string;
    callId: string;
    answers: QuestionAnswerEntry[];
    signal?: AbortSignal;
  }) {
    return this.request<{ ok: true; sessionId: string; callId: string }>('question/answer', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        callId: params.callId,
        answer: { answers: params.answers },
      },
      signal: params.signal,
    });
  }

  async followSession(
    params: { sessionId: string; maxMessages?: number; signal: AbortSignal },
    onFrame: (frame: SessionFollowFrame) => void,
  ): Promise<void> {
    const qs = new URLSearchParams({
      sessionId: params.sessionId,
      maxMessages: String(params.maxMessages ?? 50),
    });
    const url = `${buildEndpoint(this.baseUrl, this.routePrefix, 'session/follow')}?${qs}`;
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: 'text/event-stream',
      },
      signal: params.signal,
    });
    if (!response.ok) {
      throw new BridgeApiError(response.status, 'follow-failed', `实时流连接失败 (${response.status})`);
    }
    await consumeSseStream(
      response.body,
      msg => {
        try {
          const parsed = JSON.parse(msg.data) as SessionFollowFrame;
          onFrame({ ...parsed, type: parsed.type || msg.event });
        } catch {
          // Ignore malformed frame lines to keep the stream alive.
        }
      },
      params.signal,
    );
  }

  terminals(sessionId: string, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; sessionId: string; items: TerminalInfo[] }>('terminals', {
      query: { sessionId },
      signal,
    });
  }

  terminalEnv(sessionId: string, signal?: AbortSignal) {
    return this.request<{
      ok: true;
      instanceId: string;
      sessionId: string;
      environment: TerminalEnvironment;
      shells: TerminalShell[];
    }>('terminal/env', { query: { sessionId }, signal });
  }

  createTerminal(
    params: { sessionId: string; terminalId?: string; cols?: number; rows?: number; shellPath?: string },
    signal?: AbortSignal,
  ) {
    return this.request<{ ok: true; instanceId: string; sessionId: string; terminal: TerminalInfo }>('terminal/new', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        ...(params.terminalId ? { terminalId: params.terminalId } : {}),
        ...(params.cols ? { cols: params.cols } : {}),
        ...(params.rows ? { rows: params.rows } : {}),
        ...(params.shellPath ? { shellPath: params.shellPath } : {}),
      },
      signal,
    });
  }

  renameTerminal(params: { sessionId: string; terminalId: string; title: string }, signal?: AbortSignal) {
    return this.request<{ ok: true; title: string }>('terminal/rename', {
      method: 'POST',
      body: params,
      signal,
    });
  }

  closeTerminal(params: { sessionId: string; terminalId: string }, signal?: AbortSignal) {
    return this.request<{ ok: true }>('terminal/close', {
      method: 'POST',
      body: params,
      signal,
    });
  }

  terminalWrite(
    params: { sessionId: string; terminalId: string; attachmentId: string; data: string; typed?: boolean },
    signal?: AbortSignal,
  ) {
    return this.request<{ ok: true; attachmentId: string; sequence: number }>('terminal/input', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        terminalId: params.terminalId,
        attachmentId: params.attachmentId,
        type: 'write',
        data: params.data,
        ...(params.typed === undefined ? {} : { typed: params.typed }),
      },
      signal,
    });
  }

  terminalResize(
    params: { sessionId: string; terminalId: string; attachmentId: string; cols: number; rows: number },
    signal?: AbortSignal,
  ) {
    return this.request<{ ok: true; attachmentId: string; sequence: number }>('terminal/input', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        terminalId: params.terminalId,
        attachmentId: params.attachmentId,
        type: 'resize',
        cols: params.cols,
        rows: params.rows,
      },
      signal,
    });
  }

  async followTerminal(
    params: { sessionId: string; terminalId: string; signal: AbortSignal },
    onFrame: (frame: TerminalFrame) => void,
  ): Promise<void> {
    const qs = new URLSearchParams({ sessionId: params.sessionId, terminalId: params.terminalId });
    const url = `${buildEndpoint(this.baseUrl, this.routePrefix, 'terminal/follow')}?${qs}`;
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: 'text/event-stream',
      },
      signal: params.signal,
    });
    if (!response.ok) {
      throw new BridgeApiError(response.status, 'terminal-follow-failed', `终端流连接失败 (${response.status})`);
    }
    await consumeSseStream(
      response.body,
      msg => {
        try {
          const parsed = JSON.parse(msg.data) as Record<string, unknown>;
          onFrame({ ...parsed, type: msg.event } as TerminalFrame);
        } catch {
          // Ignore malformed frame.
        }
      },
      params.signal,
    );
  }
}
