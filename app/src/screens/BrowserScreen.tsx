import React, { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';
import type { AppTheme } from '../theme.ts';

interface Props {
  theme: AppTheme;
  initialUrl?: string;
  onBack: () => void;
}

function normalizeUrl(input: string): string {
  const value = input.trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return value;
  return `https://${value}`;
}

export function BrowserScreen({ theme, initialUrl, onBack }: Props) {
  const startUrl = normalizeUrl(initialUrl || 'https://example.com');
  const [url, setUrl] = useState(startUrl);
  const [input, setInput] = useState(startUrl);
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState(0);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [error, setError] = useState('');
  const webRef = useRef<WebView>(null);

  const go = (raw: string) => {
    const next = normalizeUrl(raw);
    if (!next) return;
    setError('');
    setInput(next);
    setUrl(next);
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
        <TouchableOpacity onPress={onBack} style={{ paddingRight: 10 }}>
          <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '600' }}>‹ 返回</Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
          {title || '内置浏览器'}
        </Text>
      </View>

      <View style={[styles.bar, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
        <TouchableOpacity
          disabled={!canGoBack}
          onPress={() => webRef.current?.goBack()}
          style={styles.navBtn}
        >
          <Text style={{ color: canGoBack ? theme.accent : theme.textMuted, fontSize: 18 }}>‹</Text>
        </TouchableOpacity>
        <TouchableOpacity
          disabled={!canGoForward}
          onPress={() => webRef.current?.goForward()}
          style={styles.navBtn}
        >
          <Text style={{ color: canGoForward ? theme.accent : theme.textMuted, fontSize: 18 }}>›</Text>
        </TouchableOpacity>
        <TextInput
          style={[styles.input, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
          value={input}
          onChangeText={setInput}
          onSubmitEditing={() => go(input)}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          placeholder="输入网址或搜索词"
          placeholderTextColor={theme.textMuted}
          returnKeyType="go"
        />
        <TouchableOpacity
          onPress={() => webRef.current?.reload()}
          style={styles.navBtn}
        >
          <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>刷新</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => void Linking.openURL(url)}
          style={styles.navBtn}
        >
          <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>外部</Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={[styles.progressTrack, { backgroundColor: theme.surfaceAlt }]}>
          <View style={[styles.progressFill, { width: `${Math.max(6, Math.round(progress * 100))}%`, backgroundColor: theme.accent }]} />
        </View>
      ) : null}

      <View style={{ flex: 1 }}>
        <WebView
          ref={webRef}
          source={{ uri: url }}
          onLoadStart={() => {
            setLoading(true);
            setError('');
          }}
          onLoadEnd={() => setLoading(false)}
          onLoadProgress={({ nativeEvent }) => setProgress(nativeEvent.progress)}
          onNavigationStateChange={nav => {
            setCanGoBack(nav.canGoBack);
            setCanGoForward(nav.canGoForward);
            setTitle(nav.title || '');
            setUrl(nav.url);
            setInput(nav.url);
          }}
          onError={({ nativeEvent }) => {
            setLoading(false);
            setError(nativeEvent.description || '页面加载失败');
          }}
          onShouldStartLoadWithRequest={req => /^(https?|about|data):/i.test(req.url)}
          allowsBackForwardNavigationGestures
          setSupportMultipleWindows={false}
        />
        {error ? (
          <View style={[styles.errorOverlay, { backgroundColor: theme.bg }]}>
            <Text style={{ color: theme.danger, fontSize: 14, fontWeight: '700' }}>页面没有打开</Text>
            <Text style={{ color: theme.textMuted, fontSize: 12.5, marginTop: 6, textAlign: 'center' }}>
              {error}
            </Text>
            <TouchableOpacity
              style={[styles.retryBtn, { backgroundColor: theme.accent }]}
              onPress={() => {
                setError('');
                webRef.current?.reload();
              }}
            >
              <Text style={{ color: theme.accentText, fontSize: 13, fontWeight: '700' }}>重试</Text>
            </TouchableOpacity>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 16, fontWeight: '700', flex: 1 },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 8,
    gap: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  navBtn: { paddingHorizontal: 7, paddingVertical: 6, minWidth: 34, alignItems: 'center' },
  input: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 13,
  },
  progressTrack: { height: 2 },
  progressFill: { height: 2 },
  errorOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 30,
  },
  retryBtn: { marginTop: 14, borderRadius: 9, paddingHorizontal: 18, paddingVertical: 9 },
});
