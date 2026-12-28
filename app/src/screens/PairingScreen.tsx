import { RemotePairing } from '../components/RemotePairing.tsx';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { CameraView, scanFromURLAsync, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  collectPairingCandidateUrls,
  endpointsFromHostRoutes,
  inferRouteKind,
  normalizeBaseUrl,
  parsePairingInvite,
  racePairAcrossRoutes,
} from '../core/client.ts';
import { DEFAULT_ROUTE_PREFIX } from '../core/types.ts';
import type { HostProfile, HostRoutes, ParsedPairingInvite } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import { DshIcon } from '../components/DshIcon.tsx';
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

type PairingPhase = 'idle' | 'pairing' | 'expired' | 'error';

interface PairingFormState {
  label: string;
  instanceId: string;
  baseUrl: string;
  pairingCode: string;
  deviceName: string;
  expectedPin: string;
  routes?: HostRoutes;
}

const EMPTY_FORM: PairingFormState = {
  label: '',
  instanceId: '',
  baseUrl: '',
  pairingCode: '',
  deviceName: 'Android',
  expectedPin: '',
  routes: undefined,
};

function formatPairingCodeDisplay(digits: string): string {
  const clean = digits.replace(/[^0-9]/g, '').slice(0, 8);
  if (clean.length <= 4) return clean;
  return `${clean.slice(0, 4)} ${clean.slice(4)}`;
}

function isExpiredOrCodeError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('expired') ||
    lower.includes('过期') ||
    lower.includes('410') ||
    lower.includes('invalid pairing') ||
    lower.includes('pairing code') ||
    lower.includes('配对码')
  );
}

function sanitizePairError(err: unknown): string {
  const raw = err instanceof Error ? err.message : '';
  if (!raw) return '配对失败，请确认手机与电脑网络连通且配对码未过期';
  // Strip any accidental token/secret/authorization fragments before displaying
  return raw.replace(/(?:bearer|token|secret|nonce)\s*[:=]\s*\S+/gi, '[已隐藏]');
}

export function PairingScreen({
  theme,
  initialInvite,
  onPaired,
  onCancel,
}: Props) {
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();

  const [form, setForm] = useState<PairingFormState>(EMPTY_FORM);
  const [phase, setPhase] = useState<PairingPhase>('idle');
  const [showManual, setShowManual] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerNotice, setScannerNotice] = useState('');
  const [statusText, setStatusText] = useState('');
  const [error, setError] = useState('');
  const [hasPendingRetry, setHasPendingRetry] = useState(false);

  const [permission, requestPermission] = useCameraPermissions();
  const addressRef = useRef<TextInput>(null);
  const codeRef = useRef<TextInput>(null);
  const nameRef = useRef<TextInput>(null);
  const pinRef = useRef<TextInput>(null);
  const scanLockRef = useRef(false);
  const lastInvalidScanAtRef = useRef(0);
  const scannerNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledInviteRef = useRef<string>('');
  const pairAttemptIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    return () => {
      mountedRef.current = false;
      if (scannerNoticeTimerRef.current) clearTimeout(scannerNoticeTimerRef.current);
    };
  }, []);

  const showScannerNotice = useCallback((msg: string) => {
    setScannerNotice(msg);
    if (scannerNoticeTimerRef.current) clearTimeout(scannerNoticeTimerRef.current);
    scannerNoticeTimerRef.current = setTimeout(() => setScannerNotice(''), 1800);
  }, []);

  const cancelInFlightPair = useCallback(() => {
    pairAttemptIdRef.current += 1;
    setPhase('idle');
    setStatusText('');
  }, []);

  const performPair = useCallback(
    async (target: PairingFormState) => {
      setError('');
      const candidateUrls = collectPairingCandidateUrls(target.baseUrl, target.routes);
      if (candidateUrls.length === 0) {
        setShowManual(true);
        setPhase('error');
        setError('请输入有效的电脑端连接地址，或重新扫码获取配对信息');
        return;
      }
      let normalizedUrl: string;
      try {
        normalizedUrl = target.baseUrl.trim() ? normalizeBaseUrl(target.baseUrl) : candidateUrls[0];
      } catch (err) {
        normalizedUrl = candidateUrls[0];
        if (!normalizedUrl) {
          setShowManual(true);
          setPhase('error');
          setError(sanitizePairError(err));
          return;
        }
      }

      const code = target.pairingCode.replace(/[^0-9]/g, '').trim();
      if (!/^\d{8}$/.test(code)) {
        setShowManual(true);
        setPhase('error');
        setError('请输入或扫描包含 8 位数字配对码的二维码');
        return;
      }

      const normalizedExpectedPin = target.expectedPin.trim().replaceAll(':', '').toLowerCase();
      if (normalizedExpectedPin && !/^[a-f0-9]{64}$/.test(normalizedExpectedPin)) {
        setShowManual(true);
        setPhase('error');
        setError('TLS 证书指纹必须是 64 位 SHA-256 十六进制字符串');
        return;
      }

      const resolvedDeviceName = target.deviceName.trim() || 'Android';
      const attemptId = ++pairAttemptIdRef.current;

      setPhase('pairing');
      setStatusText(
        candidateUrls.length > 1
          ? `正在连接电脑（并发探测 ${candidateUrls.length} 条线路）...`
          : '正在与电脑完成配对...',
      );

      try {
        const existing = await loadPendingPairing();
        if (!mountedRef.current || attemptId !== pairAttemptIdRef.current) return;

        const sameAttempt =
          existing &&
          existing.baseUrl === normalizedUrl &&
          existing.pairingCode === code &&
          existing.deviceName === resolvedDeviceName;
        const pairingNonce = sameAttempt ? existing.pairingNonce : await generatePairingNonce();
        if (!mountedRef.current || attemptId !== pairAttemptIdRef.current) return;

        await savePendingPairing({
          baseUrl: normalizedUrl,
          routePrefix: DEFAULT_ROUTE_PREFIX,
          pairingCode: code,
          pairingNonce,
          deviceName: resolvedDeviceName,
          ...(normalizedExpectedPin ? { expectedPin: normalizedExpectedPin } : {}),
        });

        const { result: res, winningUrl } = await racePairAcrossRoutes({
          primaryUrl: normalizedUrl,
          routes: target.routes,
          routePrefix: DEFAULT_ROUTE_PREFIX,
          pairingCode: code,
          pairingNonce,
          deviceName: resolvedDeviceName,
          timeoutMs: normalizedUrl.startsWith('dshremote://') ? 30_000 : 10_000,
        });

        if (!mountedRef.current || attemptId !== pairAttemptIdRef.current) return;

        if (normalizedExpectedPin && res.certificatePin && res.certificatePin !== normalizedExpectedPin) {
          throw new Error('服务器返回的 TLS 证书指纹与二维码不一致，已中止连接');
        }

        const inferredKind = inferRouteKind(winningUrl);
        const mergedRoutes: HostRoutes = {
          ...(target.routes ?? {}),
          [inferredKind]: winningUrl,
        };
        const endpoints = endpointsFromHostRoutes(mergedRoutes, winningUrl, winningUrl);
        const activeEp = endpoints.find(e => e.url === winningUrl) ?? endpoints[0];
        const profile: HostProfile = {
          instanceId: res.instanceId,
          label: target.label.trim() || target.instanceId.trim() || res.instanceId,
          baseUrl: winningUrl,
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
        if (!mountedRef.current || attemptId !== pairAttemptIdRef.current) return;
        setHasPendingRetry(false);
        setStatusText('');
        setPhase('idle');
        onPaired(profile, res.deviceToken);
      } catch (err) {
        if (!mountedRef.current || attemptId !== pairAttemptIdRef.current) return;
        const msg = sanitizePairError(err);
        setStatusText('');
        setShowManual(true);
        setError(msg);
        setPhase(isExpiredOrCodeError(msg) ? 'expired' : 'error');
      }
    },
    [onPaired],
  );

  // New invite completely replaces old invite-derived fields (never inherits stale data — Report 3.6)
  const applyInviteAndMaybePair = useCallback(
    (invite: ParsedPairingInvite, autoSubmit: boolean) => {
      const candidateFromInvite = collectPairingCandidateUrls(invite.baseUrl, invite.routes)[0] || '';
      const cleanCode = (invite.pairingCode || '').replace(/[^0-9]/g, '').slice(0, 8);
      const nextForm: PairingFormState = {
        label: invite.label || invite.instanceId || '',
        instanceId: invite.instanceId || '',
        baseUrl: candidateFromInvite,
        pairingCode: cleanCode,
        deviceName: form.deviceName.trim() || 'Android',
        expectedPin: invite.certificatePin || '',
        routes: invite.routes,
      };
      setForm(nextForm);
      setHasPendingRetry(false);
      setError('');
      setPhase('idle');

      if (autoSubmit && candidateFromInvite && /^\d{8}$/.test(cleanCode)) {
        void performPair(nextForm);
      } else {
        setShowManual(true);
      }
    },
    [form.deviceName, performPair],
  );

  useEffect(() => {
    void loadPendingPairing().then(pending => {
      if (!pending || !mountedRef.current) return;
      setForm(prev => ({
        ...prev,
        baseUrl: pending.baseUrl,
        pairingCode: pending.pairingCode,
        deviceName: pending.deviceName || prev.deviceName,
        expectedPin: pending.expectedPin || '',
        routes: undefined,
      }));
      setHasPendingRetry(true);
    });
  }, []);

  useEffect(() => {
    if (!initialInvite) return;
    const key = `${initialInvite.baseUrl || ''}|${initialInvite.pairingCode || ''}|${initialInvite.certificatePin || ''}`;
    if (handledInviteRef.current === key) return;
    handledInviteRef.current = key;
    const canAutoPair = Boolean(
      (initialInvite.baseUrl || initialInvite.routes) &&
        initialInvite.pairingCode &&
        initialInvite.certificatePin,
    );
    applyInviteAndMaybePair(initialInvite, canAutoPair);
  }, [applyInviteAndMaybePair, initialInvite]);

  const openScanner = async () => {
    setError('');
    setScannerNotice('');
    if (!permission?.granted) {
      const next = await requestPermission();
      if (!next.granted) {
        setError('需要相机权限才能扫码配对；也可以从相册识别、粘贴链接或手动输入。');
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
    if (!invite || (!invite.baseUrl && !invite.routes) || !invite.pairingCode) {
      const now = Date.now();
      if (now - lastInvalidScanAtRef.current > 1800) {
        lastInvalidScanAtRef.current = now;
        showScannerNotice('未识别到有效的 Tether 配对二维码，请对准电脑端 /tether 二维码');
      }
      return;
    }
    scanLockRef.current = true;
    setScannerOpen(false);
    applyInviteAndMaybePair(invite, true);
  };

  const handlePickQrFromGallery = async () => {
    setError('');
    try {
      const picked = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 1,
        allowsMultipleSelection: false,
      });
      if (picked.canceled || !picked.assets?.[0]?.uri) return;
      const uri = picked.assets[0].uri;
      const results = await scanFromURLAsync(uri, ['qr']);
      if (!results || results.length === 0) {
        setScannerOpen(false);
        setPhase('error');
        setError('未在所选图片中识别到二维码，请换一张清晰的配对二维码截图');
        return;
      }
      for (const item of results) {
        const invite = parsePairingInvite(item.data || '');
        if (invite && (invite.baseUrl || invite.routes) && invite.pairingCode) {
          scanLockRef.current = true;
          setScannerOpen(false);
          applyInviteAndMaybePair(invite, true);
          return;
        }
      }
      setScannerOpen(false);
      setPhase('error');
      setError('图片中的二维码不是有效的 Tether 配对码');
    } catch (err) {
      setScannerOpen(false);
      setPhase('error');
      setError(`相册识别失败：${sanitizePairError(err)}`);
    }
  };

  const handlePasteInvite = async () => {
    setError('');
    const text = await Clipboard.getStringAsync();
    const invite = parsePairingInvite(text);
    if (!invite) {
      setPhase('error');
      setError('剪贴板里没有识别到有效的配对链接、JSON 或 8 位配对码');
      setShowManual(true);
      return;
    }
    applyInviteAndMaybePair(
      invite,
      Boolean((invite.baseUrl || invite.routes) && invite.pairingCode),
    );
  };

  const busy = phase === 'pairing';
  const candidateUrls = useMemo(
    () => collectPairingCandidateUrls(form.baseUrl, form.routes),
    [form.baseUrl, form.routes],
  );
  const hasTargetSummary = Boolean(
    form.baseUrl.trim() || candidateUrls.length > 0 || form.label.trim() || form.instanceId.trim(),
  );
  const normalizedPin = form.expectedPin.trim().replaceAll(':', '').toLowerCase();
  const hasValidPin = /^[a-f0-9]{64}$/.test(normalizedPin);
  const scanFrameSize = Math.min(Math.round(windowWidth * 0.72), 300);

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: theme.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={styles.scrollOuter}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.content}>
          {/* Brand Header */}
          <View style={styles.brandHeader}>
            <View style={[styles.logoWrap, { borderColor: theme.border }]}>
              <Image
                source={require('../../assets/icon.png')}
                style={styles.logoImg}
                accessibilityLabel="Tether 应用图标"
              />
            </View>
            <Text style={[styles.title, { color: theme.text }]}>Tether</Text>
            <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
              在手机上继续电脑里的对话
            </Text>
          </View>

          {/* Primary Scan Hero Button */}
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={busy ? statusText || '正在连接电脑' : '扫码配对'}
            accessibilityState={{ busy, disabled: busy }}
            style={[
              styles.scanHeroBtn,
              { backgroundColor: theme.accent, opacity: busy ? 0.85 : 1 },
            ]}
            onPress={() => void openScanner()}
            disabled={busy}
            activeOpacity={0.85}
          >
            {busy ? (
              <View style={styles.heroBusyRow}>
                <ActivityIndicator color={theme.accentText} />
                <Text style={[styles.scanHeroText, { color: theme.accentText, fontSize: 16 }]}>
                  {statusText || '正在连接...'}
                </Text>
              </View>
            ) : (
              <>
                <DshIcon name="Camera" size={26} color={theme.accentText} />
                <Text style={[styles.scanHeroText, { color: theme.accentText }]}>扫码配对</Text>
              </>
            )}
          </TouchableOpacity>

          {/* Cancel in-flight pairing */}
          {busy ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="取消当前配对"
              style={[styles.cancelPairBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
              onPress={cancelInFlightPair}
              activeOpacity={0.75}
            >
              <Text style={{ color: theme.textSecondary, fontSize: 14, fontWeight: '600' }}>
                取消正在进行的配对
              </Text>
            </TouchableOpacity>
          ) : null}

          {/* Secondary Actions */}
          <View style={styles.secondaryActionRow}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="从相册识别配对二维码"
              accessibilityState={{ disabled: busy }}
              style={[
                styles.secondaryBtn,
                { backgroundColor: theme.surface, borderColor: theme.border, opacity: busy ? 0.5 : 1 },
              ]}
              onPress={() => void handlePickQrFromGallery()}
              disabled={busy}
              activeOpacity={0.75}
            >
              <DshIcon name="ImageSquare" size={17} color={theme.text} />
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>从相册识别</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="粘贴配对链接"
              accessibilityState={{ disabled: busy }}
              style={[
                styles.secondaryBtn,
                { backgroundColor: theme.surface, borderColor: theme.border, opacity: busy ? 0.5 : 1 },
              ]}
              onPress={() => void handlePasteInvite()}
              disabled={busy}
              activeOpacity={0.75}
            >
              <DshIcon name="Copy" size={17} color={theme.text} />
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>粘贴链接</Text>
            </TouchableOpacity>
          </View>

          <RemotePairing theme={theme} busy={busy} pair={(host, code) => {
            const target = { ...EMPTY_FORM, baseUrl: 'dshremote://' + host.deviceId, pairingCode: code, label: host.name };
            setForm(target);
            void performPair(target);
          }} />

          {/* Pending incomplete pairing retry notice (no internal protocol jargon) */}
          {hasPendingRetry && !busy ? (
            <View style={[styles.noticeBox, { backgroundColor: theme.warningSoft, borderColor: theme.warning }]}>
              <Text style={{ color: theme.warning, fontSize: 13, lineHeight: 19 }}>
                上次配对未完成，可以继续重试。
              </Text>
              <View style={styles.noticeActions}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="继续重试上次配对"
                  style={[styles.noticeActionBtn, { backgroundColor: theme.accent }]}
                  onPress={() => void performPair(form)}
                >
                  <Text style={{ color: theme.accentText, fontSize: 13, fontWeight: '700' }}>继续重试</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="忽略上次未完成配对"
                  style={[styles.noticeActionBtn, { backgroundColor: theme.surface }]}
                  onPress={() => {
                    setHasPendingRetry(false);
                    void savePendingPairing(null);
                  }}
                >
                  <Text style={{ color: theme.textSecondary, fontSize: 13 }}>忽略</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : null}

          {/* Target Instance / Address / Certificate Verification Summary (Report 3.6) */}
          {hasTargetSummary ? (
            <View style={[styles.summaryCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <Text style={[styles.summaryTitle, { color: theme.textMuted }]}>当前配对目标</Text>
              <View style={styles.summaryRow}>
                <Text style={[styles.summaryKey, { color: theme.textSecondary }]}>目标实例</Text>
                <Text style={[styles.summaryVal, { color: theme.text }]} numberOfLines={1}>
                  {form.label.trim() || form.instanceId.trim() || '待宿主返回'}
                </Text>
              </View>
              <View style={styles.summaryRow}>
                <Text style={[styles.summaryKey, { color: theme.textSecondary }]}>连接地址</Text>
                <Text style={[styles.summaryVal, { color: theme.text }]} numberOfLines={1}>
                  {candidateUrls[0] || form.baseUrl.trim() || '未填写'}
                  {candidateUrls.length > 1 ? `（共 ${candidateUrls.length} 条线路）` : ''}
                </Text>
              </View>
              <View style={styles.summaryRow}>
                <Text style={[styles.summaryKey, { color: theme.textSecondary }]}>证书验证</Text>
                <View style={styles.certRow}>
                  <DshIcon
                    name="ShieldCheck"
                    size={15}
                    color={hasValidPin ? theme.success : theme.warning}
                  />
                  <Text
                    style={{
                      color: hasValidPin ? theme.success : theme.warning,
                      fontSize: 12.5,
                      fontWeight: '600',
                      flexShrink: 1,
                    }}
                  >
                    {hasValidPin
                      ? `已校验 SHA-256 指纹 (${normalizedPin.slice(0, 12)}…)`
                      : '未预置指纹，将在配对时由宿主返回并固定'}
                  </Text>
                </View>
              </View>
            </View>
          ) : null}

          {/* Expired / Error State Banner */}
          {error ? (
            <View
              style={[
                styles.errorBox,
                {
                  backgroundColor: phase === 'expired' ? theme.warningSoft : theme.dangerSoft,
                  borderColor: phase === 'expired' ? theme.warning : theme.danger,
                },
              ]}
            >
              <Text
                style={{
                  color: phase === 'expired' ? theme.warning : theme.danger,
                  fontSize: 13.5,
                  lineHeight: 20,
                  fontWeight: '600',
                }}
              >
                {phase === 'expired' ? '配对码可能已过期或失效' : '配对未成功'}
              </Text>
              <Text
                style={{
                  color: phase === 'expired' ? theme.warning : theme.danger,
                  fontSize: 13,
                  lineHeight: 19,
                  marginTop: 4,
                }}
              >
                {error}
              </Text>
              <View style={styles.noticeActions}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="重新扫码"
                  style={[styles.noticeActionBtn, { backgroundColor: theme.accent }]}
                  onPress={() => void openScanner()}
                >
                  <Text style={{ color: theme.accentText, fontSize: 13, fontWeight: '700' }}>重新扫码</Text>
                </TouchableOpacity>
                {form.baseUrl.trim() && form.pairingCode.length === 8 ? (
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="重试当前配对信息"
                    style={[styles.noticeActionBtn, { backgroundColor: theme.surface }]}
                    onPress={() => void performPair(form)}
                  >
                    <Text style={{ color: theme.text, fontSize: 13, fontWeight: '600' }}>重试</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          ) : null}

          {/* Manual Input Toggle */}
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={showManual ? '收起手动输入配对信息' : '展开手动输入配对信息'}
            accessibilityState={{ expanded: showManual }}
            style={styles.manualToggle}
            onPress={() => setShowManual(prev => !prev)}
            activeOpacity={0.7}
          >
            <Text style={{ color: theme.textSecondary, fontSize: 14, fontWeight: '600' }}>
              手动输入配对信息
            </Text>
            <DshIcon
              name={showManual ? 'ChevronUp' : 'ChevronDown'}
              size={16}
              color={theme.textSecondary}
            />
          </TouchableOpacity>

          {showManual ? (
            <View style={[styles.manualCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <Text style={[styles.label, { color: theme.textSecondary }]}>实例备注名（可选）</Text>
              <TextInput
                accessibilityLabel="实例备注名"
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => addressRef.current?.focus()}
                style={[styles.input, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
                value={form.label}
                onChangeText={label => setForm(prev => ({ ...prev, label }))}
                placeholder="例如：主力电脑 DSH"
                placeholderTextColor={theme.textMuted}
                editable={!busy}
              />

              <Text style={[styles.label, { color: theme.textSecondary }]}>电脑端地址（含端口）</Text>
              <TextInput
                accessibilityLabel="电脑端连接地址"
                ref={addressRef}
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => codeRef.current?.focus()}
                style={[styles.input, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
                value={form.baseUrl}
                onChangeText={baseUrl => setForm(prev => ({ ...prev, baseUrl, routes: undefined }))}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                placeholder="https://your-host:39841"
                placeholderTextColor={theme.textMuted}
                editable={!busy}
              />

              <Text style={[styles.label, { color: theme.textSecondary }]}>8 位配对码</Text>
              <TextInput
                accessibilityLabel="8 位数字配对码"
                ref={codeRef}
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => nameRef.current?.focus()}
                style={[
                  styles.input,
                  styles.codeInput,
                  { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border },
                ]}
                value={formatPairingCodeDisplay(form.pairingCode)}
                onChangeText={text =>
                  setForm(prev => ({
                    ...prev,
                    pairingCode: text.replace(/[^0-9]/g, '').slice(0, 8),
                  }))
                }
                keyboardType="number-pad"
                placeholder="1234 5678"
                placeholderTextColor={theme.textMuted}
                maxLength={9}
                editable={!busy}
              />

              <Text style={[styles.label, { color: theme.textSecondary }]}>本机设备名称</Text>
              <TextInput
                accessibilityLabel="本机设备名称"
                ref={nameRef}
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => pinRef.current?.focus()}
                style={[styles.input, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
                value={form.deviceName}
                onChangeText={deviceName => setForm(prev => ({ ...prev, deviceName }))}
                placeholder="Android"
                placeholderTextColor={theme.textMuted}
                editable={!busy}
              />

              <Text style={[styles.label, { color: theme.textSecondary }]}>预期 TLS 指纹（可选）</Text>
              <TextInput
                accessibilityLabel="预期 TLS 证书 SHA-256 指纹"
                ref={pinRef}
                returnKeyType="done"
                style={[
                  styles.input,
                  { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border, fontFamily: 'monospace' },
                ]}
                value={form.expectedPin}
                onChangeText={expectedPin => setForm(prev => ({ ...prev, expectedPin }))}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="64 位 SHA-256 十六进制指纹"
                placeholderTextColor={theme.textMuted}
                editable={!busy}
              />

              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="开始配对连接"
                accessibilityState={{ busy, disabled: busy }}
                style={[styles.primaryBtn, { backgroundColor: theme.accent, opacity: busy ? 0.6 : 1 }]}
                onPress={() => void performPair(form)}
                disabled={busy}
                activeOpacity={0.85}
              >
                <Text style={[styles.primaryBtnText, { color: theme.accentText }]}>
                  {busy ? '正在配对...' : '连接并配对'}
                </Text>
              </TouchableOpacity>
            </View>
          ) : null}

          <Text style={[styles.footerGuide, { color: theme.textMuted }]}>
            在电脑端打开 /tether 获取二维码
          </Text>

          {onCancel ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="取消返回"
              style={styles.cancelBtn}
              onPress={() => {
                cancelInFlightPair();
                onCancel();
              }}
              activeOpacity={0.7}
            >
              <Text style={{ color: theme.textMuted, fontSize: 15, fontWeight: '500' }}>取消</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </ScrollView>

      {/* QR Scanner Modal: bright center cutout + darkened outer mask (Report 6.9) */}
      <Modal
        visible={scannerOpen}
        animationType="slide"
        onRequestClose={() => setScannerOpen(false)}
      >
        <View style={styles.scannerRoot}>
          <CameraView
            style={StyleSheet.absoluteFillObject}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={handleBarcodeScanned}
          />
          <View style={StyleSheet.absoluteFillObject} pointerEvents="box-none">
            {/* Top dark mask */}
            <View style={[styles.maskBand, styles.maskTop, { paddingTop: insets.top + 28 }]}>
              <Text style={styles.scannerHint}>将电脑端 /tether 的配对二维码放入框内</Text>
              {scannerNotice ? (
                <View style={styles.scannerNoticePill}>
                  <Text style={styles.scannerNoticeText}>{scannerNotice}</Text>
                </View>
              ) : null}
            </View>

            {/* Middle row: left mask | bright center cutout | right mask */}
            <View style={{ flexDirection: 'row', height: scanFrameSize }}>
              <View style={styles.maskSide} />
              <View style={[styles.scanFrame, { width: scanFrameSize, height: scanFrameSize }]} />
              <View style={styles.maskSide} />
            </View>

            {/* Bottom dark mask + actions */}
            <View style={[styles.maskBand, styles.maskBottom, { paddingBottom: Math.max(insets.bottom, 24) + 16 }]}>
              <View style={styles.scannerActions}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="从相册选择二维码"
                  style={styles.scannerActionBtn}
                  onPress={() => void handlePickQrFromGallery()}
                  activeOpacity={0.8}
                >
                  <DshIcon name="ImageSquare" size={17} color="#FFFFFF" />
                  <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '600' }}>从相册选择</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="关闭扫码页面"
                  style={styles.scannerCloseBtn}
                  onPress={() => setScannerOpen(false)}
                  activeOpacity={0.8}
                >
                  <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '600' }}>取消</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollOuter: {
    flexGrow: 1,
    paddingHorizontal: 20,
    paddingTop: 28,
    paddingBottom: 40,
    alignItems: 'center',
  },
  content: {
    width: '100%',
    maxWidth: 460,
  },
  brandHeader: {
    alignItems: 'center',
    marginBottom: 28,
  },
  logoWrap: {
    width: 64,
    height: 64,
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 14,
  },
  logoImg: {
    width: 64,
    height: 64,
  },
  title: {
    fontSize: 30,
    lineHeight: 36,
    fontWeight: '700',
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    marginTop: 6,
  },
  scanHeroBtn: {
    minHeight: 96,
    borderRadius: 16,
    paddingHorizontal: 20,
    paddingVertical: 18,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  heroBusyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  scanHeroText: {
    fontSize: 18,
    fontWeight: '700',
  },
  cancelPairBtn: {
    marginTop: 10,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryActionRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
  },
  secondaryBtn: {
    flex: 1,
    flexDirection: 'row',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    minHeight: 52,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  noticeBox: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    marginTop: 14,
  },
  noticeActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 10,
  },
  noticeActionBtn: {
    minHeight: 48,
    paddingHorizontal: 16,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  summaryCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    padding: 14,
    marginTop: 14,
    gap: 8,
  },
  summaryTitle: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 2,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  summaryKey: {
    width: 60,
    fontSize: 12.5,
  },
  summaryVal: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  certRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  errorBox: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    marginTop: 14,
  },
  manualToggle: {
    marginTop: 20,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  manualCard: {
    marginTop: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    padding: 16,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 6,
    marginTop: 12,
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    minHeight: 48,
    fontSize: 15,
  },
  codeInput: {
    fontFamily: 'monospace',
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: 2,
    fontVariant: ['tabular-nums'],
  },
  primaryBtn: {
    marginTop: 18,
    borderRadius: 12,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { fontSize: 15, fontWeight: '700' },
  footerGuide: {
    textAlign: 'center',
    fontSize: 13,
    marginTop: 24,
  },
  cancelBtn: {
    marginTop: 12,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scannerRoot: { flex: 1, backgroundColor: '#000' },
  maskBand: {
    backgroundColor: 'rgba(0,0,0,0.58)',
    alignItems: 'center',
    paddingHorizontal: 24,
  },
  maskTop: {
    flex: 1,
    justifyContent: 'flex-end',
    paddingBottom: 24,
    gap: 12,
  },
  maskSide: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.58)',
  },
  maskBottom: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  scannerHint: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  scannerNoticePill: {
    backgroundColor: 'rgba(189, 41, 57, 0.90)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
  },
  scannerNoticeText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  scanFrame: {
    borderWidth: 2,
    borderColor: '#4D6BFE',
    borderRadius: 16,
    backgroundColor: 'transparent',
  },
  scannerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  scannerActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 22,
    borderRadius: 24,
    backgroundColor: 'rgba(77,107,254,0.92)',
  },
  scannerCloseBtn: {
    minHeight: 48,
    paddingHorizontal: 26,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.20)',
  },
});
