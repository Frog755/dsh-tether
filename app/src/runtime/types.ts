import type { DshBridgeClient } from '../core/client.ts';
import type {
  HostEndpoint,
  HostProfile,
  HostRoutes,
  ModelSelection,
  ProviderModels,
  RouteKind,
  RouteMode,
  SessionSummary,
} from '../core/types.ts';
import type { DrawerCacheData } from '../components/DrawerModal.tsx';

export const EMPTY_DRAWER_CACHE: DrawerCacheData = Object.freeze({
  sessions: [],
  workspaces: [],
  archivedIds: [],
  pinnedIds: [],
  pingMs: null,
  online: null,
  loaded: false,
}) as DrawerCacheData;

export type BootLoadingDisplayPhase = 'quiet' | 'brand' | 'stage' | 'slow';

export type BootState =
  | {
      status: 'loading';
      stage: string;
      startedAt: number;
      displayPhase: BootLoadingDisplayPhase;
    }
  | {
      status: 'ready';
    }
  | {
      status: 'recoverable-error';
      stage: string;
      message: string;
    }
  | {
      status: 'fatal-error';
      stage: string;
      message: string;
    };

export type ActiveHostState =
  | { status: 'idle' }
  | {
      status: 'switching';
      instanceId: string;
      label?: string;
      generation: number;
    }
  | {
      status: 'ready';
      profile: HostProfile;
      token: string;
      client: DshBridgeClient;
      generation: number;
    }
  | {
      status: 'error';
      instanceId: string;
      label?: string;
      message: string;
      generation: number;
    };

export type NavigationReason = 'bootstrap' | 'user' | 'notification' | 'host-switch';

export type AppRoute =
  | { name: 'pairing' }
  | { name: 'sessions' }
  | {
      name: 'chat';
      instanceId: string;
      session: SessionSummary;
      initialModel?: ModelSelection;
      chatKey: string;
    }
  | { name: 'terminal'; instanceId: string; session: SessionSummary }
  | { name: 'git'; instanceId: string; session: SessionSummary }
  | { name: 'files'; instanceId: string; session: SessionSummary }
  | { name: 'devices' }
  | { name: 'settings' };

export type SwitchHostDestination =
  | { kind: 'sessions' }
  | { kind: 'chat'; session: SessionSummary; initialModel?: ModelSelection }
  | { kind: 'draft'; cwd?: string; workspaceId?: string }
  | { kind: 'pairing' };

export interface SwitchHostParams {
  instanceId: string;
  destination: SwitchHostDestination;
  reason: NavigationReason;
  tokenOverride?: string;
  profileOverride?: HostProfile;
}

export interface HostNetworkPatch {
  endpoints?: HostEndpoint[];
  activeEndpointId?: string;
  routes?: HostRoutes;
  routeMode?: RouteMode;
  lastRouteReason?: string;
  baseUrl?: string;
  activeRoute?: RouteKind;
}

export interface HostModelsCacheEntry {
  providers: ProviderModels[];
  defaultSelection: ModelSelection | null;
  fetchedAt: number;
}

export interface HostRevisionState {
  sessionsRev?: string;
  workspacesRev?: string;
  lastWorkspacesFetchAt: number;
  lastPingAt: number;
  lastSuccessAt: number;
  refreshSeq: number;
  consecutiveFailures: number;
  semanticSignature: string;
  hasLiveSync: boolean;
}

export type ChannelRankReason =
  | 'user'
  | 'unavailable'
  | 'network-change'
  | 'foreground'
  | 'discovery'
  | 'periodic';

export interface ChannelSwitchNotice {
  instanceId: string;
  fromUrl: string;
  toUrl: string;
  label: string;
  latencyMs: number | null;
  reason: string;
  at: number;
}

export interface ChannelManagerSnapshot {
  readonly probing: boolean;
  readonly activeReason: ChannelRankReason | null;
  readonly lastRankedAt: number;
  readonly allFailedStreak: number;
  readonly lastAllFailedAt: number;
  readonly lastSwitch: Readonly<ChannelSwitchNotice> | null;
}

export type TurnOutcome =
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'interrupted'
  | 'waiting-input'
  | 'unknown';

export type BannerTone = 'info' | 'success' | 'warning' | 'danger';

export interface BannerNotice {
  id: number;
  tone: BannerTone;
  text: string;
  durationMs: number;
}

export interface RevokeHostResult {
  instanceId: string;
  label: string;
  remoteRevoked: boolean;
  localRemoved: boolean;
  remoteError?: string;
}
