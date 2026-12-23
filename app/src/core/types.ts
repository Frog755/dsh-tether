export const DEFAULT_ROUTE_PREFIX = '/api/companion/v1';

export type ThemeMode = 'dark' | 'light';

export interface HostProfile {
  /** Stable per-profile identifier from DSH Host bridge. */
  instanceId: string;
  /** User-friendly label (e.g., "0.2.2 主实例" / "0.3.0 测试实例"). */
  label: string;
  /** Base origin including scheme and port, e.g. https://10.126.126.8:39841 */
  baseUrl: string;
  /** Route prefix, default /api/companion/v1. */
  routePrefix: string;
  /** Lowercase SHA-256 hex certificate fingerprint pinned during pairing. */
  certificatePin: string | null;
  /** Device ID returned by POST /pair. */
  deviceId: string;
  /** Human-readable paired device name. */
  deviceName: string;
  /** Creation timestamp (epoch ms). */
  pairedAt: number;
}

export interface PendingPairingAttempt {
  baseUrl: string;
  routePrefix: string;
  pairingCode: string;
  pairingNonce: string;
  deviceName: string;
  expectedPin?: string;
}

export interface ApiErrorBody {
  code: string;
  message: string;
}

export interface BridgeResult<T> {
  ok: true;
  data: T;
}

export interface SessionSummary {
  sessionId: string;
  title?: string;
  cwd?: string;
  agentPreset?: string;
  updatedAt?: number;
  running?: boolean;
  [key: string]: unknown;
}

export interface CommandEntry {
  definitionId?: string;
  name: string;
  description?: string;
  input?: Record<string, unknown>;
}

export interface SessionEventRecord {
  type: 'event' | string;
  event?: {
    type: string;
    seq: number;
    timestamp?: number;
    data?: Record<string, unknown>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface SessionFollowFrame {
  type: 'snapshot' | 'event' | 'assistant-stream' | string;
  cursor?: number;
  records?: SessionEventRecord[];
  hasMore?: boolean;
  event?: {
    type: string;
    seq: number;
    timestamp?: number;
    data?: Record<string, unknown>;
    [key: string]: unknown;
  };
  delta?: string;
  text?: string;
  [key: string]: unknown;
}

export interface MessagesPage {
  instanceId: string;
  records: SessionEventRecord[];
  hasMore: boolean;
  cursor?: number;
}

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface QuestionItem {
  id: string;
  question: string;
  detail?: string;
  header?: string;
  multiSelect?: boolean;
  options?: QuestionOption[];
}

export interface QuestionAnswerEntry {
  id: string;
  selected: string[];
  custom?: string;
}

export interface PendingInteraction {
  interactionId: string;
  kind: 'approval' | 'question';
  sessionId: string;
  createdAt: number;
  toolName?: string;
  callId?: string;
  reason?: string;
  questions?: QuestionItem[];
}

export interface TerminalInfo {
  id: string;
  title: string;
  shell: { path: string; args: string[]; name: string };
  cwd: string;
  cols: number;
  rows: number;
  state: 'running' | 'exited' | 'failed';
  exitCode: number | null;
  error?: string;
  origin: 'user' | 'agent';
  control: 'user' | 'agent';
}

export interface TerminalEnvironment {
  cwd: string;
  maxInputBytes: number;
  maxBufferedBytes: number;
  maxCols: number;
  maxRows: number;
  scrollback: number;
}

export interface TerminalShell {
  path: string;
  args: string[];
  name: string;
}

export type TerminalFrame =
  | { type: 'attached'; attachmentId: string; sessionId: string; terminalId: string }
  | { type: 'snapshot'; sequence: number; screen: string; info: TerminalInfo; writable: boolean }
  | { type: 'output'; sequence: number; data: string }
  | { type: 'state'; info: TerminalInfo; writable: boolean }
  | { type: 'ack'; sequence: number; refusal?: 'read-only' | 'not-running' };

export interface NotificationSettings {
  turnEnd: boolean;
  approval: boolean;
  question: boolean;
  backgroundMonitor: boolean;
}

export interface ChatDisplayMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  text: string;
  thinking?: string;
  toolName?: string;
  seq?: number;
  streaming?: boolean;
  timestamp?: number;
}

export interface SseMessage {
  id?: string;
  event: string;
  data: string;
}
