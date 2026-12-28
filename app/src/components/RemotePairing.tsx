import React, { useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import type { AppTheme } from '../theme.ts';
import { remoteHosts, type RemoteHost } from '../services/remote.ts';

interface Props {
  theme: AppTheme;
  busy: boolean;
  pair: (host: RemoteHost, code: string) => void;
}

export function RemotePairing({ theme, busy, pair }: Props) {
  const [open, setOpen] = useState(false);
  const [hosts, setHosts] = useState<RemoteHost[] | null>(null);
  const [selected, select] = useState<RemoteHost>();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const refresh = async (login = false) => {
    setLoading(true);
    setError('');
    select(undefined);
    setCode('');
    setPassword('');
    try {
      const rows = await remoteHosts(login ? { email: email.trim(), password } : undefined);
      setHosts(rows);
      if (rows?.length === 1 && rows[0].online) select(rows[0]);
    } catch (err) {
      setError(err instanceof Error && err.message.startsWith('DSH Remote') ? err.message : '连接失败，请检查网络或重新登录');
    } finally { setLoading(false); }
  };

  const field = { color: theme.text, backgroundColor: theme.bg, paddingHorizontal: 12, height: 46, borderRadius: 10 };
  const button = (label: string, action: () => void, disabled = false, primary = false) => (
    <TouchableOpacity accessibilityRole="button" disabled={disabled || busy || loading} onPress={action}
      style={{ padding: 12, borderRadius: 12, backgroundColor: primary ? theme.accent : theme.surface,
        opacity: disabled || busy || loading ? 0.55 : 1 }}>
      <Text style={{ textAlign: 'center', color: primary ? theme.accentText : theme.accent, fontWeight: '600' }}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <View style={{ borderWidth: 1, borderColor: theme.border, borderRadius: 16, padding: 4, gap: 8, backgroundColor: theme.surface }}>
      {button(loading ? '正在连接…' : open ? '收起 DSH Remote' : '使用 DSH Remote 中继', () => {
        setOpen(!open);
        setPassword('');
        if (!open) void refresh();
      })}
      {open && <View style={{ paddingHorizontal: 10, paddingBottom: 10, gap: 10 }}>
        <Text style={{ color: theme.textSecondary, lineHeight: 20 }}>
          请先在电脑的 DSH Tether 控制台启用中继。两端使用同一个 dsh.r2049.cn 账号，每端各占一个设备名额。
        </Text>
        {error ? <Text style={{ color: theme.danger }}>{error}</Text> : null}
        {!hosts ? <>
          <TextInput style={field} placeholder="DSH Remote 邮箱" placeholderTextColor={theme.textSecondary}
            autoCapitalize="none" keyboardType="email-address" autoCorrect={false} value={email} onChangeText={setEmail} />
          <TextInput style={field} placeholder="账号密码" placeholderTextColor={theme.textSecondary}
            secureTextEntry value={password} onChangeText={setPassword} />
          {button('登录并查找电脑', () => void refresh(true), !email.trim() || !password, true)}
        </> : <>
          {!hosts.length && <Text style={{ color: theme.textSecondary }}>尚未发现电脑</Text>}
          {hosts.map(host => (
            <TouchableOpacity key={host.deviceId} disabled={!host.online || busy} onPress={() => { select(host); setCode(''); }}
              style={{ padding: 12, borderRadius: 10, borderWidth: 1,
                borderColor: selected === host ? theme.accent : theme.border }}>
              <Text style={{ color: host.online ? theme.text : theme.textSecondary }}>{host.name} · {host.online ? '在线' : '离线'}</Text>
            </TouchableOpacity>
          ))}
          {selected && <>
            <TextInput style={field} placeholder="Tether 8 位配对码" placeholderTextColor={theme.textSecondary}
              keyboardType="number-pad" maxLength={8} value={code} onChangeText={v => setCode(v.replace(/\D/g, ''))} />
            {button('通过中继配对', () => pair(selected, code), code.length !== 8, true)}
          </>}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            {button('刷新列表', () => void refresh())}
            {button('重新登录', () => setHosts(null))}
          </View>
        </>}
      </View>}
    </View>
  );
}
