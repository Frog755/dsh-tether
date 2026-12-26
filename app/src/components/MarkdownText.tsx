import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';
import * as Clipboard from 'expo-clipboard';
import type { AppTheme } from '../theme.ts';
import {
  parseMarkdownBlocksIncremental,
  type IncrementalMarkdownState,
  type MarkdownBlock,
} from '../utils/markdownParser.ts';
import { buildIsolatedPreviewDocument } from '../utils/safeRichContent.ts';
import { DshUiBlock, parseDshUiPayload } from './DshUiBlock.tsx';
import { DshSvgView } from './DshUiCharts.tsx';
import { renderInlineMarkdownNodes } from './MarkdownLite.tsx';
import { RichContentBoundary } from './RichContentBoundary.tsx';

interface Props {
  text: string;
  theme: AppTheme;
  textColor?: string;
  fontSize?: number;
  streaming?: boolean;
}

const DSH_UI_LANGS = new Set(['dsh-ui', 'ui', 'widget']);
const HTML_PREVIEW_LANGS = new Set(['html', 'htm', 'svg']);

function isDshUiFenceLang(rawLang: string): boolean {
  const cleaned = rawLang.trim().toLowerCase().replace(/[>;,.\s]+$/g, '');
  if (DSH_UI_LANGS.has(cleaned)) return true;
  return cleaned.split(/\s+/).some(part => DSH_UI_LANGS.has(part));
}

function isPureSvgBlock(lowerLang: string, content: string): boolean {
  if (lowerLang === 'svg') return true;
  return lowerLang !== 'html' && lowerLang !== 'htm' && /^\s*<svg[\s>]/i.test(content);
}

const CodeBlock = React.memo(function CodeBlock({
  lang,
  content,
  closed,
  theme,
}: {
  lang: string;
  content: string;
  closed: boolean;
  theme: AppTheme;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [forceSource, setForceSource] = useState(false);
  const [expandedPreview, setExpandedPreview] = useState(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const lowerLang = lang.trim().toLowerCase();
  const isDshUiLang = isDshUiFenceLang(lang);

  // Only attempt rich parsing once fence is closed so streaming code blocks never flicker or misparse.
  const dshUiItems = useMemo(() => {
    if (!closed) return null;
    if (isDshUiLang) return parseDshUiPayload(content);
    if (
      (!lowerLang || lowerLang === 'json') &&
      content.trim().startsWith('{') &&
      (content.includes('"items"') || content.includes('"type"'))
    ) {
      return parseDshUiPayload(content);
    }
    return null;
  }, [closed, content, isDshUiLang, lowerLang]);

  const isSvgPreview = !dshUiItems && closed && isPureSvgBlock(lowerLang, content);
  const isHtmlPreview =
    !dshUiItems &&
    !isSvgPreview &&
    closed &&
    (HTML_PREVIEW_LANGS.has(lowerLang) ||
      (!isDshUiLang && /^\s*<(?:div|section|table|!doctype html|html)[\s>]/i.test(content)));

  const isolatedHtml = useMemo(() => {
    if (!isHtmlPreview) return null;
    return buildIsolatedPreviewDocument(lang, content, {
      mode: theme.mode,
      surface: theme.surface,
      text: theme.text,
      accent: theme.accent,
      codeBg: theme.codeBg,
      border: theme.border,
    });
  }, [content, isHtmlPreview, lang, theme.accent, theme.border, theme.codeBg, theme.mode, theme.surface, theme.text]);

  const canHtmlPreview = Boolean(isHtmlPreview && isolatedHtml && !isolatedHtml.exceededBudget);
  const canPreview = Boolean(dshUiItems) || isSvgPreview || canHtmlPreview;
  const showPreview = canPreview && !forceSource;

  const handleCopy = async () => {
    // Character-for-character verbatim copy of the original fenced code block content.
    await Clipboard.setStringAsync(content);
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1500);
  };

  const previewBadgeLabel = dshUiItems
    ? lang || 'ui'
    : isSvgPreview
      ? 'svg · 静态'
      : canHtmlPreview
        ? isolatedHtml?.strippedUnsafe
          ? `${lang || 'html'} · 静态安全`
          : `${lang || 'html'} · 静态`
        : lang || 'code';

  return (
    <View style={[styles.codeWrap, { backgroundColor: theme.codeBg, borderColor: theme.codeBorder }]}>
      <View style={[styles.codeHeader, { borderBottomColor: theme.codeBorder }]}>
        <Text
          style={{ color: theme.textMuted, fontSize: 12, fontFamily: 'monospace', flexShrink: 1 }}
          numberOfLines={1}
        >
          {previewBadgeLabel}
        </Text>
        <View style={styles.codeHeaderActions}>
          {canPreview ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={showPreview ? '查看源码' : '查看静态预览'}
              onPress={() => setForceSource(v => !v)}
              style={({ pressed }) => [styles.codeActionBtn, { opacity: pressed ? 0.65 : 1 }]}
            >
              <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '600' }}>
                {showPreview ? '源码' : '预览'}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copied ? '已复制代码' : '复制代码'}
            onPress={() => void handleCopy()}
            style={({ pressed }) => [styles.codeActionBtn, { opacity: pressed ? 0.65 : 1 }]}
          >
            <Text style={{ color: copied ? theme.success : theme.accent, fontSize: 12, fontWeight: '600' }}>
              {copied ? '已复制' : '复制'}
            </Text>
          </Pressable>
        </View>
      </View>

      {dshUiItems && showPreview ? (
        <RichContentBoundary theme={theme} fallbackTitle="界面卡片渲染失败" onShowSource={() => setForceSource(true)}>
          <DshUiBlock items={dshUiItems} theme={theme} />
        </RichContentBoundary>
      ) : isSvgPreview && showPreview ? (
        <RichContentBoundary theme={theme} fallbackTitle="SVG 预览渲染失败" onShowSource={() => setForceSource(true)}>
          <DshSvgView node={{ svg: content }} theme={theme} />
        </RichContentBoundary>
      ) : canHtmlPreview && isolatedHtml && showPreview ? (
        <RichContentBoundary theme={theme} fallbackTitle="静态 HTML 预览失败" onShowSource={() => setForceSource(true)}>
          <View style={{ backgroundColor: theme.surface }}>
            <View style={{ height: expandedPreview ? 420 : 220, backgroundColor: theme.surface }}>
              <WebView
                source={{ html: isolatedHtml.html, baseUrl: 'about:blank' }}
                originWhitelist={['about:blank']}
                javaScriptEnabled={false}
                domStorageEnabled={false}
                allowFileAccess={false}
                allowFileAccessFromFileURLs={false}
                allowUniversalAccessFromFileURLs={false}
                mixedContentMode="never"
                thirdPartyCookiesEnabled={false}
                sharedCookiesEnabled={false}
                setSupportMultipleWindows={false}
                onShouldStartLoadWithRequest={req => req.url === 'about:blank' || req.url.startsWith('about:blank')}
                nestedScrollEnabled
                scrollEnabled
                showsVerticalScrollIndicator
                style={{ backgroundColor: 'transparent', flex: 1 }}
              />
            </View>
            <View style={[styles.previewFooter, { borderTopColor: theme.divider, backgroundColor: theme.surfaceAlt }]}>
              <Text style={{ color: theme.textMuted, fontSize: 12, flex: 1 }} numberOfLines={1}>
                {isolatedHtml.strippedUnsafe ? '静态安全模式（已移除脚本与外链）' : '静态隔离预览（已禁用脚本）'}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={expandedPreview ? '缩小预览高度' : '展开预览高度'}
                accessibilityState={{ expanded: expandedPreview }}
                onPress={() => setExpandedPreview(v => !v)}
                style={({ pressed }) => [styles.codeActionBtn, { opacity: pressed ? 0.65 : 1 }]}
              >
                <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '600' }}>
                  {expandedPreview ? '收起高度' : '展开高度'}
                </Text>
              </Pressable>
            </View>
          </View>
        </RichContentBoundary>
      ) : (
        <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false}>
          <Text selectable={Platform.OS !== 'android'} style={[styles.codeBody, { color: theme.text }]}>
            {content}
          </Text>
        </ScrollView>
      )}
    </View>
  );
});

const MarkdownBlockView = React.memo(function MarkdownBlockView({
  block,
  index,
  theme,
  color,
  fontSize,
  lineHeight,
}: {
  block: MarkdownBlock;
  index: number;
  theme: AppTheme;
  color: string;
  fontSize: number;
  lineHeight: number;
}) {
  if (block.type === 'code') {
    return <CodeBlock lang={block.lang} content={block.content} closed={block.closed} theme={theme} />;
  }
  if (block.type === 'hr') {
    return <View style={[styles.hr, { backgroundColor: theme.border }]} />;
  }
  if (block.type === 'heading') {
    const scale = block.level === 1 ? 1.28 : block.level === 2 ? 1.16 : block.level === 3 ? 1.08 : 1.0;
    const hSize = Math.round(fontSize * scale);
    return (
      <Text
        accessibilityRole="header"
        selectable={Platform.OS !== 'android'}
        style={{
          color,
          fontSize: hSize,
          fontWeight: '700',
          lineHeight: Math.round(hSize * 1.38),
          marginTop: index === 0 ? 0 : 10,
          marginBottom: 4,
        }}
      >
        {renderInlineMarkdownNodes(block.content, theme, color, hSize, `h-${index}`)}
      </Text>
    );
  }
  if (block.type === 'quote') {
    return (
      <View
        style={[styles.quote, { borderLeftColor: theme.accent, backgroundColor: theme.accentSoft }]}
      >
        <Text selectable={Platform.OS !== 'android'} style={{ color: theme.textSecondary, fontSize, lineHeight }}>
          {renderInlineMarkdownNodes(block.content, theme, theme.textSecondary, fontSize, `q-${index}`)}
        </Text>
      </View>
    );
  }
  if (block.type === 'list') {
    return (
      <View style={styles.list}>
        {block.items.map((item, itemIdx) => (
          <View key={itemIdx} style={styles.listItem}>
            <Text style={{ color: theme.accent, fontSize, lineHeight, width: 22 }}>
              {block.ordered ? `${itemIdx + 1}.` : '•'}
            </Text>
            <Text selectable={Platform.OS !== 'android'} style={{ flex: 1, color, fontSize, lineHeight }}>
              {renderInlineMarkdownNodes(item, theme, color, fontSize, `l-${index}-${itemIdx}`)}
            </Text>
          </View>
        ))}
      </View>
    );
  }
  if (block.type === 'table') {
    return (
      <ScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator
        style={[styles.tableWrap, { borderColor: theme.border }]}
      >
        <View>
          <View style={[styles.tableRow, { backgroundColor: theme.surfaceAlt, borderBottomColor: theme.border }]}>
            {block.headers.map((h, ci) => (
              <Text key={ci} style={[styles.tableCell, styles.tableHeaderText, { color }]}>
                {renderInlineMarkdownNodes(h, theme, color, 13, `th-${index}-${ci}`)}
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
                  {renderInlineMarkdownNodes(cell, theme, theme.textSecondary, 13, `td-${index}-${ri}-${ci}`)}
                </Text>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    );
  }
  return (
    <Text selectable={Platform.OS !== 'android'} style={{ color, fontSize, lineHeight, marginVertical: 2 }}>
      {renderInlineMarkdownNodes(block.content, theme, color, fontSize, `p-${index}`)}
    </Text>
  );
});

export const MarkdownText = React.memo(function MarkdownText({
  text,
  theme,
  textColor,
  fontSize = 16,
  streaming = false,
}: Props) {
  const color = textColor ?? theme.text;
  const lineHeight = Math.round(fontSize * 1.56);
  const parseStateRef = useRef<IncrementalMarkdownState | null>(null);

  const blocks = useMemo(() => {
    const nextState = parseMarkdownBlocksIncremental(parseStateRef.current, text);
    parseStateRef.current = nextState;
    return nextState.blocks;
  }, [text]);

  return (
    <View style={styles.container}>
      {blocks.map((block, idx) => (
        <MarkdownBlockView
          key={`${block.type}-${block.startOffset}`}
          block={block}
          index={idx}
          theme={theme}
          color={color}
          fontSize={fontSize}
          lineHeight={lineHeight}
        />
      ))}
      {streaming ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.streamingCursorRow}
        >
          <View
            style={[
              styles.streamingCursor,
              {
                height: Math.max(14, Math.round(fontSize * 0.92)),
                backgroundColor: theme.accent,
              },
            ]}
          />
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  container: { gap: 4 },
  codeWrap: { borderWidth: 1, borderRadius: 12, overflow: 'hidden', marginVertical: 6 },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 12,
    paddingRight: 4,
    minHeight: 48,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  codeActionBtn: {
    minWidth: 48,
    minHeight: 48,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  codeBody: {
    fontFamily: 'monospace',
    fontSize: 13,
    lineHeight: 20,
    padding: 12,
  },
  previewFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 12,
    paddingRight: 4,
    minHeight: 48,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  hr: { height: StyleSheet.hairlineWidth, marginVertical: 8 },
  quote: {
    borderLeftWidth: 3,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
    marginVertical: 4,
  },
  list: { gap: 4, marginVertical: 2 },
  listItem: { flexDirection: 'row', alignItems: 'flex-start' },
  tableWrap: { borderWidth: 1, borderRadius: 10, marginVertical: 6 },
  tableRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tableCell: { paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, lineHeight: 19, minWidth: 88, maxWidth: 240 },
  tableHeaderText: { fontWeight: '700' },
  streamingCursorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 2,
  },
  streamingCursor: {
    width: 7,
    borderRadius: 2,
    opacity: 0.85,
  },
});
