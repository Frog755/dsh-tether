import React, { useMemo } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type { AppTheme } from '../theme.ts';
import { parseMarkdownBlocks, tokenizeInlineMarkdown } from '../utils/markdownParser.ts';

interface MarkdownLiteProps {
  text: string;
  theme: AppTheme;
  textColor?: string;
  fontSize?: number;
}

export function renderInlineMarkdownNodes(
  text: string,
  theme: AppTheme,
  baseColor: string,
  fontSize: number,
  keyPrefix: string,
): React.ReactNode[] {
  const tokens = tokenizeInlineMarkdown(text);
  return tokens.map((tok, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (tok.type) {
      case 'text':
        return tok.value;
      case 'code':
        return (
          <Text
            key={key}
            style={{
              fontFamily: 'monospace',
              fontSize: Math.max(12, fontSize - 1),
              backgroundColor: theme.codeBg,
              color: theme.accent,
            }}
          >
            {` ${tok.value} `}
          </Text>
        );
      case 'bold':
        return (
          <Text key={key} style={{ fontWeight: '700', color: baseColor }}>
            {tok.value}
          </Text>
        );
      case 'italic':
        return (
          <Text key={key} style={{ fontStyle: 'italic', color: baseColor }}>
            {tok.value}
          </Text>
        );
      case 'strike':
        return (
          <Text key={key} style={{ textDecorationLine: 'line-through', color: theme.textMuted }}>
            {tok.value}
          </Text>
        );
      case 'link':
        return (
          <Text
            key={key}
            accessibilityRole="link"
            style={{
              color: theme.accent,
              textDecorationLine: tok.isSafeWebUrl ? 'underline' : 'none',
              fontWeight: '500',
            }}
            onPress={() => {
              if (tok.isSafeWebUrl) {
                void Linking.openURL(tok.target).catch(() => {});
              } else {
                void Clipboard.setStringAsync(tok.target);
              }
            }}
          >
            {tok.label}
          </Text>
        );
    }
  });
}

/**
 * Controlled static Markdown renderer for embedded `dsh-ui` `markdown` nodes.
 * Supports headings, paragraphs, lists, blockquotes, tables, and plain code blocks without
 * recursive DSH-UI or WebView nesting.
 */
export const MarkdownLite = React.memo(function MarkdownLite({
  text,
  theme,
  textColor,
  fontSize = 14,
}: MarkdownLiteProps) {
  const color = textColor ?? theme.text;
  const lineHeight = Math.round(fontSize * 1.5);
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);

  return (
    <View style={styles.container}>
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return (
            <ScrollView
              key={idx}
              horizontal
              nestedScrollEnabled
              showsHorizontalScrollIndicator={false}
              style={[styles.codeBox, { backgroundColor: theme.codeBg, borderColor: theme.codeBorder }]}
            >
              <Text selectable={Platform.OS !== 'android'} style={[styles.codeText, { color: theme.text }]}>
                {block.content}
              </Text>
            </ScrollView>
          );
        }
        if (block.type === 'hr') {
          return <View key={idx} style={[styles.hr, { backgroundColor: theme.divider }]} />;
        }
        if (block.type === 'heading') {
          const scale = block.level === 1 ? 1.24 : block.level === 2 ? 1.14 : 1.06;
          const hSize = Math.round(fontSize * scale);
          return (
            <Text
              key={idx}
              accessibilityRole="header"
              selectable={Platform.OS !== 'android'}
              style={{
                color,
                fontSize: hSize,
                fontWeight: '700',
                lineHeight: Math.round(hSize * 1.38),
                marginTop: idx === 0 ? 0 : 6,
                marginBottom: 2,
              }}
            >
              {renderInlineMarkdownNodes(block.content, theme, color, hSize, `ml-h-${idx}`)}
            </Text>
          );
        }
        if (block.type === 'quote') {
          return (
            <View
              key={idx}
              style={[styles.quote, { borderLeftColor: theme.accent, backgroundColor: theme.accentSoft }]}
            >
              <Text selectable={Platform.OS !== 'android'} style={{ color: theme.textSecondary, fontSize, lineHeight }}>
                {renderInlineMarkdownNodes(block.content, theme, theme.textSecondary, fontSize, `ml-q-${idx}`)}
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
                  <Text selectable={Platform.OS !== 'android'} style={{ flex: 1, color, fontSize, lineHeight }}>
                    {renderInlineMarkdownNodes(item, theme, color, fontSize, `ml-l-${idx}-${itemIdx}`)}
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
              nestedScrollEnabled
              showsHorizontalScrollIndicator
              style={[styles.tableWrap, { borderColor: theme.border }]}
            >
              <View>
                <View style={[styles.tableRow, { backgroundColor: theme.surfaceAlt, borderBottomColor: theme.border }]}>
                  {block.headers.map((h, ci) => (
                    <Text key={ci} style={[styles.tableCell, styles.tableHeaderText, { color }]}>
                      {renderInlineMarkdownNodes(h, theme, color, 13, `ml-th-${idx}-${ci}`)}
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
                        {renderInlineMarkdownNodes(cell, theme, theme.textSecondary, 13, `ml-td-${idx}-${ri}-${ci}`)}
                      </Text>
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>
          );
        }
        return (
          <Text key={idx} selectable={Platform.OS !== 'android'} style={{ color, fontSize, lineHeight }}>
            {renderInlineMarkdownNodes(block.content, theme, color, fontSize, `ml-p-${idx}`)}
          </Text>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  container: { gap: 4 },
  codeBox: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    marginVertical: 3,
  },
  codeText: {
    fontFamily: 'monospace',
    fontSize: 13,
    lineHeight: 20,
    padding: 10,
  },
  hr: { height: StyleSheet.hairlineWidth, marginVertical: 6 },
  quote: {
    borderLeftWidth: 3,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
    marginVertical: 2,
  },
  list: { gap: 3 },
  listItem: { flexDirection: 'row', alignItems: 'flex-start' },
  tableWrap: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, marginVertical: 4 },
  tableRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tableCell: { paddingHorizontal: 10, paddingVertical: 6, fontSize: 13, minWidth: 84, maxWidth: 220 },
  tableHeaderText: { fontWeight: '700' },
});
