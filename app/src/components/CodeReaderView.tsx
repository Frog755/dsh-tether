import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dimensions,
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import {
  applySearchHighlights,
  findCodeMatches,
  getSyntaxPalette,
  highlightCodeLines,
  type CodeToken,
  type SyntaxPalette,
} from '../core/codeHighlight.ts';
import { classifyFileEntry, formatFileSize } from '../core/fileUtils.ts';
import { pathBasename } from '../core/sync.ts';
import { AIHUB_LAYOUT, type AppTheme } from '../theme.ts';
import type { SheetAction } from './ActionSheet.tsx';
import { AnchoredMenu, type OverlayHandle } from './AnchoredMenu.tsx';
import { DshIcon } from './DshIcon.tsx';
import { WrapTextIcon } from './FileTypeIcon.tsx';

export interface CodeViewerPayload {
  relativePath: string;
  content: string;
  size: number;
}

interface Props {
  theme: AppTheme;
  file: CodeViewerPayload;
  onClose: () => void;
  onOpenTerminal?: () => void;
  onToast: (message: string) => void;
}

interface CodeLineItem {
  index: number;
  tokens: CodeToken[];
}

interface LineRowProps {
  item: CodeLineItem;
  gutterWidth: number;
  fontSize: number;
  lineHeight: number;
  softWrap: boolean;
  palette: SyntaxPalette;
  theme: AppTheme;
  lineMatches?: Array<{ start: number; end: number; globalIndex: number }>;
  activeMatchIndex: number;
}

const CodeLineRow = React.memo(function CodeLineRow({
  item,
  gutterWidth,
  fontSize,
  lineHeight,
  softWrap,
  palette,
  theme,
  lineMatches,
  activeMatchIndex,
}: LineRowProps) {
  const hasActiveMatch =
    lineMatches !== undefined && lineMatches.some(m => m.globalIndex === activeMatchIndex);
  const segments = useMemo(
    () => (lineMatches && lineMatches.length > 0 ? applySearchHighlights(item.tokens, lineMatches) : null),
    [item.tokens, lineMatches],
  );

  return (
    <View
      style={[
        styles.codeRow,
        hasActiveMatch && {
          backgroundColor: theme.mode === 'dark' ? 'rgba(245, 158, 11, 0.08)' : 'rgba(245, 158, 11, 0.10)',
        },
      ]}
    >
      <View
        style={[
          styles.gutter,
          {
            width: gutterWidth,
            borderRightColor: theme.divider,
            backgroundColor: hasActiveMatch
              ? theme.mode === 'dark'
                ? 'rgba(245, 158, 11, 0.12)'
                : 'rgba(245, 158, 11, 0.14)'
              : theme.surface,
          },
        ]}
      >
        <Text
          style={[
            styles.lineNum,
            {
              color: hasActiveMatch ? theme.warning : theme.textMuted,
              fontSize: Math.max(10.5, fontSize - 1),
              lineHeight,
            },
          ]}
        >
          {item.index + 1}
        </Text>
      </View>
      <Text
        selectable
        style={[
          styles.codeText,
          {
            fontSize,
            lineHeight,
            color: palette.plain,
            flex: softWrap ? 1 : undefined,
          },
        ]}
      >
        {segments
          ? segments.map((seg, idx) => {
              const isActive = seg.matchIndex !== null && seg.matchIndex === activeMatchIndex;
              const isMatch = seg.matchIndex !== null;
              return (
                <Text
                  key={idx}
                  style={{
                    color: isActive ? palette.activeMatchText : palette[seg.kind],
                    backgroundColor: isActive
                      ? palette.activeMatchBg
                      : isMatch
                        ? palette.matchBg
                        : undefined,
                    fontWeight: isActive ? '700' : undefined,
                  }}
                >
                  {seg.text}
                </Text>
              );
            })
          : item.tokens.map((tok, idx) => (
              <Text key={idx} style={{ color: palette[tok.kind] }}>
                {tok.text}
              </Text>
            ))}
      </Text>
    </View>
  );
});

/**
 * In-tree, zero-Modal syntax-highlighted code reader with virtualized FlatList,
 * line-number gutter, Soft Wrap toggle, font size control, and live in-file search.
 */
export const CodeReaderView = React.memo(function CodeReaderView({
  theme,
  file,
  onClose,
  onOpenTerminal,
  onToast,
}: Props) {
  const insets = useSafeAreaInsets();
  const [softWrap, setSoftWrap] = useState(true);
  const [fontSize, setFontSize] = useState(12.5);
  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  const flatListRef = useRef<FlatList<CodeLineItem>>(null);
  const menuRef = useRef<OverlayHandle>(null);
  const enter = useSharedValue(0);

  useEffect(() => {
    enter.value = withTiming(1, { duration: 190, easing: Easing.out(Easing.cubic) });
  }, [enter]);

  const containerAnimStyle = useAnimatedStyle(() => ({
    opacity: enter.value,
    transform: [{ translateX: interpolate(enter.value, [0, 1], [18, 0]) }],
  }));

  const fileName = useMemo(() => pathBasename(file.relativePath), [file.relativePath]);
  const classification = useMemo(
    () => classifyFileEntry({ name: fileName, kind: 'file' }),
    [fileName],
  );
  const palette = useMemo(() => getSyntaxPalette(theme.mode), [theme.mode]);

  const rawLines = useMemo(() => file.content.split('\n'), [file.content]);
  const highlightedItems = useMemo<CodeLineItem[]>(() => {
    const tokenized = highlightCodeLines(file.content, classification.language);
    return tokenized.map((tokens, index) => ({ index, tokens }));
  }, [classification.language, file.content]);

  const maxLineChars = useMemo(() => {
    let max = 0;
    for (const line of rawLines) {
      if (line.length > max) max = line.length;
    }
    return max;
  }, [rawLines]);

  const matches = useMemo(
    () => (showFind && findQuery.trim() ? findCodeMatches(rawLines, findQuery) : []),
    [findQuery, rawLines, showFind],
  );

  const matchesByLine = useMemo(() => {
    const map = new Map<number, Array<{ start: number; end: number; globalIndex: number }>>();
    matches.forEach((m, globalIndex) => {
      const arr = map.get(m.lineIndex);
      if (arr) arr.push({ start: m.start, end: m.end, globalIndex });
      else map.set(m.lineIndex, [{ start: m.start, end: m.end, globalIndex }]);
    });
    return map;
  }, [matches]);

  useEffect(() => {
    setActiveMatchIdx(0);
    if (matches.length > 0) {
      flatListRef.current?.scrollToIndex({
        index: matches[0].lineIndex,
        animated: true,
        viewPosition: 0.35,
      });
    }
  }, [matches]);

  const jumpMatch = useCallback(
    (delta: number) => {
      if (matches.length === 0) return;
      const next = (activeMatchIdx + delta + matches.length) % matches.length;
      setActiveMatchIdx(next);
      flatListRef.current?.scrollToIndex({
        index: matches[next].lineIndex,
        animated: true,
        viewPosition: 0.35,
      });
    },
    [activeMatchIdx, matches],
  );

  const gutterWidth = useMemo(() => {
    const digits = Math.max(2, String(rawLines.length).length);
    return Math.max(38, digits * 9 + 18);
  }, [rawLines.length]);

  const lineHeight = Math.round(fontSize * 1.54);
  const screenWidth = Dimensions.get('window').width;
  const horizontalWidth = useMemo(
    () => Math.max(screenWidth, gutterWidth + Math.ceil(maxLineChars * (fontSize * 0.64)) + 40),
    [fontSize, gutterWidth, maxLineChars, screenWidth],
  );

  const copyContent = useCallback(() => {
    void Clipboard.setStringAsync(file.content);
    onToast('已复制文件全文');
  }, [file.content, onToast]);

  const copyPath = useCallback(() => {
    void Clipboard.setStringAsync(file.relativePath);
    onToast('已复制相对路径');
  }, [file.relativePath, onToast]);

  const adjustFont = useCallback(
    (delta: number) => {
      setFontSize(prev => {
        const next = Math.max(10.5, Math.min(18, Math.round((prev + delta) * 2) / 2));
        onToast(`字号 ${next}px`);
        return next;
      });
    },
    [onToast],
  );

  const menuActions = useMemo<SheetAction[]>(
    () => [
      { label: '复制文件全文', icon: 'Copy', onPress: copyContent },
      { label: '复制相对路径', icon: 'FolderOpen', onPress: copyPath },
      { label: `增大字号 (${fontSize}px)`, icon: 'Plus', onPress: () => adjustFont(1) },
      { label: `减小字号 (${fontSize}px)`, icon: 'X', onPress: () => adjustFont(-1) },
      ...(onOpenTerminal
        ? [{ label: '在远程终端打开', icon: 'Terminal' as const, onPress: onOpenTerminal }]
        : []),
    ],
    [adjustFont, copyContent, copyPath, fontSize, onOpenTerminal],
  );

  const renderLine = useCallback(
    ({ item }: { item: CodeLineItem }) => (
      <CodeLineRow
        item={item}
        gutterWidth={gutterWidth}
        fontSize={fontSize}
        lineHeight={lineHeight}
        softWrap={softWrap}
        palette={palette}
        theme={theme}
        lineMatches={matchesByLine.get(item.index)}
        activeMatchIndex={matches.length > 0 ? activeMatchIdx : -1}
      />
    ),
    [activeMatchIdx, fontSize, gutterWidth, lineHeight, matches.length, matchesByLine, palette, softWrap, theme],
  );

  const codeList = (
    <FlatList
      ref={flatListRef}
      data={highlightedItems}
      keyExtractor={item => String(item.index)}
      renderItem={renderLine}
      style={[styles.list, { width: softWrap ? '100%' : horizontalWidth }]}
      contentContainerStyle={{ paddingVertical: 8, paddingBottom: Math.max(insets.bottom, 16) + 28 }}
      removeClippedSubviews={false}
      initialNumToRender={42}
      maxToRenderPerBatch={32}
      windowSize={11}
      onScrollToIndexFailed={info => {
        flatListRef.current?.scrollToOffset({
          offset: Math.max(0, info.averageItemLength * info.index - 80),
          animated: true,
        });
      }}
    />
  );

  return (
    <Animated.View style={[styles.overlay, { backgroundColor: theme.codeBg }, containerAnimStyle]}>
      {/* Edge-to-edge top header */}
      <View
        style={[
          styles.headerWrap,
          {
            paddingTop: insets.top,
            backgroundColor: theme.surface,
            borderBottomColor: theme.divider,
          },
        ]}
      >
        <View style={styles.headerRow}>
          <TouchableOpacity
            accessibilityLabel="关闭预览"
            style={styles.iconBtn}
            onPress={onClose}
            activeOpacity={0.65}
          >
            <DshIcon name="ArrowLeft" size={20} color={theme.text} />
          </TouchableOpacity>

          <View style={styles.titleBlock}>
            <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
              {fileName}
            </Text>
            <Text style={[styles.meta, { color: theme.textMuted }]} numberOfLines={1}>
              {classification.languageLabel} · {rawLines.length} 行 · {formatFileSize(file.size)}
            </Text>
          </View>

          <TouchableOpacity
            accessibilityLabel="页内查找"
            style={[styles.actionBtn, showFind && { backgroundColor: theme.accentSoft }]}
            onPress={() => {
              setShowFind(prev => {
                if (prev) setFindQuery('');
                return !prev;
              });
            }}
            activeOpacity={0.7}
          >
            <DshIcon
              name="MagnifyingGlassSearch"
              size={18}
              color={showFind ? theme.accent : theme.textSecondary}
            />
          </TouchableOpacity>

          <TouchableOpacity
            accessibilityLabel={softWrap ? '关闭自动换行' : '开启自动换行'}
            style={[styles.actionBtn, softWrap && { backgroundColor: theme.accentSoft }]}
            onPress={() => {
              setSoftWrap(prev => {
                const next = !prev;
                onToast(next ? '已开启自动换行' : '已切换横向滚动');
                return next;
              });
            }}
            activeOpacity={0.7}
          >
            <WrapTextIcon size={18} color={softWrap ? theme.accent : theme.textSecondary} />
          </TouchableOpacity>

          <TouchableOpacity
            accessibilityLabel="更多文件操作"
            style={styles.actionBtn}
            onPress={() => menuRef.current?.toggle()}
            activeOpacity={0.7}
          >
            <DshIcon name="DotsHorizontalMoreMenu" size={19} color={theme.textSecondary} />
          </TouchableOpacity>
        </View>

        {/* Sub-strip: clickable relative path (tap to copy) */}
        <TouchableOpacity
          style={[styles.pathSubStrip, { borderTopColor: theme.divider, backgroundColor: theme.bg }]}
          onPress={copyPath}
          activeOpacity={0.7}
        >
          <Text style={[styles.pathSubText, { color: theme.textMuted }]} numberOfLines={1} ellipsizeMode="head">
            {file.relativePath}
          </Text>
          <DshIcon name="Copy" size={12} color={theme.textMuted} />
        </TouchableOpacity>

        {/* Collapsible Find-in-File bar */}
        {showFind ? (
          <View style={[styles.findBar, { borderTopColor: theme.divider, backgroundColor: theme.surface }]}>
            <View style={[styles.findInputWrap, { backgroundColor: theme.surfaceAlt, borderColor: theme.border }]}>
              <DshIcon name="MagnifyingGlassSearch" size={14} color={theme.textMuted} />
              <TextInput
                style={[styles.findInput, { color: theme.text }]}
                value={findQuery}
                onChangeText={setFindQuery}
                placeholder="在当前文件中查找..."
                placeholderTextColor={theme.placeholder}
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                onSubmitEditing={() => jumpMatch(1)}
              />
              {findQuery.length > 0 ? (
                <Text style={[styles.matchCount, { color: matches.length > 0 ? theme.accent : theme.textMuted }]}>
                  {matches.length > 0 ? `${activeMatchIdx + 1}/${matches.length}` : '0'}
                </Text>
              ) : null}
            </View>
            <TouchableOpacity
              style={[styles.findNavBtn, { backgroundColor: theme.surfaceAlt }]}
              onPress={() => jumpMatch(-1)}
              disabled={matches.length === 0}
              activeOpacity={0.7}
            >
              <DshIcon name="ChevronUp" size={15} color={matches.length > 0 ? theme.text : theme.textMuted} />
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.findNavBtn, { backgroundColor: theme.surfaceAlt }]}
              onPress={() => jumpMatch(1)}
              disabled={matches.length === 0}
              activeOpacity={0.7}
            >
              <DshIcon name="ChevronDown" size={15} color={matches.length > 0 ? theme.text : theme.textMuted} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.findCloseBtn}
              onPress={() => {
                setShowFind(false);
                setFindQuery('');
              }}
              activeOpacity={0.7}
            >
              <DshIcon name="X" size={16} color={theme.textSecondary} />
            </TouchableOpacity>
          </View>
        ) : null}
      </View>

      {/* Code viewport */}
      <View style={styles.body}>
        {softWrap ? (
          codeList
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator style={styles.body}>
            {codeList}
          </ScrollView>
        )}
      </View>

      <AnchoredMenu ref={menuRef} actions={menuActions} theme={theme} />
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 20,
  },
  headerWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerRow: {
    height: AIHUB_LAYOUT.topBarHeight + 4,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    gap: 2,
  },
  iconBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  actionBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 9,
  },
  titleBlock: {
    flex: 1,
    paddingHorizontal: 4,
  },
  title: {
    fontSize: 15,
    fontWeight: '700',
  },
  meta: {
    fontSize: 11,
    marginTop: 1,
    fontVariant: ['tabular-nums'],
  },
  pathSubStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  pathSubText: {
    flex: 1,
    fontSize: 11.5,
    fontFamily: 'monospace',
  },
  findBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  findInputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    height: 34,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 9,
    gap: 6,
  },
  findInput: {
    flex: 1,
    fontSize: 13,
    paddingVertical: 0,
  },
  matchCount: {
    fontSize: 11.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  findNavBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  findCloseBtn: {
    width: 30,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flex: 1,
  },
  list: {
    flex: 1,
  },
  codeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  gutter: {
    paddingRight: 8,
    paddingLeft: 4,
    alignItems: 'flex-end',
    borderRightWidth: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
  },
  lineNum: {
    fontFamily: 'monospace',
    fontVariant: ['tabular-nums'],
  },
  codeText: {
    fontFamily: 'monospace',
    paddingHorizontal: 10,
  },
});
