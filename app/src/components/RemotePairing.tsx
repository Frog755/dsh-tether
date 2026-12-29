import React, { useEffect, useState } from 'react';
import { AppState, Linking, Text, TextInput, TouchableOpacity, View } from 'react-native';
import type { AppTheme } from '../theme.ts';
import {
  pollRemoteLogin, remoteHosts, remoteProviders, startRemoteLogin,
  type LoginSession, type Provider, type RemoteHost,
} from '../services/remote.ts';

interface Props {
  theme: AppTheme;
  busy: boolean;
  routeFor?: string;
  savedUrls?: string[];
  pair: (host: RemoteHost, code: string) => void;
}

function message(err: unknown) {
  return err instanceof Error && err.message.startsWith('DSH Remote')
    ? err.message : '连接失败，请检查网络后重试';
}

export function RemotePairing({ theme, busy, pair, routeFor, savedUrls }: Props) {
  const [open, setOpen] = useState(Boolean(routeFor));
  const [providers, setProviders] = useState<Provider[]>([]);
  const [session, setSession] = useState<(LoginSession & { label: string })>();
  const [hosts, setHosts] = useState<RemoteHost[] | null>(null);
  const [selected, select] = useState<RemoteHost>();
  const [useEmail, setUseEmail] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const listPlatforms = async () => {
    setLoading(true);
    setHosts(null);
    setError('');
    setProviders([]);
    setUseEmail(false);
    try {
      const items = await remoteProviders();
      setProviders(items);
      if (!items.length) setUseEmail(true);
    } catch {
      setError('无法获取登录平台，请检查网络后重试，或使用邮箱登录。');
    } finally { setLoading(false); }
  };

  const refresh = async (login = false) => {
    setLoading(true);
    setError('');
    select(undefined);
    setCode('');
    setPassword('');
    try {
      const rows = await remoteHosts(login ? { email: email.trim(), password } : undefined);
      if (!rows) return await listPlatforms();
      setHosts(rows);
      if (rows.length === 1 && rows[0].online) select(rows[0]);
    } catch (err) {
      setError(message(err));
      if (!login) setHosts([]);
    } finally { setLoading(false); }
  };

  useEffect(() => {
    if (routeFor) void refresh();
  }, [routeFor]);

  const known = selected && savedUrls?.includes('dshremote://' + selected.deviceId);
  const authorize = async (provider: Provider) => {
    setError('');
    setLoading(true);
    try {
      const next = await startRemoteLogin(provider);
      await Linking.openURL(next.scanUrl);
      setSession({ ...next, label: provider.displayName });
    } catch (err) { setError(message(err)); }
    finally { setLoading(false); }
  };

  // Poll only while visible. The browser never needs a custom URL callback.
  useEffect(() => {
    if (!session) return;
    let active = true;
    let polling = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!active || polling || AppState.currentState !== 'active') return;
      clearTimeout(timer);
      polling = true;
      try {
        const done = await pollRemoteLogin(session, () => active);
        if (!active) return;
        if (done) {
          setSession(undefined);
          void refresh();
        } else timer = setTimeout(poll, 2000);
      } catch (err) {
        if (!active) return;
        setSession(undefined);
        setError(message(err));
      } finally { polling = false; }
    };
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void poll();
    });
    timer = setTimeout(poll, 1500);
    return () => { active = false; clearTimeout(timer); subscription.remove(); };
  }, [session]);

  const field = { color: theme.text, backgroundColor: theme.bg, paddingHorizontal: 12, height: 46, borderRadius: 10 };
  const hint = { color: theme.textSecondary, lineHeight: 20, fontSize: 13 };
  const heading = { color: theme.text, fontSize: 16, fontWeight: '700' as const };
  const button = (label: string, action: () => void, disabled = false, primary = false) => (
    <TouchableOpacity accessibilityRole="button" disabled={disabled || busy || loading} onPress={action}
      style={{ padding: 12, borderRadius: 12, backgroundColor: primary ? theme.accent : theme.surfaceAlt,
        opacity: disabled || busy || loading ? 0.55 : 1 }}>
      <Text style={{ textAlign: 'center', color: primary ? theme.accentText : theme.accent, fontWeight: '600' }}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <View style={{ borderWidth: 1, borderColor: theme.border, borderRadius: 16, padding: 6, gap: 8, backgroundColor: theme.surface }}>
      {routeFor ? (
        <Text style={{ ...hint, padding: 10 }}>为「{routeFor}」连接 DSH Remote。验证后优先使用此线路，原线路保留备用。</Text>
      ) : button(loading ? '正在连接…' : open ? '收起 DSH Remote' : '通过 DSH Remote 登录', () => {
        setOpen(!open);
        setSession(undefined);
        setPassword('');
        if (!open) void refresh();
      })}
      {open && <View style={{ paddingHorizontal: 10, paddingBottom: 10, gap: 10 }}>
        {error ? <Text accessibilityRole="alert" style={{ color: theme.danger }}>{error}</Text> : null}
        {loading ? <Text style={hint}>正在连接…</Text> : session ? <>
          <Text style={heading}>等待 {session.label} 授权</Text>
          <Text style={hint}>请在浏览器完成登录，然后返回 Tether。我们会自动查找你的电脑。</Text>
          {button('再次打开浏览器', () => void Linking.openURL(session.scanUrl).catch(() => setError('无法打开浏览器')))}
          {button('取消授权并返回', () => setSession(undefined))}
        </> : !hosts ? <>
          <Text style={heading}>{useEmail ? '使用邮箱登录' : '选择登录平台'}</Text>
          <Text style={hint}>在电脑「Tether 手机端 → DSH Remote」登录，再用同一账号登录手机。只需安装 DSH Tether，平台授权将在浏览器中完成。</Text>
          {!useEmail ? <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {providers.map(provider => (
                <View key={provider.id} style={{ flexBasis: '46%', flexGrow: 1 }}>
                  {button(provider.displayName, () => void authorize(provider))}
                </View>
              ))}
            </View>
            {!providers.length && !loading && button('重新获取平台', () => void listPlatforms())}
            {button('邮箱和密码', () => { setUseEmail(true); setError(''); })}
          </> : <>
            <TextInput style={field} placeholder="DSH Remote 邮箱" placeholderTextColor={theme.textSecondary}
              autoCapitalize="none" keyboardType="email-address" autoCorrect={false} value={email} onChangeText={setEmail} />
            <TextInput style={field} placeholder="账号密码" placeholderTextColor={theme.textSecondary}
              secureTextEntry value={password} onChangeText={setPassword} />
            {button('登录并查找电脑', () => void refresh(true), !email.trim() || !password, true)}
            {button('返回平台选择', () => { setPassword(''); void listPlatforms(); })}
          </>}
        </> : <>
          <Text style={heading}>{routeFor ? '选择同一台电脑' : '选择电脑'}</Text>
          {!hosts.length && !error && <Text style={hint}>尚未发现电脑，请在电脑 Tether 的 DSH Remote 中登录同一账号，并确认显示「在线」。</Text>}
          {hosts.map(host => (
            <TouchableOpacity key={host.deviceId} disabled={!host.online || busy || loading} onPress={() => { select(host); setCode(''); }}
              style={{ padding: 12, borderRadius: 10, borderWidth: 1, backgroundColor: selected === host ? theme.accentSoft : theme.surface,
                borderColor: selected === host ? theme.accent : theme.border }}>
              <Text style={{ color: host.online ? theme.text : theme.textSecondary }}>{host.name} · {host.online ? '在线' : '离线'}</Text>
            </TouchableOpacity>
          ))}
          {selected && <>
            {known ? <Text style={hint}>这条线路已保存，验证连通后即可使用。</Text> : <>
            <Text style={hint}>打开电脑 Tether（/tether）查看 8 位配对码。使用内置 Remote 可直接配对；沿用单独安装的 Remote 插件时，需先在其「第三方插件授权」中允许 DSH Tether。</Text>
            <TextInput style={field} accessibilityLabel="Tether 8 位配对码" placeholder="Tether 8 位配对码" placeholderTextColor={theme.textSecondary}
              keyboardType="number-pad" maxLength={8} value={code} onChangeText={v => setCode(v.replace(/\D/g, ''))} />
            </>}
            {button(routeFor ? (busy ? '正在验证…' : known ? '使用此线路' : '验证并添加线路') : '通过中继配对',
              () => pair(selected, code), !known && code.length !== 8, true)}
          </>}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            {button('刷新列表', () => void refresh())}
            {button('重新登录', () => void listPlatforms())}
          </View>
        </>}
      </View>}
    </View>
  );
}
