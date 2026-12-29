import { DshIcon } from './DshIcon.tsx';
import React, { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, Text, TextInput, TouchableOpacity, View } from 'react-native';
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

  const [canEnroll, setCanEnroll] = useState(false);
  const [enroll, setEnroll] = useState(false);
  const generation = useRef(0);

  const report = (err: unknown) => {
    const failure = err as { phase?: string; status?: number };
    setCanEnroll(failure?.phase === 'renew' && failure.status === 404);
    setEnroll(false);
    setError(message(err));
  };

  const listPlatforms = async (notice = '', registration = false) => {
    const id = ++generation.current;
    setLoading(true);
    setHosts(null);
    setSession(undefined);
    setPassword('');
    setError(notice);
    setCanEnroll(false);
    setEnroll(registration);
    setProviders([]);
    setUseEmail(false);
    try {
      const items = await remoteProviders();
      if (id !== generation.current) return;
      setProviders(items);
      if (!items.length) setUseEmail(true);
    } catch (err) {
      if (id === generation.current) setError(message(err));
    } finally { if (id === generation.current) setLoading(false); }
  };

  const confirmEnrollment = () => {
    const id = generation.current;
    Alert.alert('重新登记这台手机？',
      '请确认使用电脑上的同一账号。将重新发起登录，允许服务器登记本机。沿用原设备身份，保留电脑配对和已验证的公钥。',
      [{ text: '取消', style: 'cancel' }, { text: '继续登记', onPress: () => {
        if (id === generation.current) void listPlatforms('', true);
      } }]);
  };

  const refresh = async (login = false) => {
    const id = ++generation.current;
    const active = () => id === generation.current;
    setLoading(true);
    setError('');
    setCanEnroll(false);
    select(undefined);
    setCode('');
    setPassword('');
    try {
      const rows = await remoteHosts(login ? { email: email.trim(), password, enroll, active } : undefined);
      if (!active()) return;
      if (!rows) return await listPlatforms();
      setEnroll(false);
      setHosts(rows);
      if (rows.length === 1 && rows[0].online) select(rows[0]);
    } catch (err) {
      if (!active()) return;
      if ((err as { signIn?: boolean })?.signIn) return await listPlatforms(message(err));
      report(err);
      if (!login) setHosts([]);
    } finally { if (active()) setLoading(false); }
  };

  useEffect(() => {
    if (routeFor) void refresh();
    return () => { generation.current++; };
  }, [routeFor]);

  const known = selected && savedUrls?.includes('dshremote://' + selected.deviceId);
  const authorize = async (provider: Provider) => {
    const id = ++generation.current;
    setError('');
    setCanEnroll(false);
    setLoading(true);
    try {
      const next = await startRemoteLogin(provider);
      if (id !== generation.current) return;
      await Linking.openURL(next.scanUrl);
      if (id === generation.current) setSession({ ...next, label: provider.displayName });
    } catch (err) { if (id === generation.current) report(err); }
    finally { if (id === generation.current) setLoading(false); }
  };

  // Poll only while visible. Ignore stale completions after closing or changing the flow.
  useEffect(() => {
    if (!session) return;
    const id = generation.current;
    let mounted = true;
    const active = () => mounted && id === generation.current;
    let polling = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!active() || polling || AppState.currentState !== 'active') return;
      clearTimeout(timer);
      polling = true;
      try {
        const done = await pollRemoteLogin(session, active, enroll);
        if (!active()) return;
        if (done) {
          setSession(undefined);
          setEnroll(false);
          void refresh();
        } else timer = setTimeout(poll, 2000);
      } catch (err) {
        if (!active()) return;
        setSession(undefined);
        report(err);
      } finally { polling = false; }
    };
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void poll();
    });
    timer = setTimeout(poll, 1500);
    return () => { mounted = false; clearTimeout(timer); subscription.remove(); };
  }, [session, enroll]);

  const field = { color: theme.text, backgroundColor: theme.surfaceAlt, paddingHorizontal: 14, minHeight: 52, borderRadius: 14 };
  const hint = { color: theme.textSecondary, lineHeight: 20, fontSize: 13 };
  const heading = { color: theme.text, fontSize: 16, fontWeight: '700' as const };
  const button = (label: string, action: () => void, disabled = false, primary = false) => (
    <TouchableOpacity accessibilityRole="button" disabled={disabled || busy || loading} onPress={action}
      style={{ padding: 12, minHeight: 48, justifyContent: 'center', borderRadius: 14, backgroundColor: primary ? theme.accent : theme.surfaceAlt,
        opacity: disabled || busy || loading ? 0.55 : 1 }}>
      <Text style={{ textAlign: 'center', color: primary ? theme.accentText : theme.accent, fontWeight: '600' }}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <View style={{ marginTop: routeFor ? 0 : 20, borderWidth: routeFor ? 0 : 1, borderColor: theme.border,
      borderRadius: 22, paddingHorizontal: routeFor ? 0 : 16, backgroundColor: theme.surface,
      elevation: routeFor ? 0 : 3, shadowColor: '#0E1B39' }}>
      {routeFor ? (
        <Text style={{ ...hint, marginBottom: 14 }}>连接「{routeFor}」后优先使用 Remote，保留原线路备用。</Text>
      ) : (
        <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: open, disabled: busy || loading }}
          disabled={busy || loading} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 16 }}
          onPress={() => {
            generation.current++;
            setOpen(!open);
            setSession(undefined);
            setPassword('');
            if (!open) void refresh();
          }}>
          <View style={{ width: 42, height: 42, borderRadius: 15, backgroundColor: theme.accentSoft,
            alignItems: 'center', justifyContent: 'center' }}>
            <DshIcon name="GlobeRealTimeSearch" size={23} color={theme.accent} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={heading}>DSH Remote</Text>
            <Text style={hint}>{loading ? '正在连接…' : '通过账号查找电脑'}</Text>
          </View>
          <DshIcon name={open ? 'ChevronUp' : 'ChevronRight'} size={18} color={theme.textSecondary} />
        </TouchableOpacity>
      )}
      {open && <View style={{ paddingTop: routeFor ? 0 : 16, paddingBottom: routeFor ? 0 : 16, gap: 12,
        borderTopWidth: routeFor ? 0 : 1, borderColor: theme.divider }}>
        {error ? <View style={{ backgroundColor: theme.warningSoft, borderRadius: 14, padding: 13, gap: 9 }}>
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.warning, lineHeight: 21, fontWeight: '600' }}>
            {error.replace('DSH Remote · ', '')}
          </Text>
          {canEnroll && <Text style={hint}>确认账号与电脑一致后，可用原设备身份重新登记。已有配对会保留。</Text>}
          {canEnroll && button('重新登记本机', confirmEnrollment, false, true)}
        </View> : null}
        {enroll && <Text style={hint}>正在登记本机，请使用电脑上的同一账号。</Text>}
        {loading ? <Text style={hint}>正在连接…</Text> : session ? <>
          <Text style={heading}>等待 {session.label} 授权</Text>
          <Text style={hint}>请在浏览器完成登录，然后返回 Tether。我们会自动查找你的电脑。</Text>
          {button('再次打开浏览器', () => void Linking.openURL(session.scanUrl).catch(() => setError('无法打开浏览器')))}
          {button('取消授权并返回', () => { generation.current++; setSession(undefined); setEnroll(false); })}
        </> : !hosts ? <>
          <Text style={heading}>{useEmail ? '使用邮箱登录' : '选择登录平台'}</Text>
          <Text style={hint}>使用电脑端的同一账号，授权后返回 Tether。</Text>
          {!useEmail ? <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {providers.map(provider => (
                <View key={provider.id} style={{ flexBasis: '46%', flexGrow: 1 }}>
                  {button(provider.displayName, () => void authorize(provider))}
                </View>
              ))}
              <View style={{ flexBasis: '46%', flexGrow: 1 }}>
                {button('邮箱和密码', () => { setUseEmail(true); setCanEnroll(false); setError(''); })}
              </View>
            </View>
            {(!providers.length || error.includes('发起授权')) && button('重新获取平台', () => void listPlatforms())}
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
            <TouchableOpacity key={host.deviceId} accessibilityRole="radio"
              accessibilityState={{ checked: selected === host, disabled: !host.online || busy || loading }} disabled={!host.online || busy || loading} onPress={() => { select(host); setCode(''); }}
              style={{ padding: 14, minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 15, borderWidth: 1,
                backgroundColor: selected === host ? theme.accentSoft : theme.surfaceAlt,
                borderColor: selected === host ? theme.accent : theme.border }}>
              <DshIcon name={selected === host ? 'CheckCircle' : 'Terminal'} size={20} color={selected === host ? theme.accent : theme.textSecondary} />
              <Text style={{ flex: 1, color: host.online ? theme.text : theme.textSecondary, fontWeight: '600' }}>{host.name}</Text>
              <Text style={{ color: host.online ? theme.success : theme.textSecondary, fontSize: 13 }}>{host.online ? '在线' : '离线'}</Text>
            </TouchableOpacity>
          ))}
          {selected && <>
            {known ? <Text style={hint}>这条线路已保存，验证连通后即可使用。</Text> : <>
            <Text style={hint}>从电脑 /tether 读取 8 位码。若使用独立 Remote 插件，请先授权 DSH Tether。</Text>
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
