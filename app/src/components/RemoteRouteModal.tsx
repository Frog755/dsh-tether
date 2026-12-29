import React, { useEffect, useRef, useState } from 'react';
import { Modal, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { getProfileEndpoints } from '../core/client.ts';
import { verifyRemoteRoute } from '../core/remoteRoute.ts';
import type { HostProfile } from '../core/types.ts';
import { generatePairingNonce, loadDeviceToken } from '../services/secureStore.ts';
import type { AppTheme } from '../theme.ts';
import { RemotePairing } from './RemotePairing.tsx';

interface Props {
  theme: AppTheme;
  profile: HostProfile;
  onVerified: (url: string) => void;
  onClose: () => void;
}

export function RemoteRouteModal({ theme, profile, onVerified, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<{ url: string; code: string; nonce: string }>();
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const verify = async (url: string, code: string) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const token = await loadDeviceToken(profile.instanceId);
      if (pending.current?.url !== url || pending.current.code !== code) {
        pending.current = { url, code, nonce: await generatePairingNonce() };
      }
      await verifyRemoteRoute(profile, url, token ?? '', code, pending.current.nonce);
      if (mounted.current) onVerified(url);
    } catch (err) {
      if (mounted.current) setError(err instanceof Error && /^(请|配对码|所选电脑|未能确认|DSH 实例)/.test(err.message)
        ? err.message : '验证失败。请确认电脑在线，已授权 DSH Tether，并使用当前配对码。');
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (!busy) onClose(); }}>
      <ScrollView style={{ backgroundColor: theme.overlay }} keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 18 }}>
        <View style={{ backgroundColor: theme.surface, borderRadius: 24, padding: 20, gap: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ color: theme.text, fontSize: 18, fontWeight: '700' }}>DSH Remote</Text>
            <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={onClose} style={{ paddingHorizontal: 14, minHeight: 48, justifyContent: 'center', borderRadius: 14, backgroundColor: theme.surfaceAlt }}>
              <Text style={{ color: busy ? theme.textMuted : theme.accent }}>取消</Text>
            </TouchableOpacity>
          </View>
          <RemotePairing theme={theme} routeFor={profile.label || profile.instanceId} busy={busy}
            savedUrls={getProfileEndpoints(profile).map(ep => ep.url)}
            pair={(host, code) => void verify('dshremote://' + host.deviceId, code)} />
          {error ? <Text accessibilityRole="alert" style={{ color: theme.danger }}>{error}</Text> : null}
        </View>
      </ScrollView>
    </Modal>
  );
}
