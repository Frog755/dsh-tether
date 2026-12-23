import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { DshBridgeClient, normalizeBaseUrl } from '../core/client.ts';
import { DEFAULT_ROUTE_PREFIX } from '../core/types.ts';
import type { HostProfile } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import {
  generatePairingNonce,
  loadPendingPairing,
  savePendingPairing,
} from '../services/secureStore.ts';

interface Props {
  theme: AppTheme;
  onPaired: (profile: HostProfile, deviceToken: string) => void;
  onCancel?: () => void;
}

export function PairingScreen({ theme, onPaired, onCancel }: Props) {
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState('https://10.126.126.');
  const [pairingCode, setPairingCode] = useState('');
  const [deviceName, setDeviceName] = useState('Android');
  const [expectedPin, setExpectedPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retryHint, setRetryHint] = useState('');

  useEffect(() => {
    void loadPendingPairing().then(pending => {
      if (!pending) return;
      setBaseUrl(pending.baseUrl);
      setPairingCode(pending.pairingCode);
      setDeviceName(pending.deviceName);
      if (pending.expectedPin) setExpectedPin(pending.expectedPin);
      setRetryHint('检测到上次未确认的配对尝试，重试将复用原 nonce 以幂等恢复设备令牌。');
    });
  }, []);

  const handlePair = async () => {
    setError('');
    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeBaseUrl(baseUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Host 地址无效');
      return;
    }
    const code = pairingCode.trim();
    if (!/^\d{8}$/.test(code)) {
      setError('请输入宿主端显示的 8 位数字配对码');
      return;
    }
    const normalizedExpectedPin = expectedPin.trim().replaceAll(':', '').toLowerCase();
    if (normalizedExpectedPin && !/^[a-f0-9]{64}$/.test(normalizedExpectedPin)) {
      setError('TLS 证书指纹必须是 64 位 SHA-256 十六进制字符串');
      return;
    }

    setBusy(true);
    try {
      const existing = await loadPendingPairing();
      const sameAttempt =
        existing
        && existing.baseUrl === normalizedUrl
        && existing.pairingCode === code
        && existing.deviceName === (deviceName.trim() || 'Android');
      const pairingNonce = sameAttempt ? existing.pairingNonce : await generatePairingNonce();
      await savePendingPairing({
        baseUrl: normalizedUrl,
        routePrefix: DEFAULT_ROUTE_PREFIX,
        pairingCode: code,
        pairingNonce,
        deviceName: deviceName.trim() || 'Android',
        ...(normalizedExpectedPin ? { expectedPin: normalizedExpectedPin } : {}),
      });

      const client = new DshBridgeClient({ baseUrl: normalizedUrl, routePrefix: DEFAULT_ROUTE_PREFIX });
      const res = await client.pair({
        pairingCode: code,
        pairingNonce,
        deviceName: deviceName.trim() || 'Android',
      });

      if (normalizedExpectedPin && res.certificatePin && res.certificatePin !== normalizedExpectedPin) {
        throw new Error('服务器返回的 TLS 证书指纹与输入预期不一致，已中止保存');
      }

      const profile: HostProfile = {
        instanceId: res.instanceId,
        label: label.trim() || res.instanceId,
        baseUrl: normalizedUrl,
        routePrefix: DEFAULT_ROUTE_PREFIX,
        certificatePin: res.certificatePin ?? (normalizedExpectedPin || null),
        deviceId: res.deviceId,
        deviceName: deviceName.trim() || 'Android',
        pairedAt: Date.now(),
      };
      await savePendingPairing(null);
      onPaired(profile, res.deviceToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : '配对失败，请检查 EasyTier 网络与配对码');
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: theme.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={[styles.title, { color: theme.text }]}>连接 DSH 宿主</Text>
        <Text style={[styles.subtitle, { color: theme.textMuted }]}>
          通过 EasyTier 私网地址与 8 位一次性配对码连接。多个 DSH 实例可分别添加。
        </Text>

        {retryHint ? (
          <View style={[styles.noticeBox, { backgroundColor: theme.surfaceAlt, borderColor: theme.warning }]}>
            <Text style={{ color: theme.warning, fontSize: 13 }}>{retryHint}</Text>
          </View>
        ) : null}

        <Text style={[styles.label, { color: theme.textMuted }]}>实例备注名（可选）</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border }]}
          value={label}
          onChangeText={setLabel}
          placeholder="例如：DSH 0.3.0 测试机"
          placeholderTextColor={theme.textMuted}
        />

        <Text style={[styles.label, { color: theme.textMuted }]}>Host 地址（含端口）</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border }]}
          value={baseUrl}
          onChangeText={setBaseUrl}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          placeholder="https://10.126.126.8:39841"
          placeholderTextColor={theme.textMuted}
        />

        <Text style={[styles.label, { color: theme.textMuted }]}>8 位配对码</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border }]}
          value={pairingCode}
          onChangeText={text => setPairingCode(text.replace(/[^0-9]/g, '').slice(0, 8))}
          keyboardType="number-pad"
          placeholder="00123456"
          placeholderTextColor={theme.textMuted}
          maxLength={8}
        />

        <Text style={[styles.label, { color: theme.textMuted }]}>设备名称</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border }]}
          value={deviceName}
          onChangeText={setDeviceName}
          placeholder="Android"
          placeholderTextColor={theme.textMuted}
        />

        <Text style={[styles.label, { color: theme.textMuted }]}>预期 TLS 指纹（可选，SHA-256 hex）</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border }]}
          value={expectedPin}
          onChangeText={setExpectedPin}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="从宿主 /pairing-code 获取，用于首次校验"
          placeholderTextColor={theme.textMuted}
        />

        {error ? <Text style={[styles.error, { color: theme.danger }]}>{error}</Text> : null}

        <TouchableOpacity
          style={[styles.primaryBtn, { backgroundColor: theme.accent, opacity: busy ? 0.6 : 1 }]}
          onPress={handlePair}
          disabled={busy}
        >
          {busy ? (
            <ActivityIndicator color={theme.accentText} />
          ) : (
            <Text style={[styles.primaryBtnText, { color: theme.accentText }]}>配对并连接</Text>
          )}
        </TouchableOpacity>

        {onCancel ? (
          <TouchableOpacity style={styles.cancelBtn} onPress={onCancel}>
            <Text style={{ color: theme.textMuted, fontSize: 15 }}>取消</Text>
          </TouchableOpacity>
        ) : null}

        <View style={[styles.tipBox, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={{ color: theme.textMuted, fontSize: 12, lineHeight: 18 }}>
            提示：在宿主 Ubuntu 上执行：{'\n'}
            curl -s http://127.0.0.1:{'<DSH_WEB_PORT>'}/api/companion/v1/pairing-code
          </Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 20, paddingBottom: 40 },
  title: { fontSize: 26, fontWeight: '700', marginBottom: 8 },
  subtitle: { fontSize: 14, lineHeight: 20, marginBottom: 18 },
  label: { fontSize: 13, marginBottom: 6, marginTop: 12 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
  },
  error: { marginTop: 12, fontSize: 13 },
  noticeBox: { borderWidth: 1, borderRadius: 10, padding: 12, marginBottom: 8 },
  primaryBtn: {
    marginTop: 22,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryBtnText: { fontSize: 16, fontWeight: '600' },
  cancelBtn: { marginTop: 14, alignItems: 'center', paddingVertical: 8 },
  tipBox: { marginTop: 24, borderWidth: 1, borderRadius: 10, padding: 12 },
});
