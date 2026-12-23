import React, { useEffect, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import type { DshBridgeClient } from '../core/client.ts';
import type { HostProfile, NotificationSettings, ThemeMode } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import {
  configureAndroidNotificationChannels,
  getNotificationPermissionGranted,
} from '../services/notifications.ts';

interface Props {
  theme: AppTheme;
  profiles: HostProfile[];
  activeProfile: HostProfile;
  client: DshBridgeClient;
  notificationSettings: NotificationSettings;
  onUpdateNotifications: (next: NotificationSettings) => void;
  onUpdateTheme: (mode: ThemeMode) => void;
  onAddHost: () => void;
  onSelectHost: (instanceId: string) => void;
  onRevokeHost: (profile: HostProfile) => void;
  onBack: () => void;
}

export function SettingsScreen({
  theme,
  profiles,
  activeProfile,
  client,
  notificationSettings,
  onUpdateNotifications,
  onUpdateTheme,
  onAddHost,
  onSelectHost,
  onRevokeHost,
  onBack,
}: Props) {
  const [permissionOk, setPermissionOk] = useState<boolean | null>(null);
  const [rotatedCode, setRotatedCode] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    void getNotificationPermissionGranted().then(setPermissionOk);
  }, []);

  const handleRequestPermission = async () => {
    const granted = await configureAndroidNotificationChannels();
    setPermissionOk(granted);
  };

  const handleRotateCode = async () => {
    setMessage('');
    try {
      const res = await client.rotatePairingCode();
      setRotatedCode(`${res.pairingCode} (有效期至 ${new Date(res.expiresAt).toLocaleTimeString()})`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '换发配对码失败');
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.border }]}>
        <TouchableOpacity onPress={onBack} style={{ paddingRight: 12 }}>
          <Text style={{ color: theme.accent, fontSize: 15 }}>‹ 返回</Text>
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.text }]}>设置</Text>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <Text style={[styles.section, { color: theme.textMuted }]}>已配对 Host 实例</Text>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          {profiles.map(p => (
            <View key={p.instanceId} style={[styles.hostRow, { borderBottomColor: theme.border }]}>
              <TouchableOpacity style={{ flex: 1 }} onPress={() => onSelectHost(p.instanceId)}>
                <Text style={{ color: theme.text, fontWeight: p.instanceId === activeProfile.instanceId ? '700' : '500' }}>
                  {p.label} {p.instanceId === activeProfile.instanceId ? '（当前）' : ''}
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: 12 }}>{p.baseUrl}</Text>
                {p.certificatePin ? (
                  <Text style={{ color: theme.textMuted, fontSize: 10 }} numberOfLines={1}>
                    TLS pin: {p.certificatePin.slice(0, 20)}...
                  </Text>
                ) : null}
              </TouchableOpacity>
              <TouchableOpacity onPress={() => onRevokeHost(p)} style={{ padding: 6 }}>
                <Text style={{ color: theme.danger, fontSize: 12 }}>撤销</Text>
              </TouchableOpacity>
            </View>
          ))}
          <TouchableOpacity style={styles.actionRow} onPress={onAddHost}>
            <Text style={{ color: theme.accent, fontWeight: '600' }}>+ 添加新的 DSH Host</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.actionRow} onPress={() => void handleRotateCode()}>
            <Text style={{ color: theme.accent }}>为另一台手机换发当前 Host 配对码</Text>
          </TouchableOpacity>
          {rotatedCode ? (
            <Text style={{ color: theme.success, fontSize: 12, paddingHorizontal: 14, paddingBottom: 10 }}>
              新配对码：{rotatedCode}
            </Text>
          ) : null}
        </View>

        <Text style={[styles.section, { color: theme.textMuted }]}>通知</Text>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <View style={styles.switchRow}>
            <Text style={{ color: theme.text }}>通知权限状态</Text>
            <TouchableOpacity onPress={() => void handleRequestPermission()}>
              <Text style={{ color: permissionOk ? theme.success : theme.warning, fontWeight: '600' }}>
                {permissionOk ? '已开启' : '未授权（点此开启）'}
              </Text>
            </TouchableOpacity>
          </View>
          <View style={styles.switchRow}>
            <Text style={{ color: theme.text }}>任务完成 / 出错 / 目标完成</Text>
            <Switch
              value={notificationSettings.turnEnd}
              onValueChange={val => onUpdateNotifications({ ...notificationSettings, turnEnd: val })}
            />
          </View>
          <View style={styles.switchRow}>
            <Text style={{ color: theme.text }}>审批请求提醒</Text>
            <Switch
              value={notificationSettings.approval}
              onValueChange={val => onUpdateNotifications({ ...notificationSettings, approval: val })}
            />
          </View>
          <View style={styles.switchRow}>
            <Text style={{ color: theme.text }}>DSH 提问提醒</Text>
            <Switch
              value={notificationSettings.question}
              onValueChange={val => onUpdateNotifications({ ...notificationSettings, question: val })}
            />
          </View>
          <View style={styles.switchRow}>
            <Text style={{ color: theme.text }}>后台持续监听（Best Effort）</Text>
            <Switch
              value={notificationSettings.backgroundMonitor}
              onValueChange={val => onUpdateNotifications({ ...notificationSettings, backgroundMonitor: val })}
            />
          </View>
          <Text style={{ color: theme.textMuted, fontSize: 11, padding: 12, lineHeight: 17 }}>
            说明：Android 首版使用本地通知 + 会话流监听，不依赖第三方推送服务器。受 Android Doze 与厂商后台策略影响，强杀/长时间锁屏后的送达属于尽力而为（best effort），重连后会自动拉取未决事件。
          </Text>
        </View>

        <Text style={[styles.section, { color: theme.textMuted }]}>外观</Text>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <View style={styles.switchRow}>
            <Text style={{ color: theme.text }}>深色模式</Text>
            <Switch
              value={theme.mode === 'dark'}
              onValueChange={val => onUpdateTheme(val ? 'dark' : 'light')}
            />
          </View>
        </View>

        {message ? <Text style={{ color: theme.danger, marginTop: 10 }}>{message}</Text> : null}

        <Text style={{ color: theme.textMuted, fontSize: 12, textAlign: 'center', marginTop: 24 }}>
          DSH Native Client v0.1.0 · com.frog755.dshnative
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1 },
  headerTitle: { fontSize: 18, fontWeight: '700' },
  content: { padding: 14, paddingBottom: 40 },
  section: { fontSize: 12, fontWeight: '600', marginTop: 16, marginBottom: 6, marginLeft: 4 },
  card: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  hostRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  actionRow: { paddingHorizontal: 14, paddingVertical: 12 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 10 },
});
