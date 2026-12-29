export const DEFAULT_ROUTE_PREFIX = '/api/companion/v1';

export type ThemeMode = 'dark' | 'light';

/** Legacy route hint keys kept only for backward-compatible invite parsing & profile migration. */
export type RouteKind = 'lan' | 'easytier' | 'relay' | 'tunnel';
export type RouteMode = 'auto' | 'latency' | 'manual';

export interface HostRoutes {
  lan?: string;
  easytier?: string;
  relay?: string;
  tunnel?: string;
}

/** A user-configurable, custom-named connection endpoint/channel for a Host server. */
export interface HostEndpoint {
  /** Stable identifier within a HostProfile. */
  id: string;
  /** Custom user-editable label (e.g. "办公室 Wi-Fi", "EasyTier", "GCE 新加坡", "公司 FRP"). */
  label: string;
  /** Full origin URL, e.g. https://192.168.110.75:39841 or https://bridge-9292.frog755.cc.cd */
  url: string;
  /** Whether this channel participates in auto-racing or manual failover. */
  enabled: boolean;
  /** Origin hint: 'auto' means discovered from host pairing/instance; 'manual' means user-created or edited. */
  source?: 'auto' | 'latency' | 'manual';
}

export interface EndpointProbeResult {
  endpointId: string;
  url: string;
  ok: boolean;
  latencyMs: number;
  skipped?: boolean;
  error?: string;
}

export interface RouteProbeResult {
  kind: RouteKind;
  url: string;
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export interface HostProfile {
  /** Stable per-profile identifier from DSH Host bridge. */
  instanceId: string;
  /** User-friendly label (e.g., "0.2.2 主实例" / "0.3.0 测试实例"). */
  label: string;
  /** Currently active base origin including scheme and port, e.g. https://192.168.110.75:39841 */
  baseUrl: string;
  /** Dynamic, ordered list of connection channels (index 0 = highest priority in manual mode). */
  endpoints?: HostEndpoint[];
  /** Currently active endpoint ID within `endpoints`. */
  activeEndpointId?: string;
  /** Auto prefers an enabled Remote. Latency compares all routes, manual follows list order. */
  routeMode?: RouteMode;
  lastRouteReason?: string;
  /** Legacy multi-route candidates kept for migration compatibility. */
  routes?: HostRoutes;
  /** Legacy active route key kept for migration compatibility. */
  activeRoute?: RouteKind;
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

export interface ParsedPairingInvite {
  baseUrl?: string;
  routes?: HostRoutes;
  pairingCode?: string;
  instanceId?: string;
  certificatePin?: string;
  label?: string;
}

export interface ApiErrorBody {
  code: string;
  message: string;
}

export interface BridgeResult<T> {
  ok: true;
  data: T;
}

export interface SessionProjectionHints {
  kind?: 'cached' | 'sequenced';
  asOfSeq?: number;
  values?: {
    title?: string;
    agentPreset?: string;
    model?: { provider?: string; model?: string; reasoningEffort?: string };
    [key: string]: unknown;
  };
}

export interface SessionSummary {
  sessionId: string;
  title?: string;
  cwd?: string;
  workspaceId?: string;
  isDraft?: boolean;
  agentPreset?: string;
  updatedAt?: number;
  running?: boolean;
  hasPendingInput?: boolean;
  blank?: boolean;
  agentAvailable?: boolean;
  formatStatus?: 'current' | 'migration-required';
  projections?: SessionProjectionHints;
  [key: string]: unknown;
}

export interface WorkspaceView {
  workspaceId: string;
  path: string;
  title: string;
  sessionIds: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface WorkspacesResponse {
  ok: true;
  instanceId: string;
  available: boolean;
  items: WorkspaceView[];
  archivedSessionIds: string[];
  pinnedSessionIds: string[];
}

export interface DirectoryRoot {
  label: string;
  path: string;
  kind: 'home' | 'workspace' | string;
}

export interface DirectoryEntry {
  name: string;
  path: string;
}

export interface DirectoryListing {
  ok: true;
  instanceId: string;
  currentPath: string;
  parentPath: string | null;
  roots: DirectoryRoot[];
  entries: DirectoryEntry[];
}

export interface AgentPresetInfo {
  id: string;
  name?: string;
  description?: string;
  order?: number;
  broken?: string;
  isDefault?: boolean;
}

export interface AgentPresetsResponse {
  ok: true;
  instanceId: string;
  available: boolean;
  defaultId: string | null;
  items: AgentPresetInfo[];
}

export interface ModelSelection {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export interface ModelInfo {
  provider: string;
  id: string;
  name: string;
  description?: string;
  inputModalities?: string[];
  reasoningEfforts?: string[];
  defaultReasoningEffort?: string;
}

export interface ProviderModels {
  provider: string;
  displayName: string;
  models: ModelInfo[];
}

export interface ModelsResponse {
  ok: true;
  instanceId: string;
  available: boolean;
  defaultSelection: ModelSelection | null;
  providers: ProviderModels[];
}

export interface ContextLimitState {
  ok: true;
  instanceId: string;
  sessionId: string;
  provider: string | null;
  model: string | null;
  key: string | null;
  limit: number | null;
  declared: number | null;
  scope: 'session' | 'model' | 'default';
}

export interface CommandEntry {
  definitionId?: string;
  name: string;
  description?: string;
  input?: Record<string, unknown>;
}

export interface SkillEntry {
  name: string;
  description?: string;
  whenToUse?: string;
  path?: string;
  modelInvocable?: boolean;
}

export interface ImageAttachment {
  uri: string;
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  data: string;
  name?: string;
}

export interface SessionEventRecord {
  type: 'event';
  event?: {
    type: string;
    seq: number;
    time?: number;
    timestamp?: number;
    data?: Record<string, unknown>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface AssistantStreamChunk {
  type: string;
  text?: string;
  name?: string;
  argumentsDelta?: string;
  blockType?: string;
  [key: string]: unknown;
}

export interface AssistantStreamFrame {
  type: 'start' | 'chunk' | 'end' | 'unknown';
  attemptId?: string;
  chunk?: AssistantStreamChunk;
  outcome?: { kind: string; eventType?: string; seq?: number };
  [key: string]: unknown;
}

export type SessionFollowFrame = (
  | { type: 'snapshot' }
  | { type: 'event' }
  | { type: 'assistant-stream' }
  | { type: 'session/heartbeat' }
  | { type: 'unknown'; wireType: string }
) & {
  cursor?: number;
  records?: SessionEventRecord[];
  hasMore?: boolean;
  event?: {
    type: string;
    seq: number;
    time?: number;
    timestamp?: number;
    data?: Record<string, unknown>;
    [key: string]: unknown;
  };
  frame?: AssistantStreamFrame;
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

export interface TraceStep {
  kind: 'thinking' | 'call' | 'result';
  title: string;
  detail?: string;
  isError?: boolean;
}

export interface ChatDisplayMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'trace' | 'system';
  text: string;
  thinking?: string;
  totalTokens?: number;
  toolName?: string;
  toolKind?: 'call' | 'result';
  toolArgs?: string;
  toolCallId?: string;
  traceSteps?: TraceStep[];
  traceToolCount?: number;
  traceErrorCount?: number;
  traceHasThinking?: boolean;
  isError?: boolean;
  seq?: number;
  streaming?: boolean;
  pending?: boolean;
  failed?: boolean;
  timestamp?: number;
}

export interface SseMessage {
  id?: string;
  event: string;
  data: string;
}

export type FontScalePreset = 'small' | 'standard' | 'large' | 'xlarge';

export interface AppPreferences {
  fontScale: FontScalePreset;
  followReplies: boolean;
  restoreLastChat: boolean;
  defaultSendMode: 'queue' | 'steer';
}

export interface LastChatRef {
  instanceId: string;
  sessionId: string;
  title?: string;
  cwd?: string;
}

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  relativePath: string;
  kind: 'dir' | 'file';
  size: number;
}

export interface WorkspaceFilesListResponse {
  ok: true;
  instanceId: string;
  root: string;
  currentPath: string;
  relativePath: string;
  parentRelativePath: string | null;
  entries: WorkspaceFileEntry[];
}

export interface WorkspaceFileReadResponse {
  ok: true;
  instanceId: string;
  path: string;
  relativePath: string;
  size: number;
  content: string;
}

export interface GitFileStatus {
  path: string;
  status: string;
}

export interface GitOverviewResponse {
  ok: true;
  instanceId: string;
  isRepo: boolean;
  repoRoot?: string;
  branch?: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
  staged?: GitFileStatus[];
  unstaged?: GitFileStatus[];
  untracked?: GitFileStatus[];
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  relativeDate: string;
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
  upstream?: string;
}
