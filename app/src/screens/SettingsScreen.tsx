import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { DshBridgeClient } from '../core/client.ts';
import { buildTestNotification } from '../core/notifications.ts';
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
import { DshIcon } from '../components/DshIcon.tsx';
import type { DshIconName } from '../components/dshIconsData.ts';
import type { ThemeToggleOrigin } from '../services/themeTransition.ts';

interface Props {
  theme: AppTheme;
  profiles: HostProfile[];
  activeProfile: HostProfile;
  client: DshBridgeClient;
  notificationSettings: NotificationSettings;
  preferences: AppPreferences;
  bookmarkCount: number;
  onUpdateNotifications: (next: NotificationSettings) => void;
  onUpdateTheme: (mode: ThemeMode, origin?: ThemeToggleOrigin) => void;
  onUpdatePreferences: (next: AppPreferences) => void;
  onOpenBookmarks: () => void;
  onOpenDevices: () => void;
  onOpenNotes: () => void;
  onAddHost: () => void;
  onSelectHost: (instanceId: string) => void;
  onRenameHost: (instanceId: string, label: string) => void;
  onRevokeHost: (profile: HostProfile) => void;
  onBack: () => void;
}

export function SettingsScreen({
  theme,
  profiles,
  activeProfile,
  client,
  notificationSettings,
  preferences,
  bookmarkCount,
  onUpdateNotifications,
  onUpdateTheme,
  onUpdatePreferences,
  onOpenBookmarks,
  onOpenDevices,
  onOpenNotes,
  onAddHost,
  onBack,
}: Props) {
  const [permissionOk, setPermissionOk] = useState<boolean | null>(null);
  const [rotatedInfo, setRotatedInfo] = useState<{ code: string; expiresAt: number; pairUri?: string } | null>(null);
  const [pingResult, setPingResult] = useState<{ ok: boolean; latencyMs: number; error?: string } | null>(null);
  const [pinging, setPinging] = useState(false);
  const [testNotifStatus, setTestNotifStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [sendingTestNotif, setSendingTestNotif] = useState(false);
  const [message, setMessage] = useState('');
  const themeSwitchRef = useRef<View>(null);

  const handleToggleDarkSwitch = (val: boolean) => {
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
  };

  useEffect(() => {
    void getNotificationPermissionGranted().then(setPermissionOk);
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') {
        void getNotificationPermissionGranted().then(setPermissionOk);
      }
    });
    return () => sub.remove();
  }, []);

  const handleRequestPermission = async () => {
    const granted = await configureAndroidNotificationChannels();
    setPermissionOk(granted);
    if (!granted) {
      await openSystemNotificationSettings().catch(() => {});
    }
  };

  const handleSendTestNotification = async () => {
    if (sendingTestNotif) return;
    setSendingTestNotif(true);
    setTestNotifStatus(null);
    try {
      const granted = await configureAndroidNotificationChannels();
      setPermissionOk(granted);
      if (!granted) {
        setTestNotifStatus({ ok: false, text: '未获得系统通知权限，请先开启通知权限' });
        return;
      }
      await presentLocalNotification(buildTestNotification());
      setTestNotifStatus({ ok: true, text: '已发送测试通知，请查看顶部横幅或下拉通知栏' });
    } catch (err) {
      setTestNotifStatus({
        ok: false,
        text: err instanceof Error ? `发送失败：${err.message}` : '发送测试通知失败',
      });
    } finally {
      setSendingTestNotif(false);
    }
  };

  const handleTestConnection = async () => {
    setPinging(true);
    setMessage('');
    const res = await client.ping(5000);
    setPingResult(res);
    setPinging(false);
  };

  const handleRotateCode = async () => {
    setMessage('');
    try {
      const res = await client.rotatePairingCode();
      setRotatedInfo({ code: res.pairingCode, expiresAt: res.expiresAt, pairUri: res.pairUri });
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '换发配对码失败');
    }
  };

  const renderNavRow = (
    icon: DshIconName,
    title: string,
    summary: string,
    onPress: () => void,
    isLast = false,
    accentTitle = false,
  ) => (
    <TouchableOpacity
      style={[
        styles.row,
        !isLast && { borderBottomColor: theme.menuHairline, borderBottomWidth: StyleSheet.hairlineWidth },
      ]}
      onPress={onPress}
      activeOpacity={0.65}
    >
      <View style={[styles.iconBox, { backgroundColor: theme.surfaceAlt }]}>
        <DshIcon name={icon} size={17} color={accentTitle ? theme.accent : theme.textSecondary} />
      </View>
      <View style={styles.rowTextWrap}>
        <Text style={[styles.rowTitle, { color: accentTitle ? theme.accent : theme.text }]}>{title}</Text>
        {summary ? (
          <Text style={[styles.rowSub, { color: theme.textMuted }]} numberOfLines={1}>
            {summary}
          </Text>
        ) : null}
      </View>
      <DshIcon name="ChevronRight" size={16} color={theme.textMuted} />
    </TouchableOpacity>
  );

  const renderSwitchRow = (
    title: string,
    subtitle: string | undefined,
    value: boolean,
    onValueChange: (val: boolean) => void,
    isLast = false,
    switchContainerRef?: React.RefObject<View>,
  ) => (
    <View
      style={[
        styles.row,
        !isLast && { borderBottomColor: theme.menuHairline, borderBottomWidth: StyleSheet.hairlineWidth },
      ]}
    >
      <View style={styles.rowTextWrap}>
        <Text style={[styles.rowTitle, { color: theme.text }]}>{title}</Text>
        {subtitle ? (
          <Text style={[styles.rowSub, { color: theme.textMuted }]} numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <View ref={switchContainerRef} collapsable={false}>
        <Switch
          value={value}
          onValueChange={onValueChange}
          trackColor={{ false: theme.surfaceAlt, true: theme.accent }}
          thumbColor="#FFFFFF"
        />
      </View>
    </View>
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View style={[styles.header, { backgroundColor: theme.bg, borderBottomColor: theme.divider }]}>
        <TouchableOpacity
          accessibilityLabel="返回"
          style={styles.backHit}
          onPress={onBack}
          activeOpacity={0.65}
        >
          <DshIcon name="ArrowLeft" size={21} color={theme.text} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.text }]}>设置</Text>
        <View style={styles.backHit} />
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* 1. 设备与连接 */}
        <Text style={[styles.section, { color: theme.textMuted }]}>设备与连接</Text>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          {renderNavRow(
            'GlobeRealTimeSearch',
            '设备与网络线路',
            `当前：${activeProfile.label} · 共 ${profiles.length} 台已配对`,
            onOpenDevices,
          )}
          <TouchableOpacity
            style={[styles.row, { borderBottomColor: theme.menuHairline, borderBottomWidth: StyleSheet.hairlineWidth }]}
            onPress={() => void handleTestConnection()}
            activeOpacity={0.65}
          >
            <View style={[styles.iconBox, { backgroundColor: theme.surfaceAlt }]}>
              <DshIcon name="Reload" size={17} color={theme.textSecondary} />
            </View>
            <View style={styles.rowTextWrap}>
              <Text style={[styles.rowTitle, { color: theme.text }]}>检测当前宿主连通性</Text>
              <Text style={[styles.rowSub, { color: theme.textMuted }]} numberOfLines={1}>
                {activeProfile.baseUrl}
              </Text>
            </View>
            {pinging ? (
              <ActivityIndicator size="small" color={theme.accent} />
            ) : pingResult ? (
              <Text style={{ color: pingResult.ok ? theme.success : theme.danger, fontSize: 12.5, fontWeight: '700' }}>
                {pingResult.ok ? `${pingResult.latencyMs}ms` : '失败'}
              </Text>
            ) : (
              <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>测速</Text>
            )}
          </TouchableOpacity>
          {renderNavRow('PlusCircle', '添加新的 DSH 宿主', '扫码或粘贴配对链接接入新设备', onAddHost, false, true)}
          {renderNavRow('Sparkles', '为另一台手机生成配对码', '换发一次性 8 位配对码', () => void handleRotateCode(), !rotatedInfo)}

          {rotatedInfo ? (
            <View style={[styles.rotatedBox, { backgroundColor: theme.bg, borderTopColor: theme.menuHairline }]}>
              <Text style={{ color: theme.success, fontSize: 13.5, fontWeight: '700' }}>
                新配对码：{rotatedInfo.code}
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 11.5, marginTop: 2 }}>
                有效期至 {new Date(rotatedInfo.expiresAt).toLocaleTimeString()}
              </Text>
              <View style={styles.copyRow}>
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: theme.accentSoft }]}
                  onPress={() => void Clipboard.setStringAsync(rotatedInfo.code)}
                >
                  <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '600' }}>复制配对码</Text>
                </TouchableOpacity>
                {rotatedInfo.pairUri ? (
                  <TouchableOpacity
                    style={[styles.miniBtn, { backgroundColor: theme.accent }]}
                    onPress={() => void Clipboard.setStringAsync(rotatedInfo.pairUri!)}
                  >
                    <Text style={{ color: theme.accentText, fontSize: 12, fontWeight: '600' }}>复制配对链接</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          ) : null}
        </View>

        {/* 2. 外观与显示 */}
        <Text style={[styles.section, { color: theme.textMuted }]}>外观与显示</Text>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          {renderSwitchRow(
            '深色模式',
            theme.mode === 'dark' ? '当前为深色主题' : '当前为浅色主题',
            theme.mode === 'dark',
            handleToggleDarkSwitch,
            false,
            themeSwitchRef,
          )}
          <View style={styles.row}>
            <View style={styles.rowTextWrap}>
              <Text style={[styles.rowTitle, { color: theme.text }]}>回答字号</Text>
            </View>
            <View style={styles.segGroup}>
              {(
                [
                  { k: 'small', label: '小' },
                  { k: 'standard', label: '标准' },
                  { k: 'large', label: '大' },
                  { k: 'xlarge', label: '特大' },
                ] as Array<{ k: FontScalePreset; label: string }>
              ).map(opt => {
                const active = preferences.fontScale === opt.k;
                return (
                  <TouchableOpacity
                    key={opt.k}
                    style={[
                      styles.segChip,
                      {
                        backgroundColor: active ? theme.accentSoft : theme.surfaceAlt,
                        borderColor: active ? theme.accent : 'transparent',
                      },
                    ]}
                    onPress={() => onUpdatePreferences({ ...preferences, fontScale: opt.k })}
                  >
                    <Text
                      style={{
                        color: active ? theme.accent : theme.textSecondary,
                        fontSize: 12,
                        fontWeight: active ? '700' : '500',
                      }}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        </View>

        {/* 3. 对话行为 */}
        <Text style={[styles.section, { color: theme.textMuted }]}>对话行为</Text>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <View style={[styles.row, { borderBottomColor: theme.menuHairline, borderBottomWidth: StyleSheet.hairlineWidth }]}>
            <View style={[styles.rowTextWrap, { paddingRight: 10 }]}>
              <Text style={[styles.rowTitle, { color: theme.text }]}>默认发送方式</Text>
              <Text style={[styles.rowSub, { color: theme.textMuted }]}>
                AI 回复中发新消息：排队等待或立即引导
              </Text>
            </View>
            <View style={styles.segGroup}>
              {(
                [
                  { k: 'queue', label: '排队' },
                  { k: 'steer', label: '引导' },
                ] as Array<{ k: 'queue' | 'steer'; label: string }>
              ).map(opt => {
                const active = preferences.defaultSendMode === opt.k;
                return (
                  <TouchableOpacity
                    key={opt.k}
                    style={[
                      styles.segChip,
                      {
                        paddingHorizontal: 11,
                        backgroundColor: active ? theme.accentSoft : theme.surfaceAlt,
                        borderColor: active ? theme.accent : 'transparent',
                      },
                    ]}
                    onPress={() => onUpdatePreferences({ ...preferences, defaultSendMode: opt.k })}
                  >
                    <Text
                      style={{
                        color: active ? theme.accent : theme.textSecondary,
                        fontSize: 12.5,
                        fontWeight: active ? '700' : '500',
                      }}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
          {renderSwitchRow(
            '恢复上次的对话',
            '启动应用时直接回到上次打开的会话',
            preferences.restoreLastChat,
            val => onUpdatePreferences({ ...preferences, restoreLastChat: val }),
          )}
          {renderSwitchRow(
            '跟随 AI 回复',
            '流式输出时保持视野停留在最新内容',
            preferences.followReplies,
            val => onUpdatePreferences({ ...preferences, followReplies: val }),
            true,
          )}
        </View>

        {/* 4. 通知与权限 */}
        <Text style={[styles.section, { color: theme.textMuted }]}>通知与权限</Text>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <TouchableOpacity
            style={[styles.row, { borderBottomColor: theme.menuHairline, borderBottomWidth: StyleSheet.hairlineWidth }]}
            onPress={() => void handleRequestPermission()}
            activeOpacity={0.65}
          >
            <View style={styles.rowTextWrap}>
              <Text style={[styles.rowTitle, { color: theme.text }]}>允许通知</Text>
              <Text style={[styles.rowSub, { color: theme.textMuted }]}>用于接收任务完成与审批提醒</Text>
            </View>
            <View
              style={[
                styles.statusBadge,
                { backgroundColor: permissionOk ? theme.successSoft : theme.warningSoft },
              ]}
            >
              <Text style={{ color: permissionOk ? theme.success : theme.warning, fontSize: 12, fontWeight: '700' }}>
                {permissionOk ? '已开启' : '去开启'}
              </Text>
            </View>
          </TouchableOpacity>
          {renderSwitchRow(
            '任务完成 / 失败提醒',
            undefined,
            notificationSettings.turnEnd,
            val => onUpdateNotifications({ ...notificationSettings, turnEnd: val }),
          )}
          {renderSwitchRow(
            '需要审批提醒',
            undefined,
            notificationSettings.approval,
            val => onUpdateNotifications({ ...notificationSettings, approval: val }),
          )}
          {renderSwitchRow(
            'DSH 提问提醒',
            undefined,
            notificationSettings.question,
            val => onUpdateNotifications({ ...notificationSettings, question: val }),
          )}
          {renderSwitchRow(
            '后台持续监听',
            '开启原生前台保活服务，退回桌面或锁屏后持续接收提醒',
            notificationSettings.backgroundMonitor,
            val => onUpdateNotifications({ ...notificationSettings, backgroundMonitor: val }),
          )}
          <TouchableOpacity
            style={[styles.row, { borderBottomColor: theme.menuHairline, borderBottomWidth: StyleSheet.hairlineWidth }]}
            onPress={() => void handleSendTestNotification()}
            activeOpacity={0.65}
            disabled={sendingTestNotif}
          >
            <View style={styles.rowTextWrap}>
              <Text style={[styles.rowTitle, { color: theme.accent }]}>
                {sendingTestNotif ? '正在发送测试通知...' : '发送测试通知'}
              </Text>
              <Text
                style={[
                  styles.rowSub,
                  {
                    color: testNotifStatus
                      ? testNotifStatus.ok
                        ? theme.success
                        : theme.danger
                      : theme.textMuted,
                  },
                ]}
              >
                {testNotifStatus?.text || '立即触发一条高优先级测试提醒，验证系统横幅与提示音'}
              </Text>
            </View>
            {sendingTestNotif ? (
              <ActivityIndicator size="small" color={theme.accent} />
            ) : (
              <DshIcon name="ChevronRight" size={16} color={theme.textMuted} />
            )}
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.row}
            onPress={() => void openSystemNotificationSettings().catch(() => {})}
            activeOpacity={0.65}
          >
            <View style={styles.rowTextWrap}>
              <Text style={[styles.rowTitle, { color: theme.text }]}>系统通知设置</Text>
              <Text style={[styles.rowSub, { color: theme.textMuted }]}>
                在系统设置中开启悬浮通知（横幅）、锁屏显示与省电白名单
              </Text>
            </View>
            <DshIcon name="ChevronRight" size={16} color={theme.textMuted} />
          </TouchableOpacity>
        </View>

        {message ? <Text style={{ color: theme.danger, marginTop: 12, fontSize: 13 }}>{message}</Text> : null}

        <Text style={{ color: theme.textMuted, fontSize: 12, textAlign: 'center', marginTop: 28 }}>
          Tether · com.frog755.dshnative
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    minHeight: 50,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backHit: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 17.5, fontWeight: '700' },
  content: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 42 },
  section: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 18,
    marginBottom: 8,
    marginLeft: 6,
  },
  card: {
    borderWidth: 1,
    borderRadius: 16,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 13,
    gap: 12,
  },
  iconBox: {
    width: 32,
    height: 32,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTextWrap: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  rowSub: {
    fontSize: 12,
    marginTop: 2,
  },
  segGroup: {
    flexDirection: 'row',
    gap: 5,
  },
  segChip: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 9,
    borderWidth: 1,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
  },
  rotatedBox: {
    padding: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  copyRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
  miniBtn: { borderRadius: 9, paddingHorizontal: 12, paddingVertical: 7 },
});
