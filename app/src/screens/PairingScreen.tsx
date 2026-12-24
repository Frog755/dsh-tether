import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import {
  DshBridgeClient,
  endpointsFromHostRoutes,
  inferRouteKind,
  normalizeBaseUrl,
  parsePairingInvite,
} from '../core/client.ts';
import { DEFAULT_ROUTE_PREFIX } from '../core/types.ts';
import type { HostProfile, HostRoutes, ParsedPairingInvite } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import {
  generatePairingNonce,
  loadPendingPairing,
  savePendingPairing,
} from '../services/secureStore.ts';

interface Props {
  theme: AppTheme;
  initialInvite?: ParsedPairingInvite | null;
  onPaired: (profile: HostProfile, deviceToken: string) => void;
  onCancel?: () => void;
}

export function PairingScreen({
  theme,
  initialInvite,
  onPaired,
  onCancel,
}: Props) {
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState('https://192.168.110.75:39841');
  const [pairingCode, setPairingCode] = useState('');
  const [deviceName, setDeviceName] = useState('Android');
  const [expectedPin, setExpectedPin] = useState('');
  const [showManual, setShowManual] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [error, setError] = useState('');
  const [retryHint, setRetryHint] = useState('');

  const [permission, requestPermission] = useCameraPermissions();
  const scanLockRef = useRef(false);
  const handledInviteRef = useRef<string>('');

  const performPair = useCallback(
    async (opts: {
      url: string;
      code: string;
      pin?: string;
      name?: string;
      labelOverride?: string;
      routes?: HostRoutes;
    }) => {
      setError('');
      let normalizedUrl: string;
      try {
        normalizedUrl = normalizeBaseUrl(opts.url);
      } catch (err) {
        setShowManual(true);
        setError(err instanceof Error ? err.message : 'Host 地址无效');
        return;
      }
      const code = opts.code.trim();
      if (!/^\d{8}$/.test(code)) {
        setShowManual(true);
        setError('请输入或扫描包含 8 位数字配对码的二维码');
        return;
      }
      const normalizedExpectedPin = (opts.pin || '').trim().replaceAll(':', '').toLowerCase();
      if (normalizedExpectedPin && !/^[a-f0-9]{64}$/.test(normalizedExpectedPin)) {
        setShowManual(true);
        setError('TLS 证书指纹必须是 64 位 SHA-256 十六进制字符串');
        return;
      }
      const resolvedDeviceName = (opts.name || deviceName).trim() || 'Android';

      setBusy(true);
      setStatusText('正在自动配对...');
      try {
        const existing = await loadPendingPairing();
        const sameAttempt =
          existing
          && existing.baseUrl === normalizedUrl
          && existing.pairingCode === code
          && existing.deviceName === resolvedDeviceName;
        const pairingNonce = sameAttempt ? existing.pairingNonce : await generatePairingNonce();
        await savePendingPairing({
          baseUrl: normalizedUrl,
          routePrefix: DEFAULT_ROUTE_PREFIX,
          pairingCode: code,
          pairingNonce,
          deviceName: resolvedDeviceName,
          ...(normalizedExpectedPin ? { expectedPin: normalizedExpectedPin } : {}),
        });

        const client = new DshBridgeClient({ baseUrl: normalizedUrl, routePrefix: DEFAULT_ROUTE_PREFIX });
        const res = await client.pair({
          pairingCode: code,
          pairingNonce,
          deviceName: resolvedDeviceName,
        });

        if (normalizedExpectedPin && res.certificatePin && res.certificatePin !== normalizedExpectedPin) {
          throw new Error('服务器返回的 TLS 证书指纹与二维码不一致，已中止连接');
        }

        const inferredKind = inferRouteKind(normalizedUrl);
        const mergedRoutes: HostRoutes = {
          ...(opts.routes || {}),
          [inferredKind]: normalizedUrl,
        };
        const endpoints = endpointsFromHostRoutes(mergedRoutes, normalizedUrl, normalizedUrl);
        const activeEp = endpoints.find(e => e.url === normalizedUrl) ?? endpoints[0];
        const profile: HostProfile = {
          instanceId: res.instanceId,
          label: (opts.labelOverride || label).trim() || res.instanceId,
          baseUrl: normalizedUrl,
          endpoints,
          ...(activeEp ? { activeEndpointId: activeEp.id } : {}),
          routes: mergedRoutes,
          routeMode: 'auto',
          activeRoute: inferredKind,
          routePrefix: DEFAULT_ROUTE_PREFIX,
          certificatePin: res.certificatePin ?? (normalizedExpectedPin || null),
          deviceId: res.deviceId,
          deviceName: resolvedDeviceName,
          pairedAt: Date.now(),
        };
        await savePendingPairing(null);
        setStatusText('');
        onPaired(profile, res.deviceToken);
      } catch (err) {
        setStatusText('');
        setShowManual(true);
        setError(
          err instanceof Error
            ? err.message
            : '配对失败，请确认手机与电脑处于同一 WiFi / EasyTier 网络且二维码未过期',
        );
      } finally {
        setBusy(false);
      }
    },
    [deviceName, label, onPaired],
  );

  const applyInviteAndMaybePair = useCallback(
    (invite: ParsedPairingInvite, autoSubmit: boolean) => {
      const nextUrl = invite.baseUrl || baseUrl;
      const nextCode = invite.pairingCode || pairingCode;
      const nextPin = invite.certificatePin ?? expectedPin;
      if (invite.baseUrl) setBaseUrl(invite.baseUrl);
      if (invite.pairingCode) setPairingCode(invite.pairingCode);
      if (invite.certificatePin) setExpectedPin(invite.certificatePin);
      if (invite.label || invite.instanceId) setLabel(invite.label || invite.instanceId || '');
      if (autoSubmit && nextUrl && nextCode && /^\d{8}$/.test(nextCode)) {
        void performPair({
          url: nextUrl,
          code: nextCode,
          pin: nextPin || undefined,
          labelOverride: invite.label || invite.instanceId,
          routes: invite.routes,
        });
      } else {
        setShowManual(true);
      }
    },
    [baseUrl, expectedPin, pairingCode, performPair],
  );

  useEffect(() => {
    void loadPendingPairing().then(pending => {
      if (!pending) return;
      setBaseUrl(pending.baseUrl);
      setPairingCode(pending.pairingCode);
      setDeviceName(pending.deviceName);
      if (pending.expectedPin) setExpectedPin(pending.expectedPin);
      setRetryHint('检测到上次未确认的配对尝试，重试将复用原 nonce 幂等恢复。');
    });
  }, []);

  useEffect(() => {
    if (!initialInvite) return;
    const key = `${initialInvite.baseUrl || ''}|${initialInvite.pairingCode || ''}|${initialInvite.certificatePin || ''}`;
    if (handledInviteRef.current === key) return;
    handledInviteRef.current = key;
    const canAutoPair = Boolean(initialInvite.baseUrl && initialInvite.pairingCode && initialInvite.certificatePin);
    applyInviteAndMaybePair(initialInvite, canAutoPair);
  }, [applyInviteAndMaybePair, initialInvite]);

  const openScanner = async () => {
    setError('');
    if (!permission?.granted) {
      const next = await requestPermission();
      if (!next.granted) {
        setError('需要相机权限才能扫码配对；也可以展开下方手动输入或粘贴链接。');
        setShowManual(true);
        return;
      }
    }
    scanLockRef.current = false;
    setScannerOpen(true);
  };

  const handleBarcodeScanned = ({ data }: { data: string }) => {
    if (scanLockRef.current) return;
    const invite = parsePairingInvite(data);
    if (!invite || !invite.baseUrl || !invite.pairingCode) return;
    scanLockRef.current = true;
    setScannerOpen(false);
    applyInviteAndMaybePair(invite, true);
  };

  const handlePasteInvite = async () => {
    setError('');
    const text = await Clipboard.getStringAsync();
    const invite = parsePairingInvite(text);
    if (!invite) {
      setError('剪贴板里没有识别到有效的配对链接、JSON 或 8 位配对码');
      setShowManual(true);
      return;
    }
    applyInviteAndMaybePair(invite, Boolean(invite.baseUrl && invite.pairingCode));
  };

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: theme.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={{ alignItems: 'center', marginBottom: 24 }}>
          <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: theme.accent, marginBottom: 12 }} />
          <Text style={[styles.title, { color: theme.text, textAlign: 'center' }]}>Tether</Text>
          <Text style={[styles.subtitle, { color: theme.textMuted, textAlign: 'center', marginBottom: 0 }]}>
            直连电脑端 DSH Tether · 扫码自动填入地址与配对码
          </Text>
        </View>

        <TouchableOpacity
          style={[styles.scanHeroBtn, { backgroundColor: theme.accent, opacity: busy ? 0.7 : 1 }]}
          onPress={() => void openScanner()}
          disabled={busy}
        >
          {busy ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <ActivityIndicator color={theme.accentText} />
              <Text style={[styles.scanHeroText, { color: theme.accentText }]}>
                {statusText || '正在连接...'}
              </Text>
            </View>
          ) : (
            <>
              <Text style={[styles.scanHeroText, { color: theme.accentText }]}>扫一扫配对</Text>
              <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 12, marginTop: 4 }}>
                支持本页扫码，也支持用系统相机直接扫
              </Text>
            </>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.pasteBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
          onPress={() => void handlePasteInvite()}
          disabled={busy}
        >
          <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>
            粘贴配对链接 / JSON 自动连接
          </Text>
        </TouchableOpacity>

        {retryHint ? (
          <View style={[styles.noticeBox, { backgroundColor: theme.surfaceAlt, borderColor: theme.warning }]}>
            <Text style={{ color: theme.warning, fontSize: 13 }}>{retryHint}</Text>
          </View>
        ) : null}

        {error ? <Text style={[styles.error, { color: theme.danger }]}>{error}</Text> : null}

        <TouchableOpacity style={styles.manualToggle} onPress={() => setShowManual(prev => !prev)}>
          <Text style={{ color: theme.textMuted, fontSize: 14 }}>
            {showManual ? '▾ 收起手动输入' : '▸ 手动输入配对信息（备用）'}
          </Text>
        </TouchableOpacity>

        {showManual ? (
          <View style={[styles.manualCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.label, { color: theme.textMuted }]}>实例备注名（可选）</Text>
            <TextInput
              style={[styles.input, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
              value={label}
              onChangeText={setLabel}
              placeholder="例如：DSH 0.3.0 测试机"
              placeholderTextColor={theme.textMuted}
            />

            <Text style={[styles.label, { color: theme.textMuted }]}>Host 地址（含端口）</Text>
            <TextInput
              style={[styles.input, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
              value={baseUrl}
              onChangeText={setBaseUrl}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholder="https://192.168.110.75:39841"
              placeholderTextColor={theme.textMuted}
            />

            <Text style={[styles.label, { color: theme.textMuted }]}>8 位配对码</Text>
            <TextInput
              style={[styles.input, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
              value={pairingCode}
              onChangeText={text => setPairingCode(text.replace(/[^0-9]/g, '').slice(0, 8))}
              keyboardType="number-pad"
              placeholder="00123456"
              placeholderTextColor={theme.textMuted}
              maxLength={8}
            />

            <Text style={[styles.label, { color: theme.textMuted }]}>设备名称</Text>
            <TextInput
              style={[styles.input, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
              value={deviceName}
              onChangeText={setDeviceName}
              placeholder="Android"
              placeholderTextColor={theme.textMuted}
            />

            <Text style={[styles.label, { color: theme.textMuted }]}>预期 TLS 指纹（可选）</Text>
            <TextInput
              style={[styles.input, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
              value={expectedPin}
              onChangeText={setExpectedPin}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="SHA-256 hex"
              placeholderTextColor={theme.textMuted}
            />

            <TouchableOpacity
              style={[styles.primaryBtn, { backgroundColor: theme.accent, opacity: busy ? 0.6 : 1 }]}
              onPress={() => void performPair({ url: baseUrl, code: pairingCode, pin: expectedPin })}
              disabled={busy}
            >
              <Text style={[styles.primaryBtnText, { color: theme.accentText }]}>连接</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {onCancel ? (
          <TouchableOpacity style={styles.cancelBtn} onPress={onCancel}>
            <Text style={{ color: theme.textMuted, fontSize: 15 }}>取消</Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>

      <Modal visible={scannerOpen} animationType="slide" onRequestClose={() => setScannerOpen(false)}>
        <View style={styles.scannerRoot}>
          <CameraView
            style={StyleSheet.absoluteFillObject}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={handleBarcodeScanned}
          />
          <View style={styles.scannerOverlay}>
            <Text style={styles.scannerHint}>将电脑上的 DSH 配对二维码放入框内</Text>
            <View style={styles.scanFrame} />
            <TouchableOpacity style={styles.scannerCloseBtn} onPress={() => setScannerOpen(false)}>
              <Text style={{ color: '#fff', fontSize: 16, fontWeight: '600' }}>取消</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 22, paddingBottom: 40 },
  title: { fontSize: 28, fontWeight: '700', marginTop: 12, marginBottom: 8 },
  subtitle: { fontSize: 14, lineHeight: 20, marginBottom: 24 },
  scanHeroBtn: {
    borderRadius: 16,
    paddingVertical: 26,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanHeroText: { fontSize: 20, fontWeight: '700' },
  pasteBtn: {
    marginTop: 12,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  noticeBox: { borderWidth: 1, borderRadius: 10, padding: 12, marginTop: 14 },
  error: { marginTop: 14, fontSize: 13, lineHeight: 19 },
  manualToggle: { marginTop: 22, paddingVertical: 8, alignSelf: 'flex-start' },
  manualCard: { marginTop: 8, borderWidth: 1, borderRadius: 12, padding: 14 },
  label: { fontSize: 12, marginBottom: 5, marginTop: 10 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  primaryBtn: { marginTop: 16, borderRadius: 10, paddingVertical: 13, alignItems: 'center' },
  primaryBtnText: { fontSize: 15, fontWeight: '600' },
  cancelBtn: { marginTop: 18, alignItems: 'center', paddingVertical: 8 },
  scannerRoot: { flex: 1, backgroundColor: '#000' },
  scannerOverlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 64,
    paddingHorizontal: 24,
    backgroundColor: 'rgba(0,0,0,0.3)',
  },
  scannerHint: { color: '#fff', fontSize: 16, fontWeight: '600', textAlign: 'center' },
  scanFrame: {
    width: 240,
    height: 240,
    borderWidth: 2,
    borderColor: '#4F8CFF',
    borderRadius: 18,
    backgroundColor: 'transparent',
  },
  scannerCloseBtn: {
    paddingHorizontal: 28,
    paddingVertical: 12,
    borderRadius: 24,
    backgroundColor: 'rgba(0,0,0,0.65)',
  },
});
