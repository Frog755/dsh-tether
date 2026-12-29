import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { DshBridgeClient, getProfileEndpoints, suggestEndpointLabel } from '../core/client.ts';
import { buildTestNotification } from '../core/notifications.ts';
import { FONT_SCALE_PX } from '../core/storage.ts';
import type {
  AppPreferences,
  FontScalePreset,
  HostProfile,
  NotificationSettings,
  ThemeMode,
} from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import {
  configureAndroidNotificationChannels,
  getNotificationPermissionGranted,
  openSystemNotificationSettings,
  presentLocalNotification,
} from '../services/notifications.ts';
import {
  clearMcpAudit,
  getMcpNodeStatus,
  isMcpNodeSupported,
  openAllFilesAccessSettings,
  setMcpDefaultPolicy,
  setMcpEnabled,
  setMcpKillSwitch,
  type McpNodeStatus,
  type McpPermissionLevel,
} from '../services/mcpNode.ts';
import { DshIcon } from '../components/DshIcon.tsx';
import {
  buildAdvancedSummary,
  buildAppearanceSummary,
  buildChatSummary,
  buildDeviceSummary,
  buildNotificationSummary,
  FONT_SCALE_SHORT_LABELS,
  getPreviousSubView,
  MCP_POLICY_SHORT_LABELS,
  SEND_MODE_DESCRIPTIONS,
  SEND_MODE_SHORT_LABELS,
  SETTINGS_ICON_SIZE,
  SettingsChoiceGroup,
  SettingsNavRow,
  SettingsSection,
  SettingsSwitchRow,
  type SettingsBadge,
  type SettingsChoiceOption,
  type SettingsGroupKey,
  type SettingsSubView,
} from '../components/SettingsSection.tsx';
import type { ThemeToggleOrigin } from '../services/themeTransition.ts';

interface Props {
  theme: AppTheme;
  profiles: HostProfile[];
  activeProfile: HostProfile;
  client: DshBridgeClient;
  notificationSettings: NotificationSettings;
  preferences: AppPreferences;
  onUpdateNotifications: (next: NotificationSettings) => void;
  onUpdateTheme: (mode: ThemeMode, origin?: ThemeToggleOrigin) => void;
  onUpdatePreferences: (next: AppPreferences) => void;
  onOpenDevices: () => void;
  onAddHost: () => void;
  onSelectHost?: (instanceId: string) => void;
  onRenameHost?: (instanceId: string, label: string) => void;
  onRevokeHost?: (profile: HostProfile) => void;
  onBack: () => void;
}

const DEFAULT_EXPANDED_GROUPS: Record<SettingsGroupKey, boolean> = {
  device: false,
  appearance: false,
  chat: false,
  notifications: false,
};

const FONT_SCALE_OPTIONS: ReadonlyArray<SettingsChoiceOption<FontScalePreset>> = [
  { value: 'small', label: FONT_SCALE_SHORT_LABELS.small },
  { value: 'standard', label: FONT_SCALE_SHORT_LABELS.standard },
  { value: 'large', label: FONT_SCALE_SHORT_LABELS.large },
  { value: 'xlarge', label: FONT_SCALE_SHORT_LABELS.xlarge },
];

const SEND_MODE_OPTIONS: ReadonlyArray<SettingsChoiceOption<'queue' | 'steer'>> = [
  { value: 'queue', label: SEND_MODE_SHORT_LABELS.queue },
  { value: 'steer', label: SEND_MODE_SHORT_LABELS.steer },
];

const MCP_POLICY_OPTIONS: ReadonlyArray<SettingsChoiceOption<McpPermissionLevel>> = [
  { value: 'ALLOW', label: MCP_POLICY_SHORT_LABELS.ALLOW },
  { value: 'ASK', label: MCP_POLICY_SHORT_LABELS.ASK },
  { value: 'FORBID', label: MCP_POLICY_SHORT_LABELS.FORBID },
];

/**
 * Preserves scroll anchor & open groups when temporarily pushing Devices/Pairing
 * (where App.tsx unmounts SettingsScreen), then resets once consumed on return.
 */
interface ReturnSnapshot {
  scrollY: number;
  expandedGroups: Record<SettingsGroupKey, boolean>;
  savedAt: number;
}

const RETURN_SNAPSHOT_TTL_MS = 10 * 60 * 1000;
let pendingExternalReturnSnapshot: ReturnSnapshot | null = null;

function sanitizeErrorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : '';
  if (!raw) return fallback;
  return raw.replace(/(?:bearer|token|secret|nonce)\s*[:=]\s*\S+/gi, '[已隐藏]');
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min > 0) return `${min} 分 ${String(sec).padStart(2, '0')} 秒`;
  return `${sec} 秒`;
}

export function SettingsScreen({
  theme,
  profiles,
  activeProfile,
  client,
  notificationSettings,
  preferences,
  onUpdateNotifications,
  onUpdateTheme,
  onUpdatePreferences,
  onOpenDevices,
  onAddHost,
  onBack,
}: Props) {
  const mcpSupported = isMcpNodeSupported();
  const { fontScale: systemFontScale } = useWindowDimensions();
  const largeFont = systemFontScale >= 1.3;

  // Consume any fresh return snapshot saved right before navigating to DevicesScreen / PairingScreen.
  const initialSnapshotRef = useRef<ReturnSnapshot | null | undefined>(undefined);
  if (initialSnapshotRef.current === undefined) {
    const snap = pendingExternalReturnSnapshot;
    pendingExternalReturnSnapshot = null;
    initialSnapshotRef.current =
      snap && Date.now() - snap.savedAt < RETURN_SNAPSHOT_TTL_MS ? snap : null;
  }

  const [subView, setSubView] = useState<SettingsSubView>('home');
  const [expandedGroups, setExpandedGroups] = useState<Record<SettingsGroupKey, boolean>>(() =>
    initialSnapshotRef.current
      ? { ...initialSnapshotRef.current.expandedGroups }
      : { ...DEFAULT_EXPANDED_GROUPS },
  );
  const [permissionOk, setPermissionOk] = useState<boolean | null>(null);
  const [rotatedInfo, setRotatedInfo] = useState<{ code: string; expiresAt: number; pairUri?: string } | null>(null);
  const [rotatingCode, setRotatingCode] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [pingResult, setPingResult] = useState<{ ok: boolean; latencyMs: number; error?: string } | null>(null);
  const [pinging, setPinging] = useState(false);
  const [testNotifStatus, setTestNotifStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [sendingTestNotif, setSendingTestNotif] = useState(false);
  const [mcpStatus, setMcpStatus] = useState<McpNodeStatus | null>(null);
  const [mcpLoading, setMcpLoading] = useState<boolean>(mcpSupported);
  const [mcpMutating, setMcpMutating] = useState<string | null>(null);
  const [showMcpAudit, setShowMcpAudit] = useState(false);
  const [message, setMessage] = useState('');
  const [toast, setToast] = useState('');

  const themeSwitchRef = useRef<View>(null);
  const mountedRef = useRef(true);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollViewRef = useRef<ScrollView>(null);
  const scrollOffsetsRef = useRef<Record<SettingsSubView, number>>({
    home: initialSnapshotRef.current?.scrollY ?? 0,
    advanced: 0,
    remoteMcp: 0,
  });
  const pendingRestoreRef = useRef<{ view: SettingsSubView; y: number } | null>(
    initialSnapshotRef.current && initialSnapshotRef.current.scrollY > 0
      ? { view: 'home', y: initialSnapshotRef.current.scrollY }
      : null,
  );
  const contentHeightRef = useRef(0);
  const layoutHeightRef = useRef(0);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 2200);
  }, []);

  useEffect(() => {
    return () => {
      mountedRef.current = false;
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const applyPendingScrollRestore = useCallback(() => {
    const pending = pendingRestoreRef.current;
    if (!pending || pending.view !== subView) return;
    if (pending.y <= 0) {
      scrollViewRef.current?.scrollTo({ y: 0, animated: false });
      pendingRestoreRef.current = null;
      return;
    }
    if (layoutHeightRef.current <= 0 || contentHeightRef.current <= 0) return;
    const maxScrollable = Math.max(0, contentHeightRef.current - layoutHeightRef.current);
    const targetY = Math.min(pending.y, maxScrollable);
    pendingRestoreRef.current = null;
    scrollOffsetsRef.current[subView] = targetY;
    scrollViewRef.current?.scrollTo({ y: targetY, animated: false });
  }, [subView]);

  // Reset measurements before the new ScrollView dispatches layout events.
  React.useLayoutEffect(() => {
    contentHeightRef.current = 0;
    layoutHeightRef.current = 0;
    const pending = pendingRestoreRef.current;
    if (pending && pending.view === subView && pending.y <= 0) {
      pendingRestoreRef.current = null;
    }
  }, [subView]);

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const pending = pendingRestoreRef.current;
      if (pending && pending.view === subView) return;
      scrollOffsetsRef.current[subView] = Math.max(0, e.nativeEvent.contentOffset.y);
    },
    [subView],
  );

  const openSubView = useCallback((target: SettingsSubView) => {
    setMessage('');
    pendingRestoreRef.current = { view: target, y: 0 };
    scrollOffsetsRef.current[target] = 0;
    setSubView(target);
  }, []);

  const stepBackSubView = useCallback(() => {
    const prev = getPreviousSubView(subView);
    if (!prev) {
      onBack();
      return;
    }
    setMessage('');
    pendingRestoreRef.current = { view: prev, y: scrollOffsetsRef.current[prev] };
    setSubView(prev);
  }, [onBack, subView]);

  const stepBackRef = useRef(stepBackSubView);
  stepBackRef.current = stepBackSubView;

  // Android hardware back collapses internal sub-views (remoteMcp -> advanced -> home) first.
  // Re-attach on a microtask so this listener stays above AppShell's parent useEffect listener
  // in React Native's LIFO BackHandler stack even after AppShell re-renders.
  useEffect(() => {
    if (subView === 'home') return;
    let cancelled = false;
    const handleHardwareBack = () => {
      stepBackRef.current();
      return true;
    };
    let sub = BackHandler.addEventListener('hardwareBackPress', handleHardwareBack);
    Promise.resolve().then(() => {
      if (cancelled) return;
      sub.remove();
      sub = BackHandler.addEventListener('hardwareBackPress', handleHardwareBack);
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, [subView, activeProfile, onBack]);

  const toggleGroup = useCallback((group: SettingsGroupKey) => {
    setExpandedGroups(prev => ({ ...prev, [group]: !prev[group] }));
  }, []);

  const handleOpenDevicesWithAnchor = useCallback(() => {
    pendingExternalReturnSnapshot = {
      scrollY: scrollOffsetsRef.current.home,
      expandedGroups: { ...expandedGroups },
      savedAt: Date.now(),
    };
    onOpenDevices();
  }, [expandedGroups, onOpenDevices]);

  const handleAddHostWithAnchor = useCallback(() => {
    pendingExternalReturnSnapshot = {
      scrollY: scrollOffsetsRef.current.home,
      expandedGroups: { ...expandedGroups },
      savedAt: Date.now(),
    };
    onAddHost();
  }, [expandedGroups, onAddHost]);

  const refreshMcpStatus = useCallback(async () => {
    if (!mcpSupported) return;
    try {
      const status = await getMcpNodeStatus();
      if (!mountedRef.current) return;
      setMcpStatus(status);
    } finally {
      if (mountedRef.current) setMcpLoading(false);
    }
  }, [mcpSupported]);

  // Monitor foreground/background: hide plaintext pairing code on background (Report 3.6)
  useEffect(() => {
    const refreshPermissionsAndMcp = () => {
      void getNotificationPermissionGranted()
        .then(ok => {
          if (mountedRef.current) setPermissionOk(ok);
        })
        .catch(() => {});
      void refreshMcpStatus();
    };
    refreshPermissionsAndMcp();
    const timer = mcpSupported ? setInterval(() => void refreshMcpStatus(), 4000) : null;
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') {
        refreshPermissionsAndMcp();
      } else {
        setRotatedInfo(null);
      }
    });
    return () => {
      if (timer) clearInterval(timer);
      sub.remove();
    };
  }, [mcpSupported, refreshMcpStatus]);

  // Auto-hide pairing code when expired (Report 3.6)
  useEffect(() => {
    if (!rotatedInfo) return;
    const remaining = rotatedInfo.expiresAt - Date.now();
    if (remaining <= 0) {
      setRotatedInfo(null);
      showToast('一次性配对码已过期并自动隐藏');
      return;
    }
    setNowTs(Date.now());
    const tick = setInterval(() => {
      const now = Date.now();
      setNowTs(now);
      if (now >= rotatedInfo.expiresAt) {
        setRotatedInfo(null);
        showToast('一次性配对码已过期并自动隐藏');
      }
    }, 1000);
    return () => clearInterval(tick);
  }, [rotatedInfo, showToast]);

  const handleToggleDarkSwitch = useCallback(
    (val: boolean) => {
      const nextMode: ThemeMode = val ? 'dark' : 'light';
      const node = themeSwitchRef.current;
      if (node && typeof node.measureInWindow === 'function') {
        node.measureInWindow((x, y, width, height) => {
          if (width > 0 && height > 0) {
            onUpdateTheme(nextMode, { x: x + width / 2, y: y + height / 2 });
          } else {
            onUpdateTheme(nextMode);
          }
        });
      } else {
        onUpdateTheme(nextMode);
      }
    },
    [onUpdateTheme],
  );

  const handleRequestPermission = useCallback(async () => {
    setMessage('');
    try {
      const granted = await configureAndroidNotificationChannels();
      if (!mountedRef.current) return;
      setPermissionOk(granted);
      if (!granted) {
        await openSystemNotificationSettings();
      } else {
        showToast('通知权限已开启');
      }
    } catch (err) {
      if (mountedRef.current) {
        setMessage(sanitizeErrorMessage(err, '打开系统通知设置失败'));
      }
    }
  }, [showToast]);

  const handleSendTestNotification = useCallback(async () => {
    if (sendingTestNotif) return;
    setSendingTestNotif(true);
    setTestNotifStatus(null);
    try {
      const granted = await configureAndroidNotificationChannels();
      if (!mountedRef.current) return;
      setPermissionOk(granted);
      if (!granted) {
        setTestNotifStatus({ ok: false, text: '未获得系统通知权限，请先开启通知权限' });
        return;
      }
      await presentLocalNotification(buildTestNotification());
      if (mountedRef.current) {
        setTestNotifStatus({ ok: true, text: '已发送测试通知，请查看顶部横幅或下拉通知栏' });
      }
    } catch (err) {
      if (mountedRef.current) {
        setTestNotifStatus({
          ok: false,
          text: sanitizeErrorMessage(err, '发送测试通知失败'),
        });
      }
    } finally {
      if (mountedRef.current) setSendingTestNotif(false);
    }
  }, [sendingTestNotif]);

  const handleTestConnection = useCallback(async () => {
    if (pinging) return;
    setPinging(true);
    setMessage('');
    try {
      const res = await client.ping(5000);
      if (mountedRef.current) setPingResult(res);
    } catch (err) {
      if (mountedRef.current) {
        setPingResult({ ok: false, latencyMs: 0, error: sanitizeErrorMessage(err, '连接检测失败') });
      }
    } finally {
      if (mountedRef.current) setPinging(false);
    }
  }, [client, pinging]);

  const handleRotateCode = useCallback(async () => {
    if (rotatingCode) return;
    setRotatingCode(true);
    setMessage('');
    try {
      const res = await client.rotatePairingCode();
      if (mountedRef.current) {
        setRotatedInfo({ code: res.pairingCode, expiresAt: res.expiresAt, pairUri: res.pairUri });
        setNowTs(Date.now());
      }
    } catch (err) {
      if (mountedRef.current) {
        setMessage(sanitizeErrorMessage(err, '换发配对码失败'));
      }
    } finally {
      if (mountedRef.current) setRotatingCode(false);
    }
  }, [client, rotatingCode]);

  // Verified MCP mutations that wait for native result & surface failures (Report 3.6)
  const runMcpMutation = useCallback(
    async (label: string, fn: () => Promise<boolean>, successToast?: string) => {
      if (mcpMutating !== null) return;
      setMcpMutating(label);
      setMessage('');
      try {
        const ok = await fn();
        await refreshMcpStatus();
        if (!mountedRef.current) return;
        if (!ok) {
          setMessage(`${label}未生效，请重试或检查原生权限状态`);
        } else if (successToast) {
          showToast(successToast);
        }
      } catch (err) {
        if (mountedRef.current) {
          setMessage(`${label}失败：${sanitizeErrorMessage(err, '请稍后重试')}`);
        }
      } finally {
        if (mountedRef.current) setMcpMutating(null);
      }
    },
    [mcpMutating, refreshMcpStatus, showToast],
  );

  // Kill-switch takes strict priority over online status (Report 6.12)
  const mcpBadgeInfo = useMemo(() => {
    if (mcpLoading || mcpStatus === null) {
      return {
        label: mcpLoading ? '读取中' : '状态未知',
        detail: mcpLoading ? '正在读取手机远程访问状态...' : '暂时无法获取节点状态',
        bg: theme.surfaceAlt,
        color: theme.textMuted,
      };
    }
    if (mcpStatus.killSwitch) {
      return {
        label: '已熔断',
        detail: '已启用一键熔断，所有 DSH 远程工具调用均已被暂停拒绝',
        bg: theme.dangerSoft,
        color: theme.danger,
      };
    }
    if (!mcpStatus.enabled) {
      return {
        label: '已关闭',
        detail: '未开启远程 MCP 访问，电脑端无法调用本机工具',
        bg: theme.surfaceAlt,
        color: theme.textMuted,
      };
    }
    if (mcpStatus.connected) {
      return {
        label: '在线',
        detail: `已连接 · ${mcpStatus.activeUrl}${mcpStatus.lastActivity ? ` · 最近：${mcpStatus.lastActivity}` : ''}`,
        bg: theme.successSoft,
        color: theme.success,
      };
    }
    return {
      label: '重连中',
      detail: mcpStatus.lastError ? `重连中：${mcpStatus.lastError}` : '等待连接当前激活宿主',
      bg: theme.warningSoft,
      color: theme.warning,
    };
  }, [mcpLoading, mcpStatus, theme]);

  const deviceSummary = useMemo(
    () => buildDeviceSummary(activeProfile.label, profiles.length, pingResult),
    [activeProfile.label, profiles.length, pingResult],
  );

  const appearanceSummary = useMemo(
    () => buildAppearanceSummary(theme.mode, preferences.fontScale),
    [theme.mode, preferences.fontScale],
  );

  const chatSummary = useMemo(() => buildChatSummary(preferences), [preferences]);

  const notificationSummary = useMemo(
    () => buildNotificationSummary(permissionOk, notificationSettings),
    [permissionOk, notificationSettings],
  );

  const advancedSummary = buildAdvancedSummary(mcpSupported);

  const advancedHighlightBadge: SettingsBadge | undefined = useMemo(() => {
    if (!mcpSupported || mcpLoading || !mcpStatus) return undefined;
    if (mcpStatus.killSwitch) {
      return { label: '已熔断', bg: theme.dangerSoft, color: theme.danger };
    }
    if (mcpStatus.enabled && mcpStatus.connected) {
      return { label: '在线', bg: theme.successSoft, color: theme.success };
    }
    return undefined;
  }, [mcpSupported, mcpLoading, mcpStatus, theme]);

  const notificationPermissionBadge: SettingsBadge = useMemo(
    () => ({
      label: permissionOk === null ? '读取中' : permissionOk ? '已开启' : '去开启',
      bg:
        permissionOk === null
          ? theme.surfaceAlt
          : permissionOk
            ? theme.successSoft
            : theme.warningSoft,
      color:
        permissionOk === null
          ? theme.textMuted
          : permissionOk
            ? theme.success
            : theme.warning,
    }),
    [permissionOk, theme],
  );

  const previewFontSize = FONT_SCALE_PX[preferences.fontScale] ?? 16;
  const headerTitle =
    subView === 'remoteMcp' ? '手机远程访问' : subView === 'advanced' ? '高级' : '设置';
  const headerBackLabel =
    subView === 'remoteMcp' ? '返回高级设置' : subView === 'advanced' ? '返回设置主页' : '返回';

  const renderRemoteMcpBody = () => {
    const mcpUnknown = mcpLoading || mcpStatus === null;
    const mcpBusy = mcpMutating !== null;
    const currentPolicy = mcpStatus?.defaultLevel ?? null;

    return (
      <>
        <Text style={[styles.sectionLabel, styles.firstSectionLabel, { color: theme.textMuted }]}>
          连接状态与开关
        </Text>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <View
            style={[
              styles.staticRow,
              largeFont && styles.rowTopAligned,
              {
                borderBottomColor: theme.menuHairline,
                borderBottomWidth: StyleSheet.hairlineWidth,
              },
            ]}
          >
            <View style={styles.rowTextWrap}>
              <View style={styles.titleLine}>
                <Text style={[styles.rowTitle, { color: theme.text }]}>手机 MCP 节点状态</Text>
                {largeFont ? (
                  <View style={[styles.statusBadge, { backgroundColor: mcpBadgeInfo.bg }]}>
                    <Text style={[styles.statusBadgeText, { color: mcpBadgeInfo.color }]}>
                      {mcpBadgeInfo.label}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text style={[styles.rowSub, { color: theme.textMuted }]}>{mcpBadgeInfo.detail}</Text>
            </View>
            {!largeFont ? (
              <View style={[styles.statusBadge, { backgroundColor: mcpBadgeInfo.bg }]}>
                <Text style={[styles.statusBadgeText, { color: mcpBadgeInfo.color }]}>
                  {mcpBadgeInfo.label}
                </Text>
              </View>
            ) : null}
          </View>

          <SettingsSwitchRow
            theme={theme}
            title="允许 DSH 远程 MCP 访问"
            subtitle="通过现有加密通道接入电脑端 /tether/mcp，不开放手机入站端口"
            value={Boolean(mcpStatus?.enabled)}
            onValueChange={val =>
              void runMcpMutation(
                val ? '开启远程访问' : '关闭远程访问',
                () => setMcpEnabled(val),
                val ? '已开启远程 MCP 访问' : '已关闭远程 MCP 访问',
              )
            }
            disabled={mcpUnknown || mcpBusy}
          />

          <SettingsSwitchRow
            theme={theme}
            title="一键熔断（Kill Switch）"
            subtitle="立即暂停并拒绝所有远程工具调用，优先级高于在线状态"
            value={Boolean(mcpStatus?.killSwitch)}
            onValueChange={val =>
              void runMcpMutation(
                val ? '启用一键熔断' : '解除一键熔断',
                () => setMcpKillSwitch(val),
                val ? '已启用一键熔断' : '已解除熔断',
              )
            }
            isLast
            disabled={mcpUnknown || mcpBusy}
          />
        </View>

        <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>权限与工具策略</Text>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <SettingsNavRow
            theme={theme}
            title="所有文件访问权限（用户级）"
            summary="开放 /sdcard 读写与带外文件互传（删除走回收站，覆写自动快照）"
            onPress={() =>
              void runMcpMutation('打开文件权限设置', () => openAllFilesAccessSettings())
            }
            disabled={mcpBusy}
            showChevron={false}
            accessibilityLabelOverride={`管理所有文件访问权限，当前${
              mcpUnknown ? '读取中' : mcpStatus?.allFilesAccess ? '已授权' : '未授权'
            }`}
            rightBadge={{
              label: mcpUnknown ? '读取中' : mcpStatus?.allFilesAccess ? '已授权' : '去开启',
              bg: mcpUnknown
                ? theme.surfaceAlt
                : mcpStatus?.allFilesAccess
                  ? theme.successSoft
                  : theme.warningSoft,
              color: mcpUnknown
                ? theme.textMuted
                : mcpStatus?.allFilesAccess
                  ? theme.success
                  : theme.warning,
            }}
          />

          <SettingsChoiceGroup
            theme={theme}
            title="默认工具策略"
            subtitle={
              mcpUnknown
                ? '正在读取当前策略，请稍候...'
                : '三态策略：自动允许 / 通知审批 / 禁止'
            }
            options={MCP_POLICY_OPTIONS}
            selectedValue={currentPolicy}
            loadingLabel={mcpUnknown ? '读取中' : undefined}
            disabled={mcpBusy}
            isLast
            onSelect={policy =>
              void runMcpMutation(
                `设置默认策略为「${MCP_POLICY_SHORT_LABELS[policy]}」`,
                () => setMcpDefaultPolicy(policy),
                `默认工具策略已设为「${MCP_POLICY_SHORT_LABELS[policy]}」`,
              )
            }
          />
        </View>

        <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>调用审计</Text>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <SettingsNavRow
            theme={theme}
            icon="Clock"
            title="最近调用审计记录"
            summary={
              mcpUnknown
                ? '读取中...'
                : `共 ${mcpStatus?.audit?.length || 0} 条记录 · 点击${showMcpAudit ? '收起' : '展开'}`
            }
            onPress={() => setShowMcpAudit(v => !v)}
            expanded={showMcpAudit}
            trailingIcon={showMcpAudit ? 'ChevronUp' : 'ChevronDown'}
            isLast={!showMcpAudit}
          />

          {showMcpAudit ? (
            <View
              style={[
                styles.expandedSubBox,
                { backgroundColor: theme.surfaceAlt, borderTopColor: theme.menuHairline },
              ]}
            >
              {mcpStatus?.audit && mcpStatus.audit.length > 0 ? (
                <>
                  {mcpStatus.audit.slice(0, 15).map((item, idx) => (
                    <View key={`${item.ts}-${idx}`} style={styles.auditEntry}>
                      <Text style={[styles.auditTitle, { color: theme.text }]}>
                        {`${new Date(item.ts).toLocaleTimeString()} · ${item.tool} [${item.status}]`}
                      </Text>
                      {item.summary ? (
                        <Text style={[styles.auditSummary, { color: theme.textMuted }]}>
                          {item.summary}
                        </Text>
                      ) : null}
                    </View>
                  ))}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="清空调用审计记录"
                    accessibilityState={{ disabled: mcpBusy }}
                    disabled={mcpBusy}
                    style={({ pressed }) => [
                      styles.miniBtn,
                      {
                        backgroundColor: theme.surfaceAlt,
                        alignSelf: 'flex-start',
                        marginTop: 6,
                        opacity: mcpBusy ? 0.5 : pressed ? 0.72 : 1,
                      },
                    ]}
                    onPress={() =>
                      void runMcpMutation('清空审计记录', () => clearMcpAudit(), '已清空审计记录')
                    }
                  >
                    <Text style={[styles.miniBtnText, { color: theme.textSecondary }]}>
                      清空审计记录
                    </Text>
                  </Pressable>
                </>
              ) : (
                <Text style={[styles.rowSub, { color: theme.textMuted }]}>暂无远程工具调用记录</Text>
              )}
            </View>
          ) : null}
        </View>

        {mcpMutating ? (
          <View style={styles.mutatingRow} accessibilityLiveRegion="polite">
            <ActivityIndicator size="small" color={theme.accent} />
            <Text style={[styles.mutatingText, { color: theme.accent }]}>
              正在应用「{mcpMutating}」...
            </Text>
          </View>
        ) : null}
      </>
    );
  };

  const renderAdvancedBody = () => (
    <>
      <Text style={[styles.sectionLabel, styles.firstSectionLabel, { color: theme.textMuted }]}>
        诊断与连接
      </Text>
      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <SettingsNavRow
          theme={theme}
          icon="Reload"
          title="检测当前宿主连通性"
          summary={
            pingResult && !pingResult.ok && pingResult.error
              ? `${activeProfile.baseUrl} · ${pingResult.error}`
              : activeProfile.baseUrl
          }
          summaryTone={pingResult && !pingResult.ok ? 'danger' : 'muted'}
          onPress={() => void handleTestConnection()}
          busy={pinging}
          showChevron={false}
          rightValue={
            pingResult
              ? {
                  text: pingResult.ok ? `${pingResult.latencyMs} ms` : '失败',
                  color: pingResult.ok ? theme.success : theme.danger,
                  tabular: true,
                }
              : {
                  text: '测速',
                  color: theme.accent,
                }
          }
        />

        <SettingsNavRow
          theme={theme}
          icon="Sparkles"
          title={sendingTestNotif ? '正在发送测试通知...' : '发送测试通知'}
          summary={
            testNotifStatus?.text || '立即触发一条高优先级测试提醒，验证系统横幅与提示音'
          }
          summaryTone={
            testNotifStatus ? (testNotifStatus.ok ? 'success' : 'danger') : 'muted'
          }
          accentTitle
          busy={sendingTestNotif}
          onPress={() => void handleSendTestNotification()}
        />

        <SettingsNavRow
          theme={theme}
          icon="SettingsCog"
          title="系统通知设置"
          summary="在系统设置中开启悬浮通知（横幅）、锁屏显示与省电白名单"
          onPress={() =>
            void openSystemNotificationSettings().catch(err =>
              setMessage(sanitizeErrorMessage(err, '无法打开系统通知设置')),
            )
          }
          isLast
        />
      </View>

      <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>多设备配对</Text>
      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <SettingsNavRow
          theme={theme}
          icon="PlusCircle"
          title="为另一台手机生成配对码"
          summary="换发一次性 8 位配对码（到期或切后台自动隐藏）"
          onPress={() => void handleRotateCode()}
          busy={rotatingCode}
          isLast={!rotatedInfo}
        />

        {rotatedInfo ? (
          <View
            style={[
              styles.expandedSubBox,
              { backgroundColor: theme.surfaceAlt, borderTopColor: theme.menuHairline },
            ]}
          >
            <View style={styles.rotatedHeader}>
              <Text
                style={[
                  styles.rotatedCode,
                  { color: theme.success },
                ]}
              >
                新配对码：{rotatedInfo.code.slice(0, 4)} {rotatedInfo.code.slice(4)}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="立即隐藏配对码"
                onPress={() => setRotatedInfo(null)}
                style={({ pressed }) => [
                  styles.hideCodeBtn,
                  { opacity: pressed ? 0.65 : 1 },
                ]}
              >
                <Text style={[styles.hideCodeText, { color: theme.textMuted }]}>隐藏</Text>
              </Pressable>
            </View>
            <Text style={[styles.rowSub, { color: theme.textMuted }]}>
              剩余 {formatCountdown(rotatedInfo.expiresAt - nowTs)} · 到期或切后台将自动隐藏
            </Text>
            <View style={styles.copyRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="复制一次性配对码"
                style={({ pressed }) => [
                  styles.miniBtn,
                  { backgroundColor: theme.accentSoft, opacity: pressed ? 0.72 : 1 },
                ]}
                onPress={() => {
                  void Clipboard.setStringAsync(rotatedInfo.code);
                  showToast('已复制一次性配对码，请妥善保管');
                }}
              >
                <DshIcon name="Copy" size={SETTINGS_ICON_SIZE} color={theme.accent} />
                <Text style={[styles.miniBtnText, { color: theme.accent }]}>复制配对码</Text>
              </Pressable>
              {rotatedInfo.pairUri ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="复制配对链接"
                  style={({ pressed }) => [
                    styles.miniBtn,
                    { backgroundColor: theme.accent, opacity: pressed ? 0.78 : 1 },
                  ]}
                  onPress={() => {
                    void Clipboard.setStringAsync(rotatedInfo.pairUri!);
                    showToast('已复制配对链接，请勿公开分享');
                  }}
                >
                  <DshIcon name="Copy" size={SETTINGS_ICON_SIZE} color={theme.accentText} />
                  <Text style={[styles.miniBtnText, { color: theme.accentText }]}>复制配对链接</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}
      </View>

      {mcpSupported ? (
        <>
          <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>远程工具</Text>
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <SettingsNavRow
              theme={theme}
              icon="ShieldCheck"
              title="手机远程访问（MCP）"
              summary={mcpBadgeInfo.detail}
              onPress={() => openSubView('remoteMcp')}
              isLast
              rightBadge={{
                label: mcpBadgeInfo.label,
                bg: mcpBadgeInfo.bg,
                color: mcpBadgeInfo.color,
              }}
            />
          </View>
        </>
      ) : null}

      <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>关于 Tether</Text>
      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <View style={[styles.staticRow, largeFont && styles.rowTopAligned]}>
          <View
            style={[
              styles.iconBox,
              largeFont && styles.iconBoxTopAligned,
              { backgroundColor: theme.surfaceAlt },
            ]}
          >
            <DshIcon name="CheckCircle" size={SETTINGS_ICON_SIZE} color={theme.accent} />
          </View>
          <View style={styles.rowTextWrap}>
            <Text style={[styles.rowTitle, { color: theme.text }]}>Tether</Text>
            <Text style={[styles.rowSub, { color: theme.textMuted }]}>
              DSH Tether 移动端工作台 · com.frog755.dshnative
            </Text>
          </View>
        </View>
      </View>
    </>
  );

  const renderHomeBody = () => (
    <>
      <View style={styles.groupStack}>
        {/* 1. 设备 */}
        <SettingsSection
          theme={theme}
          icon="GlobeRealTimeSearch"
          title="设备"
          summary={deviceSummary}
          expanded={expandedGroups.device}
          onToggle={() => toggleGroup('device')}
        >
          <SettingsNavRow
            theme={theme}
            icon="GlobeRealTimeSearch"
            title="设备与网络线路"
            summary={`${activeProfile.label} · ${getProfileEndpoints(activeProfile).find(ep => ep.url === activeProfile.baseUrl)?.label || suggestEndpointLabel(activeProfile.baseUrl)}`}
            onPress={handleOpenDevicesWithAnchor}
          />
          <SettingsNavRow
            theme={theme}
            icon="PlusCircle"
            title="添加新的 DSH 宿主"
            summary="扫码、粘贴链接或使用 DSH Remote"
            accentTitle
            onPress={handleAddHostWithAnchor}
            isLast
          />
        </SettingsSection>

        {/* 2. 外观 */}
        <SettingsSection
          theme={theme}
          icon={theme.mode === 'dark' ? 'Moon' : 'Sun'}
          title="外观"
          summary={appearanceSummary}
          expanded={expandedGroups.appearance}
          onToggle={() => toggleGroup('appearance')}
        >
          <SettingsSwitchRow
            theme={theme}
            title="深色模式"
            subtitle={theme.mode === 'dark' ? '当前为深色主题' : '当前为浅色主题'}
            value={theme.mode === 'dark'}
            onValueChange={handleToggleDarkSwitch}
            switchContainerRef={themeSwitchRef}
          />
          <SettingsChoiceGroup
            theme={theme}
            title="回答字号"
            subtitle="调整对话页 AI 回答的阅读字号"
            options={FONT_SCALE_OPTIONS}
            selectedValue={preferences.fontScale}
            onSelect={fontScale => onUpdatePreferences({ ...preferences, fontScale })}
            isLast
            footer={
              <View
                style={[
                  styles.fontPreviewBox,
                  { backgroundColor: theme.surfaceAlt, borderColor: theme.menuHairline },
                ]}
              >
                <Text style={[styles.fontPreviewMeta, { color: theme.textMuted }]}>
                  预览 · {FONT_SCALE_SHORT_LABELS[preferences.fontScale]}（{previewFontSize} pt）
                </Text>
                <Text
                  style={{
                    color: theme.text,
                    fontSize: previewFontSize,
                    lineHeight: Math.round(previewFontSize * 1.5),
                    marginTop: 4,
                  }}
                >
                  Tether 已连接宿主，随时可以继续当前对话。
                </Text>
              </View>
            }
          />
        </SettingsSection>

        {/* 3. 对话 */}
        <SettingsSection
          theme={theme}
          icon="Chat"
          title="对话"
          summary={chatSummary}
          expanded={expandedGroups.chat}
          onToggle={() => toggleGroup('chat')}
        >
          <SettingsChoiceGroup
            theme={theme}
            title="默认发送方式"
            subtitle={SEND_MODE_DESCRIPTIONS[preferences.defaultSendMode]}
            options={SEND_MODE_OPTIONS}
            selectedValue={preferences.defaultSendMode}
            onSelect={defaultSendMode => onUpdatePreferences({ ...preferences, defaultSendMode })}
          />
          <SettingsSwitchRow
            theme={theme}
            title="恢复上次的对话"
            subtitle="启动应用时直接回到上次打开的会话"
            value={preferences.restoreLastChat}
            onValueChange={restoreLastChat =>
              onUpdatePreferences({ ...preferences, restoreLastChat })
            }
          />
          <SettingsSwitchRow
            theme={theme}
            title="跟随 AI 回复"
            subtitle="流式输出时保持视野停留在最新内容"
            value={preferences.followReplies}
            onValueChange={followReplies =>
              onUpdatePreferences({ ...preferences, followReplies })
            }
            isLast
          />
        </SettingsSection>

        {/* 4. 通知 */}
        <SettingsSection
          theme={theme}
          icon="Clock"
          title="通知"
          summary={notificationSummary}
          badge={
            permissionOk === false
              ? { label: '未授权', bg: theme.warningSoft, color: theme.warning }
              : undefined
          }
          expanded={expandedGroups.notifications}
          onToggle={() => toggleGroup('notifications')}
        >
          <SettingsNavRow
            theme={theme}
            title="允许通知"
            summary="用于接收任务完成、审批与提问提醒"
            onPress={() => void handleRequestPermission()}
            rightBadge={notificationPermissionBadge}
            showChevron={permissionOk === false}
            accessibilityLabelOverride={`允许通知，当前${notificationPermissionBadge.label}`}
          />
          <SettingsSwitchRow
            theme={theme}
            title="任务完成 / 失败提醒"
            value={notificationSettings.turnEnd}
            onValueChange={turnEnd =>
              onUpdateNotifications({ ...notificationSettings, turnEnd })
            }
          />
          <SettingsSwitchRow
            theme={theme}
            title="需要审批提醒"
            value={notificationSettings.approval}
            onValueChange={approval =>
              onUpdateNotifications({ ...notificationSettings, approval })
            }
          />
          <SettingsSwitchRow
            theme={theme}
            title="DSH 提问提醒"
            value={notificationSettings.question}
            onValueChange={question =>
              onUpdateNotifications({ ...notificationSettings, question })
            }
          />
          <SettingsSwitchRow
            theme={theme}
            title="后台持续监听"
            subtitle="开启原生前台保活服务，退回桌面或锁屏后持续接收提醒"
            value={notificationSettings.backgroundMonitor}
            onValueChange={backgroundMonitor =>
              onUpdateNotifications({ ...notificationSettings, backgroundMonitor })
            }
          />
          <SettingsNavRow
            theme={theme}
            icon="SettingsCog"
            title="测试通知与系统通道设置"
            summary="前往「高级」发送测试通知或管理悬浮横幅与省电白名单"
            onPress={() => openSubView('advanced')}
            isLast
          />
        </SettingsSection>
      </View>

      {/* 高级（合并远程工具与诊断入口） */}
      <View style={styles.advancedWrap}>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <SettingsNavRow
            theme={theme}
            icon="SettingsCog"
            title="高级"
            summary={advancedSummary}
            rightBadge={advancedHighlightBadge}
            onPress={() => openSubView('advanced')}
            isLast
          />
        </View>
      </View>
    </>
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View style={[styles.header, { backgroundColor: theme.bg, borderBottomColor: theme.divider }]}>
        <Pressable
          accessible={true}
          accessibilityRole="button"
          accessibilityLabel={headerBackLabel}
          style={({ pressed }) => [styles.backHit, { opacity: pressed ? 0.65 : 1 }]}
          onPress={stepBackSubView}
        >
          <DshIcon name="ArrowLeft" size={SETTINGS_ICON_SIZE} color={theme.text} />
        </Pressable>
        <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1}>
          {headerTitle}
        </Text>
        <View style={styles.backHit} />
      </View>

      <ScrollView
        key={subView}
        ref={scrollViewRef}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={handleScroll}
        onScrollBeginDrag={() => {
          pendingRestoreRef.current = null;
        }}
        onLayout={e => {
          layoutHeightRef.current = e.nativeEvent.layout.height;
          applyPendingScrollRestore();
        }}
        onContentSizeChange={(_, h) => {
          contentHeightRef.current = h;
          applyPendingScrollRestore();
        }}
      >
        {subView === 'remoteMcp' && mcpSupported
          ? renderRemoteMcpBody()
          : subView === 'advanced'
            ? renderAdvancedBody()
            : renderHomeBody()}

        {message ? (
          <Text style={[styles.errorBanner, { color: theme.danger }]} accessibilityLiveRegion="polite">
            {message}
          </Text>
        ) : null}
      </ScrollView>

      {toast ? (
        <View
          pointerEvents="none"
          accessibilityLiveRegion="polite"
          style={[
            styles.toastBar,
            { backgroundColor: theme.mode === 'dark' ? '#2A2C33' : '#1F2328' },
          ]}
        >
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
    minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backHit: {
    minWidth: 48,
    minHeight: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    flex: 1,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
    textAlign: 'center',
  },
  content: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 44,
  },
  groupStack: {
    gap: 16,
  },
  advancedWrap: {
    marginTop: 18,
  },
  sectionLabel: {
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: '600',
    marginTop: 18,
    marginBottom: 8,
    marginLeft: 6,
  },
  firstSectionLabel: {
    marginTop: 2,
  },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 20,
    overflow: 'hidden',
  },
  staticRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 16,
    minHeight: 56,
    gap: 12,
  },
  rowTopAligned: {
    alignItems: 'flex-start',
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  iconBoxTopAligned: {
    marginTop: 2,
  },
  rowTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  rowTitle: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '600',
  },
  rowSub: {
    fontSize: 13,
    lineHeight: 19,
    marginTop: 3,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
    flexShrink: 0,
  },
  statusBadgeText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  fontPreviewBox: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  fontPreviewMeta: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  expandedSubBox: {
    padding: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  rotatedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  rotatedCode: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: '700',
    fontFamily: 'monospace',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  hideCodeBtn: {
    minHeight: 48,
    paddingHorizontal: 10,
    justifyContent: 'center',
  },
  hideCodeText: {
    fontSize: 13,
    fontWeight: '600',
  },
  copyRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 12,
  },
  miniBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: 48,
  },
  miniBtnText: {
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: '600',
  },
  auditEntry: {
    marginBottom: 10,
  },
  auditTitle: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '600',
  },
  auditSummary: {
    fontSize: 12.5,
    lineHeight: 18,
    marginTop: 2,
  },
  mutatingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 14,
  },
  mutatingText: {
    fontSize: 13,
    lineHeight: 19,
  },
  errorBanner: {
    marginTop: 12,
    fontSize: 13,
    lineHeight: 19,
  },
  toastBar: {
    position: 'absolute',
    bottom: 24,
    alignSelf: 'center',
    maxWidth: '90%',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    zIndex: 90,
    elevation: 90,
  },
  toastText: {
    color: '#FFFFFF',
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
});
