import React, { useMemo, useState } from 'react';
import {
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';
import * as Clipboard from 'expo-clipboard';
import type { AppTheme } from '../theme.ts';
import { DshUiBlock, parseDshUiPayload } from './DshUiBlock.tsx';

interface Props {
  text: string;
  theme: AppTheme;
  textColor?: string;
  fontSize?: number;
}

type Block =
  | { type: 'code'; lang: string; content: string }
  | { type: 'heading'; level: number; content: string }
  | { type: 'quote'; content: string }
  | { type: 'hr' }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'paragraph'; content: string };

function parseBlocks(src: string): Block[] {
  const cleaned = src
    .replace(/\r\n/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:details|summary)[^>]*>/gi, '\n');
  const lines = cleaned.split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = /^```([^\s`]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1] || '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', lang, content: codeLines.join('\n') });
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Heading
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, content: heading[2].trim() });
      i++;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'quote', content: qLines.join('\n') });
      continue;
    }

    // Pipe table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])
    ) {
      const splitRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map(cell => cell.trim());
      const headers = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i++;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    // Paragraph
    const pLines: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,6}\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*([-*_])\1{2,}\s*$/.test(lines[i])
    ) {
      pLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'paragraph', content: pLines.join('\n') });
  }

  return blocks;
}

function renderInline(
  text: string,
  theme: AppTheme,
  baseColor: string,
  fontSize: number,
  keyPrefix: string,
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|\[[^\]]+\]\([^)\s]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (token.startsWith('`')) {
      nodes.push(
        <Text
          key={key}
          style={{
            fontFamily: 'monospace',
            fontSize: Math.max(11, fontSize - 1),
            backgroundColor: theme.codeBg,
            color: theme.accent,
          }}
        >
          {` ${token.slice(1, -1)} `}
        </Text>,
      );
    } else if (token.startsWith('**') || token.startsWith('__')) {
      nodes.push(
        <Text key={key} style={{ fontWeight: '700', color: baseColor }}>
          {token.slice(2, -2)}
        </Text>,
      );
    } else if (token.startsWith('*')) {
      nodes.push(
        <Text key={key} style={{ fontStyle: 'italic', color: baseColor }}>
          {token.slice(1, -1)}
        </Text>,
      );
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      if (linkMatch) {
        const [, label, target] = linkMatch;
        const isWebUrl = /^https?:\/\//i.test(target);
        nodes.push(
          <Text
            key={key}
            style={{ color: theme.accent, textDecorationLine: isWebUrl ? 'underline' : 'none', fontWeight: '500' }}
            onPress={() => {
              if (isWebUrl) {
                void Linking.openURL(target).catch(() => {});
              } else {
                void Clipboard.setStringAsync(target);
              }
            }}
          >
            {label}
          </Text>,
        );
      } else {
        nodes.push(token);
      }
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

const DSH_UI_LANGS = new Set(['dsh-ui', 'ui', 'widget']);
const HTML_PREVIEW_LANGS = new Set(['html', 'htm', 'svg']);

function buildPreviewHtml(lang: string, content: string, theme: AppTheme): string {
  const lower = lang.toLowerCase();
  const isSvg = lower === 'svg' || (/^\s*<svg[\s>]/i.test(content) && lower !== 'html');
  const body = isSvg
    ? `<div style="display:flex;justify-content:center;align-items:center;padding:8px;">${content}</div>`
    : content;
  return `<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"/><style>
    :root{color-scheme:${theme.mode};}
    html,body{margin:0;padding:8px;background:${theme.surface};color:${theme.text};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.5;overflow-x:auto;}
    svg{max-width:100%;height:auto;}
    table{border-collapse:collapse;width:100%;}
    th,td{border:1px solid rgba(128,128,128,0.28);padding:6px 8px;text-align:left;}
    button{background:${theme.accent};color:#fff;border:none;border-radius:8px;padding:6px 12px;font-size:13px;}
    pre,code{background:${theme.codeBg};border-radius:6px;}
    pre{padding:8px;overflow:auto;}
  </style></head><body>${body}<script>
    const post=()=>{try{const h=Math.max(document.documentElement.scrollHeight,document.body.scrollHeight,48);window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(String(Math.min(h+12,560)));}catch(e){}};
    window.addEventListener('load',post);setTimeout(post,80);setTimeout(post,350);
  </script></body></html>`;
}

const CodeBlock = React.memo(function CodeBlock({
  lang,
  content,
  theme,
}: {
  lang: string;
  content: string;
  theme: AppTheme;
}) {
  const [copied, setCopied] = useState(false);
  const lowerLang = lang.toLowerCase();
  const dshUiItems = useMemo(() => {
    if (DSH_UI_LANGS.has(lowerLang)) return parseDshUiPayload(content);
    if ((!lowerLang || lowerLang === 'json') && content.trim().startsWith('{') && content.includes('"items"')) {
      return parseDshUiPayload(content);
    }
    return null;
  }, [content, lowerLang]);
  const isHtmlPreview =
    !dshUiItems &&
    (HTML_PREVIEW_LANGS.has(lowerLang) ||
      (!DSH_UI_LANGS.has(lowerLang) && /^\s*<(?:svg|div|section|table|!doctype html|html)[\s>]/i.test(content)));
  const canPreview = Boolean(dshUiItems) || isHtmlPreview;
  const [forceSource, setForceSource] = useState(false);
  const showPreview = canPreview && !forceSource;
  const [webHeight, setWebHeight] = useState(140);

  const previewHtml = useMemo(
    () => (isHtmlPreview ? buildPreviewHtml(lang, content, theme) : ''),
    [content, isHtmlPreview, lang, theme],
  );

  const handleCopy = async () => {
    await Clipboard.setStringAsync(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <View style={[styles.codeWrap, { backgroundColor: theme.codeBg, borderColor: theme.codeBorder }]}>
      <View style={[styles.codeHeader, { borderBottomColor: theme.codeBorder }]}>
        <Text style={{ color: theme.textMuted, fontSize: 11, fontFamily: 'monospace' }}>
          {lang || (canPreview ? 'ui' : 'code')}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          {canPreview ? (
            <TouchableOpacity onPress={() => setForceSource(v => !v)} hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }}>
              <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '600' }}>
                {showPreview ? '源码' : '预览'}
              </Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity onPress={() => void handleCopy()} hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }}>
            <Text style={{ color: copied ? theme.success : theme.accent, fontSize: 11, fontWeight: '600' }}>
              {copied ? '已复制' : '复制'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
      {dshUiItems && showPreview ? (
        <DshUiBlock items={dshUiItems} theme={theme} />
      ) : isHtmlPreview && showPreview ? (
        <View style={{ height: webHeight, backgroundColor: theme.surface }}>
          <WebView
            source={{ html: previewHtml }}
            originWhitelist={['*']}
            javaScriptEnabled
            scrollEnabled={webHeight >= 550}
            showsVerticalScrollIndicator={false}
            onMessage={e => {
              const parsed = Number(e.nativeEvent.data);
              if (Number.isFinite(parsed) && parsed >= 48) {
                setWebHeight(Math.round(Math.min(parsed, 560)));
              }
            }}
            style={{ backgroundColor: 'transparent', flex: 1 }}
          />
        </View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <Text selectable style={[styles.codeBody, { color: theme.text }]}>
            {content}
          </Text>
        </ScrollView>
      )}
    </View>
  );
});

export const MarkdownText = React.memo(function MarkdownText({ text, theme, textColor, fontSize = 15 }: Props) {
  const color = textColor ?? theme.text;
  const lineHeight = Math.round(fontSize * 1.5);
  const blocks = useMemo(() => parseBlocks(text), [text]);

  return (
    <View style={styles.container}>
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return <CodeBlock key={idx} lang={block.lang} content={block.content} theme={theme} />;
        }
        if (block.type === 'hr') {
          return <View key={idx} style={[styles.hr, { backgroundColor: theme.border }]} />;
        }
        if (block.type === 'heading') {
          const scale = block.level === 1 ? 1.3 : block.level === 2 ? 1.18 : block.level === 3 ? 1.08 : 1.0;
          return (
            <Text
              key={idx}
              selectable
              style={{
                color,
                fontSize: Math.round(fontSize * scale),
                fontWeight: '700',
                lineHeight: Math.round(fontSize * scale * 1.35),
                marginTop: idx === 0 ? 0 : 8,
                marginBottom: 4,
              }}
            >
              {renderInline(block.content, theme, color, Math.round(fontSize * scale), `h-${idx}`)}
            </Text>
          );
        }
        if (block.type === 'quote') {
          return (
            <View
              key={idx}
              style={[styles.quote, { borderLeftColor: theme.accent, backgroundColor: theme.accentSoft }]}
            >
              <Text selectable style={{ color: theme.textSecondary, fontSize, lineHeight }}>
                {renderInline(block.content, theme, theme.textSecondary, fontSize, `q-${idx}`)}
              </Text>
            </View>
          );
        }
        if (block.type === 'list') {
          return (
            <View key={idx} style={styles.list}>
              {block.items.map((item, itemIdx) => (
                <View key={itemIdx} style={styles.listItem}>
                  <Text style={{ color: theme.accent, fontSize, lineHeight, width: 20 }}>
                    {block.ordered ? `${itemIdx + 1}.` : '•'}
                  </Text>
                  <Text selectable style={{ flex: 1, color, fontSize, lineHeight }}>
                    {renderInline(item, theme, color, fontSize, `l-${idx}-${itemIdx}`)}
                  </Text>
                </View>
              ))}
            </View>
          );
        }
        if (block.type === 'table') {
          return (
            <ScrollView
              key={idx}
              horizontal
              showsHorizontalScrollIndicator
              style={[styles.tableWrap, { borderColor: theme.border }]}
            >
              <View>
                <View style={[styles.tableRow, { backgroundColor: theme.surfaceAlt, borderBottomColor: theme.border }]}>
                  {block.headers.map((h, ci) => (
                    <Text key={ci} style={[styles.tableCell, styles.tableHeaderText, { color }]}>
                      {h}
                    </Text>
                  ))}
                </View>
                {block.rows.map((row, ri) => (
                  <View
                    key={ri}
                    style={[
                      styles.tableRow,
                      { borderBottomColor: ri === block.rows.length - 1 ? 'transparent' : theme.divider },
                    ]}
                  >
                    {row.map((cell, ci) => (
                      <Text key={ci} style={[styles.tableCell, { color: theme.textSecondary }]}>
                        {cell}
                      </Text>
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>
          );
        }
        return (
          <Text key={idx} selectable style={{ color, fontSize, lineHeight, marginVertical: 2 }}>
            {renderInline(block.content, theme, color, fontSize, `p-${idx}`)}
          </Text>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  container: { gap: 4 },
  codeWrap: { borderWidth: 1, borderRadius: 10, overflow: 'hidden', marginVertical: 6 },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeBody: {
    fontFamily: 'monospace',
    fontSize: 12.5,
    lineHeight: 19,
    padding: 10,
  },
  hr: { height: StyleSheet.hairlineWidth, marginVertical: 8 },
  quote: {
    borderLeftWidth: 3,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
    marginVertical: 4,
  },
  list: { gap: 3, marginVertical: 2 },
  listItem: { flexDirection: 'row', alignItems: 'flex-start' },
  tableWrap: { borderWidth: 1, borderRadius: 8, marginVertical: 6 },
  tableRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tableCell: { paddingHorizontal: 10, paddingVertical: 6, fontSize: 13, minWidth: 88, maxWidth: 220 },
  tableHeaderText: { fontWeight: '700' },
});
