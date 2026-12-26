import { sanitizeInviteUrl } from '../core/client.ts';
import { NativeModules, Platform } from 'react-native';
import type { HostProfile } from '../core/types.ts';

export type McpPermissionLevel = 'ALLOW' | 'ASK' | 'FORBID';

export interface McpAuditEntry {
  ts: number;
  tool: string;
  status: string;
  summary: string;
}

export interface McpNodeStatus {
  enabled: boolean;
  killSwitch: boolean;
  connected: boolean;
  activeUrl: string;
  lastError: string;
  lastActivity: string;
  allFilesAccess: boolean;
  defaultLevel: McpPermissionLevel;
  overrides: Record<string, McpPermissionLevel>;
  serviceRunning: boolean;
  audit: McpAuditEntry[];
}

interface TetherMcpNativeModule {
  configureTargets?: (targetsJson: string) => Promise<boolean>;
  getStatus?: () => Promise<string>;
  setEnabled?: (enabled: boolean) => Promise<boolean>;
  setKillSwitch?: (paused: boolean) => Promise<boolean>;
  setDefaultPolicy?: (level: string) => Promise<boolean>;
  setToolPolicy?: (toolName: string, level: string | null) => Promise<boolean>;
  openAllFilesAccessSettings?: () => Promise<boolean>;
  clearAudit?: () => Promise<boolean>;
}

const nativeMcp: TetherMcpNativeModule | undefined =
  Platform.OS === 'android'
    ? (NativeModules.TetherMcp as TetherMcpNativeModule | undefined)
    : undefined;

export function isMcpNodeSupported(): boolean {
  return Platform.OS === 'android' && Boolean(nativeMcp);
}

let targetQueue = Promise.resolve(false);
export function syncMcpHostTarget(profile: HostProfile | null, token: string): Promise<boolean> {
  const configure = () => configureTarget(profile, token);
  targetQueue = targetQueue.then(configure, configure);
  return targetQueue;
}

async function configureTarget(profile: HostProfile | null, token: string): Promise<boolean> {
  if (!nativeMcp?.configureTargets) return false;
  if (!profile || !token) {
    try {
      await nativeMcp.configureTargets('[]');
    } catch {
      // ignore
    }
    return false;
  }
  const routePrefix = profile.routePrefix || '/api/companion/v1';
  const urls: string[] = [];
  const pushUrl = (u?: string) => {
    const clean = (u || '').trim().replace(/\/+$/, '');
    if (sanitizeInviteUrl(clean) && !urls.includes(clean)) urls.push(clean);
  };
  pushUrl(profile.baseUrl);
  if (Array.isArray(profile.endpoints)) {
    for (const ep of profile.endpoints) {
      if (ep && ep.enabled !== false) pushUrl(ep.url);
    }
  }
  if (!profile.endpoints?.length && profile.routes) {
    pushUrl(profile.routes.lan);
    pushUrl(profile.routes.easytier);
    pushUrl(profile.routes.relay);
    pushUrl(profile.routes.tunnel);
  }
  const targets = urls.map(url => ({ url, routePrefix, token }));
  try {
    return Boolean(await nativeMcp.configureTargets(JSON.stringify(targets)));
  } catch {
    return false;
  }
}

export async function getMcpNodeStatus(): Promise<McpNodeStatus | null> {
  if (!nativeMcp?.getStatus) return null;
  try {
    const raw = await nativeMcp.getStatus();
    return JSON.parse(raw) as McpNodeStatus;
  } catch {
    return null;
  }
}

export async function setMcpEnabled(enabled: boolean): Promise<boolean> {
  if (!nativeMcp?.setEnabled) return false;
  return Boolean(await nativeMcp.setEnabled(enabled));
}

export async function setMcpKillSwitch(paused: boolean): Promise<boolean> {
  if (!nativeMcp?.setKillSwitch) return false;
  return Boolean(await nativeMcp.setKillSwitch(paused));
}

export async function setMcpDefaultPolicy(level: McpPermissionLevel): Promise<boolean> {
  if (!nativeMcp?.setDefaultPolicy) return false;
  return Boolean(await nativeMcp.setDefaultPolicy(level));
}

export async function openAllFilesAccessSettings(): Promise<boolean> {
  if (!nativeMcp?.openAllFilesAccessSettings) return false;
  return Boolean(await nativeMcp.openAllFilesAccessSettings());
}

export async function clearMcpAudit(): Promise<boolean> {
  if (!nativeMcp?.clearAudit) return false;
  return Boolean(await nativeMcp.clearAudit());
}
