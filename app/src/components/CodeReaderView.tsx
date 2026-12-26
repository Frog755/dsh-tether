import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  BackHandler,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  type ViewToken,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  useAnimatedScrollHandler,
  useReducedMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Line, Path } from 'react-native-svg';
import * as Clipboard from 'expo-clipboard';
import {
  applySearchHighlights,
  getSyntaxPalette,
  highlightCodeLines,
  type CodeMatchLocation,
  type CodeToken,
  type SyntaxPalette,
} from '../core/codeHighlight.ts';
import { classifyFileEntry, formatFileSize } from '../core/fileUtils.ts';
import {
  blendOpaqueHex,
  computeHorizontalMatchScrollX,
  computeMaxVisualColumns,
  computeReaderLayout,
  ensureTokensPreserveLine,
  estimateLineOffsetY,
  extractExactCopyLine,
  formatReaderMetaLine,
  pickViewportAnchorLine,
  stripTrailingCr,
  type VisibleLineRange,
} from '../core/readerLayout.ts';
import { pathBasename } from '../core/sync.ts';
import { AIHUB_LAYOUT, type AppTheme } from '../theme.ts';
import { TextPromptModal, type SheetAction } from './ActionSheet.tsx';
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

interface GutterColors {
  normal: string;
  selected: string;
  activeMatch: string;
}

interface RowColors {
  selectedBg: string;
  activeMatchBg: string;
  gutter: GutterColors;
}

interface PendingScrollTarget {
  index: number;
  viewPosition: number;
  animated: boolean;
  retries: number;
}

interface LineRowProps {
  item: CodeLineItem;
  showLineNumbers: boolean;
  gutterWidth: number;
  codePaddingHorizontal: number;
  fontSize: number;
  lineHeight: number;
  softWrap: boolean;
  palette: SyntaxPalette;
  theme: AppTheme;
  rowColors: RowColors;
  scrollX: SharedValue<number>;
  lineMatches?: Array<{ start: number; end: number; globalIndex: number }>;
  activeMatchIndex: number;
  isSelected: boolean;
  onToggleSelectLine: (lineIndex: number) => void;
}

const DEFAULT_FONT_SIZE = 13;
const MIN_FONT_SIZE = 10.5;
const MAX_FONT_SIZE = 20;
const ROW_PADDING_VERTICAL = 2;
const LIST_TOP_PADDING = 8;

const LONG_LINE_THRESHOLD = 600;
const AUTO_PLAIN_BYTES = 250 * 1024;
const AUTO_PLAIN_LINES = 3500;
const HARD_PLAIN_BYTES = 1024 * 1024;
const CHUNK_HIGHLIGHT_THRESHOLD = 320;
const CHUNK_LINES_PER_FRAME = 180;
const MAX_SEARCH_MATCHES = 500;

function findCodeMatchesCapped(
  lines: string[],
  rawQuery: string,
  limit: number,
): { matches: CodeMatchLocation[]; capped: boolean } {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return { matches: [], capped: false };
  const matches: CodeMatchLocation[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const lower = lines[lineIndex].toLowerCase();
    let offset = 0;
    while (offset <= lower.length - q.length) {
      const idx = lower.indexOf(q, offset);
      if (idx === -1) break;
      matches.push({ lineIndex, start: idx, end: idx + q.length });
      if (matches.length >= limit) {
        return { matches, capped: true };
      }
      offset = idx + q.length;
    }
  }
  return { matches, capped: false };
}

const LineNumbersIcon = React.memo(function LineNumbersIcon({
  size = 15,
  color,
}: {
  size?: number;
  color: string;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4.5 6.5h2.2M4.5 12h2.2M4.5 17.5h2.2"
        stroke={color}
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <Line x1="9.5" y1="4.5" x2="9.5" y2="19.5" stroke={color} strokeWidth="1.6" strokeLinecap="round" opacity={0.55} />
      <Path
        d="M13 6.5h7M13 12h7M13 17.5h5"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
      />
    </Svg>
  );
});

const StickyGutter = React.memo(function StickyGutter({
  lineNumber,
  gutterWidth,
  fontSize,
  lineHeight,
  gutterBg,
  dividerColor,
  textColor,
  accentBarColor,
  isEmphasized,
  scrollX,
  shadowColor,
  onPress,
}: {
  lineNumber: number;
  gutterWidth: number;
  fontSize: number;
  lineHeight: number;
  gutterBg: string;
  dividerColor: string;
  textColor: string;
  accentBarColor: string | null;
  isEmphasized: boolean;
  scrollX: SharedValue<number>;
  shadowColor: string;
  onPress: () => void;
}) {
  const translateStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: scrollX.value }],
  }));

  const edgeShadowStyle = useAnimatedStyle(() => ({
    opacity: scrollX.value > 2 ? 1 : 0,
  }));

  return (
    <Animated.View
      style={[
        styles.stickyGutterWrap,
        {
          width: gutterWidth,
          backgroundColor: gutterBg,
          borderRightColor: dividerColor,
        },
        translateStyle,
      ]}
    >
      {accentBarColor ? (
        <View style={[styles.rowAccentBar, { backgroundColor: accentBarColor }]} />
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`第 ${lineNumber} 行，点击选中或取消选中`}
        style={styles.gutterPressArea}
        onPress={onPress}
      >
        <Text
          style={[
            styles.lineNum,
            {
              color: textColor,
              fontSize: Math.max(10.5, fontSize - 1),
              lineHeight,
              fontWeight: isEmphasized ? '700' : '400',
            },
          ]}
        >
          {lineNumber}
        </Text>
      </Pressable>
      <Animated.View
        pointerEvents="none"
        style={[styles.stickyGutterShadow, { backgroundColor: shadowColor }, edgeShadowStyle]}
      />
    </Animated.View>
  );
});

const CodeLineRow = React.memo(function CodeLineRow({
  item,
  showLineNumbers,
  gutterWidth,
  codePaddingHorizontal,
  fontSize,
  lineHeight,
  softWrap,
  palette,
  theme,
  rowColors,
  scrollX,
  lineMatches,
  activeMatchIndex,
  isSelected,
  onToggleSelectLine,
}: LineRowProps) {
  const hasActiveMatch =
    lineMatches !== undefined && lineMatches.some(m => m.globalIndex === activeMatchIndex);
  const highlighted = hasActiveMatch || isSelected;
  const segments = useMemo(
    () => (lineMatches && lineMatches.length > 0 ? applySearchHighlights(item.tokens, lineMatches) : null),
    [item.tokens, lineMatches],
  );

  const handlePressRow = useCallback(() => {
    onToggleSelectLine(item.index);
  }, [item.index, onToggleSelectLine]);

  const rowBg = hasActiveMatch
    ? rowColors.activeMatchBg
    : isSelected
      ? rowColors.selectedBg
      : undefined;

  const gutterBg = hasActiveMatch
    ? rowColors.gutter.activeMatch
    : isSelected
      ? rowColors.gutter.selected
      : rowColors.gutter.normal;

  const lineNumColor = hasActiveMatch
    ? theme.warning
    : isSelected
      ? theme.accent
      : theme.textMuted;

  const accentBarColor = hasActiveMatch
    ? theme.warning
    : isSelected
      ? theme.accent
      : null;

  const useStickyGutter = showLineNumbers && !softWrap;
  const useStaticGutter = showLineNumbers && softWrap;
  const lineNumber = item.index + 1;

  const codeNode = (
    <Pressable
      onPress={handlePressRow}
      style={[
        styles.codeCell,
        softWrap ? styles.codeCellWrap : styles.codeCellNoWrap,
        { paddingHorizontal: codePaddingHorizontal },
      ]}
    >
      <Text
        selectable
        onPress={handlePressRow}
        style={[
          styles.codeText,
          {
            fontSize,
            lineHeight,
            minHeight: lineHeight,
            color: palette.plain,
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
    </Pressable>
  );

  return (
    <View
      style={[
        styles.codeRow,
        useStickyGutter && { paddingLeft: gutterWidth },
        rowBg ? { backgroundColor: rowBg } : undefined,
      ]}
    >
      {!showLineNumbers && accentBarColor ? (
        <View style={[styles.rowAccentBar, { backgroundColor: accentBarColor }]} />
      ) : null}

      {useStaticGutter ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`第 ${lineNumber} 行，点击选中或取消选中`}
          accessibilityState={{ selected: isSelected }}
          onPress={handlePressRow}
          style={[
            styles.gutter,
            {
              width: gutterWidth,
              borderRightColor: theme.divider,
              backgroundColor: gutterBg,
            },
          ]}
        >
          {accentBarColor ? (
            <View style={[styles.rowAccentBar, { backgroundColor: accentBarColor }]} />
          ) : null}
          <Text
            style={[
              styles.lineNum,
              {
                color: lineNumColor,
                fontSize: Math.max(10.5, fontSize - 1),
                lineHeight,
                fontWeight: highlighted ? '700' : '400',
              },
            ]}
          >
            {lineNumber}
          </Text>
        </Pressable>
      ) : null}

      {codeNode}

      {/* Rendered after codeNode in horizontal-scroll mode so the pinned gutter always paints on top */}
      {useStickyGutter ? (
        <StickyGutter
          lineNumber={lineNumber}
          gutterWidth={gutterWidth}
          fontSize={fontSize}
          lineHeight={lineHeight}
          gutterBg={gutterBg}
          dividerColor={theme.divider}
          textColor={lineNumColor}
          accentBarColor={accentBarColor}
          isEmphasized={highlighted}
          scrollX={scrollX}
          shadowColor={theme.mode === 'dark' ? 'rgba(0, 0, 0, 0.36)' : 'rgba(23, 26, 33, 0.10)'}
          onPress={handlePressRow}
        />
      ) : null}
    </View>
  );
});

/**
 * In-tree syntax-highlighted code reader with virtualized FlatList,
 * chunked/degraded highlighting for large or minified files, sticky line numbers on
 * horizontal scroll, explicit wrap & gutter controls, verbatim copy, and viewport anchor preservation.
 */
export const CodeReaderView = React.memo(function CodeReaderView({
  theme,
  file,
  onClose,
  onOpenTerminal,
  onToast,
}: Props) {
  const insets = useSafeAreaInsets();
  const { width: screenWidth, fontScale } = useWindowDimensions();
  const [softWrap, setSoftWrap] = useState(true);
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE);
  const [lineNumbersOverride, setLineNumbersOverride] = useState<boolean | null>(null);
  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [showJumpModal, setShowJumpModal] = useState(false);
  const [selectedLine, setSelectedLine] = useState<number | null>(null);
  const [measuredCharMetric, setMeasuredCharMetric] = useState<{ fontSize: number; width: number } | null>(null);
  const [forceHighlight, setForceHighlight] = useState(false);
  const [layoutEpoch, setLayoutEpoch] = useState(0);

  const flatListRef = useRef<FlatList<CodeLineItem>>(null);
  const horizontalScrollRef = useRef<Animated.ScrollView>(null);
  const menuRef = useRef<OverlayHandle>(null);

  const rawLines = useMemo(() => file.content.split('\n'), [file.content]);
  const displayLines = useMemo(() => rawLines.map(stripTrailingCr), [rawLines]);

  const initialEndIndex = Math.max(0, Math.min(displayLines.length - 1, 29));
  const [visibleRange, setVisibleRange] = useState<VisibleLineRange>({
    start: 0,
    end: initialEndIndex,
  });
  const visibleRangeRef = useRef<VisibleLineRange>({ start: 0, end: initialEndIndex });
  const pendingScrollRef = useRef<PendingScrollTarget | null>(null);
  const restoreLockUntilRef = useRef(0);

  const reducedMotion = useReducedMotion();
  const enter = useSharedValue(0);
  const scrollX = useSharedValue(0);

  const onHorizontalScroll = useAnimatedScrollHandler({
    onScroll: event => {
      scrollX.value = Math.max(0, event.contentOffset.x);
    },
  });

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then(reduced => {
        if (!active) return;
        enter.value = reduced
          ? 1
          : withTiming(1, { duration: 190, easing: Easing.out(Easing.cubic) });
      })
      .catch(() => {
        if (active) {
          enter.value = withTiming(1, { duration: 190, easing: Easing.out(Easing.cubic) });
        }
      });
    return () => {
      active = false;
      cancelAnimation(enter);
    };
  }, [enter]);

  useEffect(() => {
    const nextInitialEnd = Math.max(0, Math.min(displayLines.length - 1, 29));
    setForceHighlight(false);
    setSelectedLine(null);
    setVisibleRange({ start: 0, end: nextInitialEnd });
    visibleRangeRef.current = { start: 0, end: nextInitialEnd };
    pendingScrollRef.current = null;
    restoreLockUntilRef.current = 0;
    scrollX.value = 0;
    horizontalScrollRef.current?.scrollTo({ x: 0, animated: false });
  }, [displayLines.length, file.relativePath, scrollX]);

  // Debounce in-file search to avoid re-scanning full files on every keystroke
  useEffect(() => {
    if (!showFind) {
      setDebouncedQuery('');
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedQuery(findQuery);
    }, 150);
    return () => clearTimeout(timer);
  }, [findQuery, showFind]);

  // Back button priority inside CodeReaderView: Jump modal -> Find bar -> Close reader
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showJumpModal) {
        setShowJumpModal(false);
        return true;
      }
      if (showFind) {
        setShowFind(false);
        setFindQuery('');
        setDebouncedQuery('');
        return true;
      }
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose, showFind, showJumpModal]);

  const containerAnimStyle = useAnimatedStyle(() => ({
    opacity: enter.value,
    transform: [{ translateX: interpolate(enter.value, [0, 1], [16, 0]) }],
  }));

  const fileName = useMemo(() => pathBasename(file.relativePath), [file.relativePath]);
  const classification = useMemo(
    () => classifyFileEntry({ name: fileName, kind: 'file' }),
    [fileName],
  );

  // Use high-contrast active match colors for both light and dark modes
  const palette = useMemo<SyntaxPalette>(() => {
    const base = getSyntaxPalette(theme.mode);
    return theme.mode === 'light'
      ? { ...base, activeMatchBg: '#FBBF24', activeMatchText: '#241800' }
      : { ...base, activeMatchBg: '#F6B94A', activeMatchText: '#17120A' };
  }, [theme.mode]);

  // Low-saturation selection tint + 100% opaque blended sticky gutter colors
  const rowColors = useMemo<RowColors>(() => {
    if (theme.mode === 'dark') {
      return {
        selectedBg: 'rgba(145, 166, 255, 0.11)',
        activeMatchBg: 'rgba(246, 185, 74, 0.11)',
        gutter: {
          normal: theme.surface,
          selected: blendOpaqueHex(theme.surface, theme.accent, 0.15),
          activeMatch: blendOpaqueHex(theme.surface, '#F6B94A', 0.18),
        },
      };
    }
    return {
      selectedBg: 'rgba(56, 89, 219, 0.08)',
      activeMatchBg: 'rgba(251, 191, 36, 0.15)',
      gutter: {
        normal: theme.surface,
        selected: blendOpaqueHex(theme.surface, theme.accent, 0.11),
        activeMatch: blendOpaqueHex(theme.surface, '#FBBF24', 0.22),
      },
    };
  }, [theme.accent, theme.mode, theme.surface]);

  const maxLineChars = useMemo(() => {
    let max = 0;
    for (let i = 0; i < displayLines.length; i += 1) {
      if (displayLines[i].length > max) max = displayLines[i].length;
    }
    return max;
  }, [displayLines]);

  const maxVisualColumns = useMemo(
    () => computeMaxVisualColumns(displayLines, { tabSize: 8, cjkWidth: 2.05 }),
    [displayLines],
  );

  const isHardPlain = file.size > HARD_PLAIN_BYTES;
  const lightweightReason = useMemo(() => {
    if (classification.language === 'plain') return null;
    if (isHardPlain) return '文件超过 1 MB，已启用轻量纯文本模式';
    if (maxLineChars > LONG_LINE_THRESHOLD) return '检测到超长单行（如压缩 JSON/代码），已启用轻量预览模式';
    if (file.size > AUTO_PLAIN_BYTES || displayLines.length > AUTO_PLAIN_LINES) {
      return '大文件已默认启用轻量预览模式';
    }
    return null;
  }, [classification.language, displayLines.length, file.size, isHardPlain, maxLineChars]);

  const usePlainOnly = Boolean(lightweightReason) && (!forceHighlight || isHardPlain);

  const plainItems = useMemo<CodeLineItem[]>(
    () => displayLines.map((line, index) => ({ index, tokens: [{ text: line, kind: 'plain' }] })),
    [displayLines],
  );

  // Small files highlight synchronously; medium files highlight progressively in chunks so UI stays responsive
  const [chunkedItems, setChunkedItems] = useState<CodeLineItem[] | null>(null);

  const normalizedContent = useMemo(() => displayLines.join('\n'), [displayLines]);

  const syncHighlightedItems = useMemo<CodeLineItem[] | null>(() => {
    if (usePlainOnly || classification.language === 'plain') return plainItems;
    if (displayLines.length <= CHUNK_HIGHLIGHT_THRESHOLD) {
      const tokenized = highlightCodeLines(normalizedContent, classification.language);
      return displayLines.map((line, index) => ({
        index,
        tokens: ensureTokensPreserveLine(line, tokenized[index] ?? []),
      }));
    }
    return null;
  }, [classification.language, displayLines, normalizedContent, plainItems, usePlainOnly]);

  useEffect(() => {
    if (syncHighlightedItems !== null) {
      setChunkedItems(null);
      return;
    }
    let cancelled = false;
    let frameId: number | null = null;
    let cursor = 0;
    const accumulated: CodeLineItem[] = plainItems.slice();
    setChunkedItems(accumulated);

    const processNextChunk = () => {
      if (cancelled) return;
      const end = Math.min(displayLines.length, cursor + CHUNK_LINES_PER_FRAME);
      const chunkText = displayLines.slice(cursor, end).join('\n');
      const tokenized = highlightCodeLines(chunkText, classification.language);
      for (let i = 0; i < tokenized.length && cursor + i < accumulated.length; i += 1) {
        const lineIdx = cursor + i;
        accumulated[lineIdx] = {
          index: lineIdx,
          tokens: ensureTokensPreserveLine(displayLines[lineIdx], tokenized[i] ?? []),
        };
      }
      cursor = end;
      setChunkedItems(accumulated.slice());
      if (cursor < displayLines.length) {
        frameId = requestAnimationFrame(processNextChunk);
      }
    };

    frameId = requestAnimationFrame(processNextChunk);
    return () => {
      cancelled = true;
      if (frameId !== null) cancelAnimationFrame(frameId);
    };
  }, [classification.language, displayLines, plainItems, syncHighlightedItems]);

  const highlightedItems = syncHighlightedItems ?? chunkedItems ?? plainItems;

  const { matches, capped: matchesCapped } = useMemo(
    () =>
      showFind && debouncedQuery.trim()
        ? findCodeMatchesCapped(displayLines, debouncedQuery, MAX_SEARCH_MATCHES)
        : { matches: [], capped: false },
    [debouncedQuery, displayLines, showFind],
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

  const charWidth =
    measuredCharMetric && measuredCharMetric.fontSize === fontSize
      ? measuredCharMetric.width
      : fontSize * Math.max(1, fontScale) * 0.62;

  const layout = useMemo(
    () =>
      computeReaderLayout({
        viewportWidth: screenWidth,
        fontSize,
        fontScale,
        charWidth,
        totalLines: displayLines.length,
        maxVisualColumns,
        lineNumbersOverride,
      }),
    [charWidth, displayLines.length, fontScale, fontSize, lineNumbersOverride, maxVisualColumns, screenWidth],
  );

  const subtitleText = useMemo(
    () =>
      formatReaderMetaLine(
        classification.languageLabel,
        visibleRange.start,
        visibleRange.end,
        displayLines.length,
      ),
    [classification.languageLabel, displayLines.length, visibleRange.end, visibleRange.start],
  );

  const activeMatchLine =
    showFind && matches.length > 0 && matches[activeMatchIdx]
      ? matches[activeMatchIdx].lineIndex
      : null;

  const scrollToLineSafely = useCallback(
    (index: number, viewPosition: number, animate: boolean) => {
      const animated = animate && !reducedMotion;
      const clamped = Math.max(0, Math.min(displayLines.length - 1, index));
      pendingScrollRef.current = { index: clamped, viewPosition, animated, retries: 0 };
      flatListRef.current?.scrollToIndex({
        index: clamped,
        animated,
        viewPosition,
      });
    },
    [displayLines.length, reducedMotion],
  );

  const scrollToMatchLocation = useCallback(
    (match: CodeMatchLocation) => {
      scrollToLineSafely(match.lineIndex, 0.35, true);
      if (!softWrap) {
        const targetX = computeHorizontalMatchScrollX({
          line: displayLines[match.lineIndex] ?? '',
          matchStart: match.start,
          charWidth,
          viewportWidth: screenWidth,
          activeGutterWidth: layout.activeGutterWidth,
          codePaddingHorizontal: layout.codePaddingHorizontal,
          horizontalContentWidth: layout.horizontalContentWidth,
        });
        horizontalScrollRef.current?.scrollTo({ x: targetX, animated: !reducedMotion });
      }
    },
    [
      charWidth,
      displayLines,
      reducedMotion,
      layout.activeGutterWidth,
      layout.codePaddingHorizontal,
      layout.horizontalContentWidth,
      screenWidth,
      scrollToLineSafely,
      softWrap,
    ],
  );

  useEffect(() => {
    setActiveMatchIdx(0);
    if (matches.length > 0) {
      scrollToMatchLocation(matches[0]);
    }
  }, [matches, scrollToMatchLocation]);

  const jumpMatch = useCallback(
    (delta: number) => {
      if (matches.length === 0) return;
      const next = (activeMatchIdx + delta + matches.length) % matches.length;
      setActiveMatchIdx(next);
      scrollToMatchLocation(matches[next]);
    },
    [activeMatchIdx, matches, scrollToMatchLocation],
  );

  // Capture anchor line before toggling wrap, font size, or line numbers
  const captureAnchorBeforeLayoutChange = useCallback(() => {
    const anchor = pickViewportAnchorLine({
      firstVisibleIndex: visibleRangeRef.current.start,
      lastVisibleIndex: visibleRangeRef.current.end,
      selectedLine,
      activeMatchLine,
      totalLines: displayLines.length,
    });
    pendingScrollRef.current = {
      index: anchor.index,
      viewPosition: anchor.viewPosition,
      animated: false,
      retries: 0,
    };
    restoreLockUntilRef.current = Date.now() + 340;
  }, [activeMatchLine, displayLines.length, selectedLine]);

  // Re-anchor the captured reading line after wrap / font / gutter transitions settle
  useEffect(() => {
    if (layoutEpoch === 0) return;
    if (softWrap) {
      scrollX.value = 0;
      horizontalScrollRef.current?.scrollTo({ x: 0, animated: false });
    }
    const target = pendingScrollRef.current;
    if (!target) return;
    if (target.index <= 0) {
      flatListRef.current?.scrollToOffset({ offset: 0, animated: false });
      pendingScrollRef.current = null;
      return;
    }

    let cancelled = false;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const rafId = requestAnimationFrame(() => {
      if (cancelled || pendingScrollRef.current !== target) return;
      flatListRef.current?.scrollToIndex({
        index: target.index,
        animated: false,
        viewPosition: target.viewPosition,
      });
      // Follow-up pass after wrapped rows finish measuring so the anchor stays inside the viewport
      settleTimer = setTimeout(() => {
        if (cancelled) return;
        const activeTarget = pendingScrollRef.current;
        if (activeTarget !== target) return;
        flatListRef.current?.scrollToIndex({
          index: activeTarget.index,
          animated: false,
          viewPosition: activeTarget.viewPosition,
        });
      }, 90);
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      if (settleTimer !== null) clearTimeout(settleTimer);
    };
  }, [layoutEpoch, scrollX, softWrap]);

  const handleToggleWrap = useCallback(() => {
    captureAnchorBeforeLayoutChange();
    setSoftWrap(prev => {
      const next = !prev;
      onToast(next ? '自动换行已开启' : '自动换行已关闭（横向滚动，行号固定）');
      return next;
    });
    setLayoutEpoch(e => e + 1);
  }, [captureAnchorBeforeLayoutChange, onToast]);

  const handleToggleLineNumbers = useCallback(() => {
    captureAnchorBeforeLayoutChange();
    const next = !layout.showLineNumbers;
    setLineNumbersOverride(next);
    if (!next) {
      scrollX.value = 0;
    }
    onToast(next ? '已显示行号' : '已隐藏行号，优先留宽代码区');
    setLayoutEpoch(e => e + 1);
  }, [captureAnchorBeforeLayoutChange, layout.showLineNumbers, onToast, scrollX]);

  const adjustFont = useCallback(
    (delta: number) => {
      const next = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round((fontSize + delta) * 2) / 2));
      if (next === fontSize) return;
      captureAnchorBeforeLayoutChange();
      setFontSize(next);
      onToast(`字号 ${next}px`);
      setLayoutEpoch(e => e + 1);
    },
    [captureAnchorBeforeLayoutChange, fontSize, onToast],
  );

  const resetFont = useCallback(() => {
    if (fontSize === DEFAULT_FONT_SIZE) return;
    captureAnchorBeforeLayoutChange();
    setFontSize(DEFAULT_FONT_SIZE);
    onToast(`已恢复默认字号 ${DEFAULT_FONT_SIZE}px`);
    setLayoutEpoch(e => e + 1);
  }, [captureAnchorBeforeLayoutChange, fontSize, onToast]);

  const handleToggleSelectLine = useCallback((lineIndex: number) => {
    setSelectedLine(prev => (prev === lineIndex ? null : lineIndex));
  }, []);

  const handleJumpToLine = useCallback(
    (rawVal: string) => {
      setShowJumpModal(false);
      const parsed = Number.parseInt(rawVal.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1) {
        onToast('请输入有效行号');
        return;
      }
      const clampedIndex = Math.min(displayLines.length - 1, Math.max(0, parsed - 1));
      setSelectedLine(clampedIndex);
      scrollToLineSafely(clampedIndex, 0.35, true);
      onToast(`已跳转至第 ${clampedIndex + 1} 行`);
    },
    [displayLines.length, onToast, scrollToLineSafely],
  );

  const handleFocusSelectedLine = useCallback(() => {
    if (selectedLine === null) return;
    scrollToLineSafely(selectedLine, 0.35, true);
  }, [scrollToLineSafely, selectedLine]);

  const copyText = useCallback(async (text: string, success: string) => {
    try {
      onToast(await Clipboard.setStringAsync(text) ? success : '复制失败，请重试');
    } catch {
      onToast('复制失败，请重试');
    }
  }, [onToast]);

  const copySelectedLine = useCallback(() => {
    if (selectedLine === null) return;
    const exactLine = extractExactCopyLine(rawLines, selectedLine);
    void copyText(exactLine, `已复制第 ${selectedLine + 1} 行原文`);
  }, [copyText, rawLines, selectedLine]);

  const copyContent = useCallback(() => {
    void copyText(file.content, '已复制文件原文');
  }, [file.content, copyText]);

  const copyPath = useCallback(() => {
    void copyText(file.relativePath, '已复制相对路径');
  }, [file.relativePath, copyText]);

  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: Array<ViewToken> }) => {
      if (Date.now() < restoreLockUntilRef.current) return;
      let minIdx = Number.POSITIVE_INFINITY;
      let maxIdx = -1;
      for (let i = 0; i < viewableItems.length; i += 1) {
        const idx = viewableItems[i].index;
        if (typeof idx === 'number') {
          if (idx < minIdx) minIdx = idx;
          if (idx > maxIdx) maxIdx = idx;
        }
      }
      if (maxIdx < 0 || !Number.isFinite(minIdx)) return;
      const prev = visibleRangeRef.current;
      if (prev.start === minIdx && prev.end === maxIdx) return;
      const next = { start: minIdx, end: maxIdx };
      visibleRangeRef.current = next;
      setVisibleRange(next);
    },
  ).current;

  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 10 }).current;

  const handleScrollToIndexFailed = useCallback(
    (info: { index: number; averageItemLength: number }) => {
      const estimatedOffset = estimateLineOffsetY({
        lines: displayLines,
        targetIndex: info.index,
        softWrap,
        availableCodeWidth: layout.availableCodeWidth,
        charWidth,
        lineHeight: layout.lineHeight,
        rowPaddingVertical: ROW_PADDING_VERTICAL,
        topPadding: LIST_TOP_PADDING,
      });
      const target = pendingScrollRef.current;
      const viewPosition = target && target.index === info.index ? target.viewPosition : 0.2;
      const offsetShift = viewPosition > 0.15 ? 88 : 12;
      flatListRef.current?.scrollToOffset({
        offset: Math.max(0, estimatedOffset - offsetShift),
        animated: false,
      });
      if (target && target.index === info.index && target.retries < 2) {
        target.retries += 1;
        setTimeout(() => {
          if (pendingScrollRef.current !== target) return;
          flatListRef.current?.scrollToIndex({
            index: info.index,
            animated: target.animated,
            viewPosition: target.viewPosition,
          });
        }, 65);
      }
    },
    [charWidth, displayLines, layout.availableCodeWidth, layout.lineHeight, softWrap],
  );

  const menuActions = useMemo<SheetAction[]>(
    () => [
      { label: '跳转到指定行', icon: 'MagnifyingGlassSearch', onPress: () => setShowJumpModal(true) },
      ...(selectedLine !== null
        ? [{ label: `复制第 ${selectedLine + 1} 行原文`, icon: 'Copy' as const, onPress: copySelectedLine }]
        : []),
      { label: '复制文件原文', icon: 'Copy', onPress: copyContent },
      { label: '复制相对路径', icon: 'FolderOpen', onPress: copyPath },
      {
        label: softWrap ? '关闭自动换行（横向滚动）' : '开启自动换行',
        onPress: handleToggleWrap,
      },
      {
        label: layout.showLineNumbers ? '隐藏行号（留宽代码区）' : '显示行号',
        onPress: handleToggleLineNumbers,
      },
      { label: `A+ 增大字号 (${fontSize}px)`, onPress: () => adjustFont(1) },
      { label: `A− 减小字号 (${fontSize}px)`, onPress: () => adjustFont(-1) },
      ...(onOpenTerminal
        ? [{ label: '在远程终端打开', icon: 'Terminal' as const, onPress: onOpenTerminal }]
        : []),
    ],
    [
      adjustFont,
      copyContent,
      copyPath,
      copySelectedLine,
      fontSize,
      handleToggleLineNumbers,
      handleToggleWrap,
      layout.showLineNumbers,
      onOpenTerminal,
      selectedLine,
      softWrap,
    ],
  );

  const renderLine = useCallback(
    ({ item }: { item: CodeLineItem }) => (
      <CodeLineRow
        item={item}
        showLineNumbers={layout.showLineNumbers}
        gutterWidth={layout.gutterWidth}
        codePaddingHorizontal={layout.codePaddingHorizontal}
        fontSize={fontSize}
        lineHeight={layout.lineHeight}
        softWrap={softWrap}
        palette={palette}
        theme={theme}
        rowColors={rowColors}
        scrollX={scrollX}
        lineMatches={matchesByLine.get(item.index)}
        activeMatchIndex={matches.length > 0 ? activeMatchIdx : -1}
        isSelected={selectedLine === item.index}
        onToggleSelectLine={handleToggleSelectLine}
      />
    ),
    [
      activeMatchIdx,
      fontSize,
      handleToggleSelectLine,
      layout.codePaddingHorizontal,
      layout.gutterWidth,
      layout.lineHeight,
      layout.showLineNumbers,
      matches.length,
      matchesByLine,
      palette,
      rowColors,
      scrollX,
      selectedLine,
      softWrap,
      theme,
    ],
  );

  const listWidth = softWrap ? screenWidth : layout.horizontalContentWidth;
  const showContextStrip = selectedLine !== null || !showFind;
  const canDecreaseFont = fontSize > MIN_FONT_SIZE;
  const canIncreaseFont = fontSize < MAX_FONT_SIZE;

  return (
    <Animated.View
      accessibilityViewIsModal
      style={[styles.overlay, { backgroundColor: theme.codeBg }, containerAnimStyle]}
    >
      {/* Hidden monospace character width probe (follows system fontScale) */}
      <Text
        accessible={false}
        importantForAccessibility="no"
        style={[styles.charProbe, { fontSize, lineHeight: layout.lineHeight }]}
        onLayout={e => {
          const w = e.nativeEvent.layout.width;
          if (w > 10) setMeasuredCharMetric({ fontSize, width: w / 10 });
        }}
      >
        0000000000
      </Text>

      {/* Edge-to-edge top chrome */}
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
        {/* Row 1: Back + Filename & Language/Line-Range subtitle + Find + More */}
        <View style={styles.headerRow}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="关闭代码预览"
            style={styles.touchIconBtn}
            onPress={onClose}
            activeOpacity={0.65}
          >
            <DshIcon name="ArrowLeft" size={20} color={theme.text} />
          </TouchableOpacity>

          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`${fileName}，${subtitleText}，点击跳转到指定行`}
            style={styles.titleBlock}
            onPress={() => setShowJumpModal(true)}
            activeOpacity={0.7}
          >
            <Text
              style={[styles.title, { color: theme.text }]}
              numberOfLines={1}
              ellipsizeMode="middle"
            >
              {fileName}
            </Text>
            <Text style={[styles.meta, { color: theme.textMuted }]} numberOfLines={1}>
              {subtitleText}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={showFind ? '关闭页内查找' : '页内查找'}
            accessibilityState={{ selected: showFind }}
            style={styles.touchIconBtn}
            onPress={() => {
              setShowFind(prev => {
                if (prev) {
                  setFindQuery('');
                  setDebouncedQuery('');
                }
                return !prev;
              });
            }}
            activeOpacity={0.7}
          >
            <View
              style={[
                styles.actionVisual,
                showFind && {
                  backgroundColor: theme.accentSoft,
                  borderColor: theme.accent,
                  borderWidth: StyleSheet.hairlineWidth,
                },
              ]}
            >
              <DshIcon
                name="MagnifyingGlassSearch"
                size={18}
                color={showFind ? theme.accent : theme.textSecondary}
              />
            </View>
          </TouchableOpacity>

          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="更多文件操作"
            style={styles.touchIconBtn}
            onPress={() => menuRef.current?.toggle()}
            activeOpacity={0.7}
          >
            <View style={styles.actionVisual}>
              <DshIcon name="DotsHorizontalMoreMenu" size={19} color={theme.textSecondary} />
            </View>
          </TouchableOpacity>
        </View>

        {/* Row 2: Reader Control Toolbar (explicit Wrap switch, Line-number toggle, Font controls) */}
        <View style={[styles.toolbarWrap, { borderTopColor: theme.divider }]}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.toolbarScrollContent}
            keyboardShouldPersistTaps="handled"
          >
            {/* Explicit Wrap Switch Pill */}
            <TouchableOpacity
              accessibilityRole="switch"
              accessibilityLabel="自动换行"
              accessibilityHint={softWrap ? '当前已开启，点击切换为横向滚动并固定行号' : '当前已关闭，点击开启自动换行'}
              accessibilityState={{ checked: softWrap }}
              style={[
                styles.togglePill,
                softWrap
                  ? { backgroundColor: theme.accentSoft, borderColor: theme.accent }
                  : { backgroundColor: theme.surfaceAlt, borderColor: theme.border },
              ]}
              onPress={handleToggleWrap}
              activeOpacity={0.72}
            >
              <WrapTextIcon size={14} color={softWrap ? theme.accent : theme.textSecondary} />
              <Text
                style={[
                  styles.togglePillLabel,
                  { color: softWrap ? theme.accent : theme.textSecondary },
                ]}
              >
                换行
              </Text>
              <View
                style={[
                  styles.switchStateBadge,
                  softWrap
                    ? { backgroundColor: theme.accent }
                    : { backgroundColor: theme.mode === 'dark' ? 'rgba(255,255,255,0.08)' : 'rgba(23,26,33,0.08)' },
                ]}
              >
                <Text
                  style={[
                    styles.switchStateText,
                    { color: softWrap ? theme.accentText : theme.textMuted },
                  ]}
                >
                  {softWrap ? '开' : '关'}
                </Text>
              </View>
            </TouchableOpacity>

            {/* Explicit Line Numbers Toggle Pill */}
            <TouchableOpacity
              accessibilityRole="switch"
              accessibilityLabel="显示行号"
              accessibilityHint={layout.showLineNumbers ? '点击隐藏行号以留出更多代码宽度' : '点击显示行号'}
              accessibilityState={{ checked: layout.showLineNumbers }}
              style={[
                styles.togglePill,
                layout.showLineNumbers
                  ? { backgroundColor: theme.accentSoft, borderColor: theme.accent }
                  : { backgroundColor: theme.surfaceAlt, borderColor: theme.border },
              ]}
              onPress={handleToggleLineNumbers}
              activeOpacity={0.72}
            >
              <LineNumbersIcon
                size={14}
                color={layout.showLineNumbers ? theme.accent : theme.textSecondary}
              />
              <Text
                style={[
                  styles.togglePillLabel,
                  { color: layout.showLineNumbers ? theme.accent : theme.textSecondary },
                ]}
              >
                行号
              </Text>
              <View
                style={[
                  styles.switchStateBadge,
                  layout.showLineNumbers
                    ? { backgroundColor: theme.accent }
                    : { backgroundColor: theme.mode === 'dark' ? 'rgba(255,255,255,0.08)' : 'rgba(23,26,33,0.08)' },
                ]}
              >
                <Text
                  style={[
                    styles.switchStateText,
                    { color: layout.showLineNumbers ? theme.accentText : theme.textMuted },
                  ]}
                >
                  {layout.showLineNumbers ? '开' : '关'}
                </Text>
              </View>
            </TouchableOpacity>

            {/* Compact Font Size Segmented Control */}
            <View
              style={[
                styles.fontSegment,
                { backgroundColor: theme.surfaceAlt, borderColor: theme.border },
              ]}
            >
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="减小代码字号"
                accessibilityState={{ disabled: !canDecreaseFont }}
                disabled={!canDecreaseFont}
                style={styles.fontSegBtn}
                onPress={() => adjustFont(-1)}
                activeOpacity={0.7}
              >
                <Text
                  style={[
                    styles.fontSegText,
                    { color: canDecreaseFont ? theme.textSecondary : theme.textMuted, opacity: canDecreaseFont ? 1 : 0.45 },
                  ]}
                >
                  A−
                </Text>
              </TouchableOpacity>

              <View style={[styles.fontSegDivider, { backgroundColor: theme.divider }]} />

              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={`当前字号 ${fontSize}，点击恢复默认字号`}
                style={styles.fontSegValueBtn}
                onPress={resetFont}
                activeOpacity={0.7}
              >
                <Text style={[styles.fontSegValue, { color: theme.textMuted }]}>
                  {fontSize}
                </Text>
              </TouchableOpacity>

              <View style={[styles.fontSegDivider, { backgroundColor: theme.divider }]} />

              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="增大代码字号"
                accessibilityState={{ disabled: !canIncreaseFont }}
                disabled={!canIncreaseFont}
                style={styles.fontSegBtn}
                onPress={() => adjustFont(1)}
                activeOpacity={0.7}
              >
                <Text
                  style={[
                    styles.fontSegText,
                    { color: canIncreaseFont ? theme.textSecondary : theme.textMuted, opacity: canIncreaseFont ? 1 : 0.45 },
                  ]}
                >
                  A+
                </Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>

        {/* Contextual Sub-Strip: Selected-line quick actions OR clickable relative path + file size */}
        {showContextStrip ? (
          selectedLine !== null ? (
            <View
              style={[
                styles.contextStrip,
                {
                  borderTopColor: theme.divider,
                  backgroundColor: rowColors.gutter.selected,
                },
              ]}
            >
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={`已选中第 ${selectedLine + 1} 行，点击定位到视口`}
                style={styles.selectedInfoBtn}
                onPress={handleFocusSelectedLine}
                activeOpacity={0.7}
              >
                <View style={[styles.selectedDot, { backgroundColor: theme.accent }]} />
                <Text style={[styles.selectedLineLabel, { color: theme.accent }]} numberOfLines={1}>
                  已选第 {selectedLine + 1} 行
                </Text>
              </TouchableOpacity>

              <View style={styles.selectedActionGroup}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`复制第 ${selectedLine + 1} 行原文`}
                  style={[
                    styles.copyLinePill,
                    { backgroundColor: theme.surface, borderColor: theme.border },
                  ]}
                  onPress={copySelectedLine}
                  activeOpacity={0.7}
                >
                  <DshIcon name="Copy" size={13} color={theme.text} />
                  <Text style={[styles.copyLinePillText, { color: theme.text }]}>复制本行</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="取消选中当前行"
                  style={styles.clearSelectionBtn}
                  onPress={() => setSelectedLine(null)}
                  hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                  activeOpacity={0.7}
                >
                  <DshIcon name="X" size={15} color={theme.textSecondary} />
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <View style={[styles.contextStrip, { borderTopColor: theme.divider, backgroundColor: theme.bg }]}>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={`复制相对路径 ${file.relativePath}`}
                style={styles.pathCopyBtn}
                onPress={copyPath}
                activeOpacity={0.7}
              >
                <Text
                  style={[styles.pathSubText, { color: theme.textMuted }]}
                  numberOfLines={1}
                  ellipsizeMode="head"
                >
                  {file.relativePath}
                </Text>
                <DshIcon name="Copy" size={13} color={theme.textMuted} />
              </TouchableOpacity>
              <Text style={[styles.fileSizeTag, { color: theme.textMuted }]}>
                {formatFileSize(file.size)}
              </Text>
            </View>
          )
        ) : null}

        {/* Lightweight preview notice banner */}
        {usePlainOnly && lightweightReason ? (
          <View style={[styles.degradedBanner, { backgroundColor: theme.warningSoft, borderTopColor: theme.divider }]}>
            <Text style={[styles.degradedBannerText, { color: theme.warning }]} numberOfLines={2}>
              {lightweightReason}
            </Text>
            {!isHardPlain ? (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="手动启用语法高亮"
                style={[styles.enableHlBtn, { borderColor: theme.warning }]}
                onPress={() => setForceHighlight(true)}
                activeOpacity={0.75}
              >
                <Text style={{ color: theme.warning, fontSize: 12, fontWeight: '700' }}>启用高亮</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}

        {/* Collapsible Find-in-File bar with explicit hit index + line location */}
        {showFind ? (
          <View style={[styles.findBar, { borderTopColor: theme.divider, backgroundColor: theme.surface }]}>
            <View style={[styles.findInputWrap, { backgroundColor: theme.surfaceAlt, borderColor: theme.border }]}>
              <DshIcon name="MagnifyingGlassSearch" size={15} color={theme.textMuted} />
              <TextInput
                accessibilityLabel="在当前文件中查找"
                style={[styles.findInput, { color: theme.text }]}
                value={findQuery}
                onChangeText={setFindQuery}
                placeholder="查找"
                blurOnSubmit={false}
                placeholderTextColor={theme.placeholder}
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                onSubmitEditing={() => jumpMatch(1)}
              />
              {debouncedQuery.trim().length > 0 ? (
                <Text
                  accessibilityLiveRegion="polite"
                  style={[
                    styles.matchCount,
                    { color: matches.length > 0 ? theme.warning : theme.textMuted },
                  ]}
                  numberOfLines={1}
                >
                  {matches.length > 0 && activeMatchLine !== null
                    ? `${activeMatchIdx + 1}/${matches.length}${matchesCapped ? '+' : ''}${screenWidth / fontScale < 400 ? '' : ' · L' + (activeMatchLine + 1)}`
                    : '无匹配'}
                </Text>
              ) : null}
              {findQuery.length > 0 ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="清空查找关键词"
                  onPress={() => {
                    setFindQuery('');
                    setDebouncedQuery('');
                  }}
                  hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                  activeOpacity={0.7}
                >
                  <DshIcon name="X" size={14} color={theme.textMuted} />
                </TouchableOpacity>
              ) : null}
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="上一个匹配项"
              accessibilityState={{ disabled: matches.length === 0 }}
              style={styles.findTouchBtn}
              onPress={() => jumpMatch(-1)}
              disabled={matches.length === 0}
              activeOpacity={0.7}
            >
              <View style={[styles.findNavVisual, { backgroundColor: theme.surfaceAlt }]}>
                <DshIcon name="ChevronUp" size={16} color={matches.length > 0 ? theme.text : theme.textMuted} />
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="下一个匹配项"
              accessibilityState={{ disabled: matches.length === 0 }}
              style={styles.findTouchBtn}
              onPress={() => jumpMatch(1)}
              disabled={matches.length === 0}
              activeOpacity={0.7}
            >
              <View style={[styles.findNavVisual, { backgroundColor: theme.surfaceAlt }]}>
                <DshIcon name="ChevronDown" size={16} color={matches.length > 0 ? theme.text : theme.textMuted} />
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="关闭查找栏"
              style={styles.findTouchBtn}
              onPress={() => {
                setShowFind(false);
                setFindQuery('');
                setDebouncedQuery('');
              }}
              activeOpacity={0.7}
            >
              <DshIcon name="X" size={17} color={theme.textSecondary} />
            </TouchableOpacity>
          </View>
        ) : null}
      </View>

      {/* Code viewport: single persistent FlatList inside horizontal ScrollView prevents remount on wrap toggle */}
      <View
        style={[
          styles.body,
          {
            paddingBottom: insets.bottom,
            backgroundColor: theme.codeBg,
            overflow: 'hidden',
          },
        ]}
      >
        <Animated.ScrollView
          ref={horizontalScrollRef}
          horizontal
          scrollEnabled={!softWrap}
          showsHorizontalScrollIndicator={!softWrap}
          onScroll={onHorizontalScroll}
          scrollEventThrottle={16}
          bounces={false}
          overScrollMode="never"
          style={styles.body}
          contentContainerStyle={{ width: listWidth, flexGrow: 1 }}
        >
          <FlatList
            ref={flatListRef}
            data={highlightedItems}
            keyExtractor={item => String(item.index)}
            renderItem={renderLine}
            nestedScrollEnabled
            style={[styles.list, { width: listWidth }]}
            contentContainerStyle={{
              paddingTop: LIST_TOP_PADDING,
              paddingBottom: 32,
            }}
            removeClippedSubviews={false}
            initialNumToRender={42}
            maxToRenderPerBatch={32}
            windowSize={11}
            onViewableItemsChanged={onViewableItemsChanged}
            viewabilityConfig={viewabilityConfig}
            onScrollBeginDrag={() => { pendingScrollRef.current = null; }}
            onScrollToIndexFailed={handleScrollToIndexFailed}
          />
        </Animated.ScrollView>
      </View>

      <AnchoredMenu ref={menuRef} actions={menuActions} theme={theme} />

      <TextPromptModal
        visible={showJumpModal}
        title={`跳转到行 (1–${displayLines.length})`}
        placeholder={`输入行号，例如 ${Math.min(50, displayLines.length)}`}
        initialValue={String((selectedLine ?? visibleRange.start) + 1)}
        confirmLabel="跳转"
        theme={theme}
        onConfirm={handleJumpToLine}
        onClose={() => setShowJumpModal(false)}
      />
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 20,
  },
  charProbe: {
    position: 'absolute',
    opacity: 0,
    left: -9999,
    top: -9999,
    fontFamily: 'monospace',
  },
  headerWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerRow: {
    minHeight: Math.max(AIHUB_LAYOUT.topBarHeight + 10, 54),
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  touchIconBtn: {
    minWidth: 46,
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  actionVisual: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 4,
    minHeight: 46,
    justifyContent: 'center',
  },
  title: {
    fontSize: 16,
    lineHeight: 21,
    fontWeight: '700',
  },
  meta: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 1,
    fontVariant: ['tabular-nums'],
  },
  toolbarWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  toolbarScrollContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    gap: 8,
  },
  togglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 34,
    paddingLeft: 10,
    paddingRight: 6,
    borderRadius: 10,
    borderWidth: 1,
    gap: 6,
  },
  togglePillLabel: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  switchStateBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    minWidth: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  switchStateText: {
    fontSize: 11,
    fontWeight: '700',
    lineHeight: 14,
  },
  fontSegment: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 34,
    borderRadius: 10,
    borderWidth: 1,
    overflow: 'hidden',
  },
  fontSegBtn: {
    minWidth: 36,
    minHeight: 32,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fontSegText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  fontSegValueBtn: {
    minWidth: 32,
    minHeight: 32,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fontSegValue: {
    fontSize: 11.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  fontSegDivider: {
    width: StyleSheet.hairlineWidth,
    height: 16,
  },
  contextStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 14,
    paddingRight: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    minHeight: 34,
    gap: 8,
  },
  pathCopyBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 34,
    gap: 6,
  },
  pathSubText: {
    flex: 1,
    fontSize: 12,
    fontFamily: 'monospace',
  },
  fileSizeTag: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums'],
  },
  selectedInfoBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 34,
    gap: 7,
  },
  selectedDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  selectedLineLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  selectedActionGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  copyLinePill: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 5,
  },
  copyLinePillText: {
    fontSize: 12,
    fontWeight: '600',
  },
  clearSelectionBtn: {
    width: 48,
    height: 48,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  degradedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  degradedBannerText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
  },
  enableHlBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    minHeight: 34,
    justifyContent: 'center',
  },
  findBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 12,
    paddingRight: 4,
    paddingVertical: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  findInputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    gap: 6,
  },
  findInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 6,
  },
  matchCount: {
    maxWidth: '42%',
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  findTouchBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  findNavVisual: {
    width: 34,
    height: 34,
    borderRadius: 9,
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
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  rowAccentBar: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 3,
  },
  gutter: {
    position: 'relative',
    paddingRight: 8,
    paddingLeft: 6,
    paddingVertical: ROW_PADDING_VERTICAL / 2,
    alignItems: 'flex-end',
    borderRightWidth: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
    justifyContent: 'flex-start',
  },
  stickyGutterWrap: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    zIndex: 2,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  gutterPressArea: {
    flex: 1,
    paddingRight: 8,
    paddingLeft: 6,
    paddingVertical: ROW_PADDING_VERTICAL / 2,
    alignItems: 'flex-end',
    justifyContent: 'flex-start',
  },
  stickyGutterShadow: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: -4,
    width: 4,
  },
  lineNum: {
    fontFamily: 'monospace',
    fontVariant: ['tabular-nums'],
  },
  codeCell: {
    paddingVertical: ROW_PADDING_VERTICAL / 2,
    justifyContent: 'center',
  },
  codeCellWrap: {
    flex: 1,
    minWidth: 0,
    flexShrink: 1,
  },
  codeCellNoWrap: {
    flexGrow: 1,
  },
  codeText: {
    fontFamily: 'monospace',
  },
});
