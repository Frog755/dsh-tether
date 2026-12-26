import type { CodeToken } from './codeHighlight.ts';

export interface VisibleLineRange {
  start: number;
  end: number;
}

export interface ReaderLayoutInput {
  viewportWidth: number;
  fontSize: number;
  fontScale: number;
  charWidth: number;
  totalLines: number;
  maxVisualColumns: number;
  lineNumbersOverride: boolean | null;
}

export interface ReaderLayoutMetrics {
  isNarrow: boolean;
  gutterWidth: number;
  defaultShowLineNumbers: boolean;
  showLineNumbers: boolean;
  activeGutterWidth: number;
  codePaddingHorizontal: number;
  availableCodeWidth: number;
  horizontalContentWidth: number;
  lineHeight: number;
}

export interface ViewportAnchorInput {
  firstVisibleIndex: number;
  lastVisibleIndex: number;
  selectedLine: number | null;
  activeMatchLine: number | null;
  totalLines: number;
}

export interface ViewportAnchorTarget {
  index: number;
  viewPosition: number;
}

/**
 * Returns true for CJK, fullwidth, Hangul, Kana, and wide emoji/symbol code points
 * that occupy roughly two monospace columns on mobile devices.
 */
export function isWideCodePoint(codePoint: number): boolean {
  if (codePoint < 0x1100) return false;
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) || // Hangul Jamo
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0x303e) || // CJK Radicals & Punctuation
    (codePoint >= 0x3040 && codePoint <= 0xa4cf) || // Kana, CJK Unified, Yi
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) || // Hangul Syllables
    (codePoint >= 0xf900 && codePoint <= 0xfaff) || // CJK Compatibility Ideographs
    (codePoint >= 0xfe10 && codePoint <= 0xfe6f) || // Vertical & CJK Compat Forms
    (codePoint >= 0xff01 && codePoint <= 0xff60) || // Fullwidth ASCII variants
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) || // Fullwidth symbols
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) || // Wide symbols & pictographs
    (codePoint >= 0x20000 && codePoint <= 0x3fffd) // CJK Extension B-G
  );
}

/**
 * Measures the approximate monospace visual column width of a prefix of `line`
 * without altering the underlying string (preserving raw tabs, CJK text, and URLs).
 */
export function measurePrefixVisualColumns(
  line: string,
  endCharIndex: number,
  options?: { tabSize?: number; cjkWidth?: number },
): number {
  const tabSize = Math.max(1, options?.tabSize ?? 4);
  const cjkWidth = options?.cjkWidth ?? 2;
  const limit = Math.max(0, Math.min(line.length, endCharIndex));
  let columns = 0;

  for (let i = 0; i < limit; i += 1) {
    const code = line.charCodeAt(i);
    if (code === 0x0d) continue; // Ignore CR in CRLF
    if (code === 0x09) {
      const remainder = columns % tabSize;
      columns += remainder === 0 ? tabSize : tabSize - remainder;
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < limit) {
      const next = line.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        columns += isWideCodePoint(cp) ? cjkWidth : 1;
        i += 1;
        continue;
      }
    }
    columns += isWideCodePoint(code) ? cjkWidth : 1;
  }

  return columns;
}

export function measureLineVisualColumns(
  line: string,
  options?: { tabSize?: number; cjkWidth?: number },
): number {
  return measurePrefixVisualColumns(line, line.length, options);
}

/**
 * Computes the maximum visual column width across all lines using conservative tab
 * and CJK metrics so horizontal scroll containers never clip or wrap mixed lines.
 */
export function computeMaxVisualColumns(
  lines: readonly string[],
  options?: { tabSize?: number; cjkWidth?: number },
): number {
  const tabSize = options?.tabSize ?? 8;
  const cjkWidth = options?.cjkWidth ?? 2.05;
  let max = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const cols = measureLineVisualColumns(lines[i], { tabSize, cjkWidth });
    if (cols > max) max = cols;
  }
  return max;
}

/**
 * Strips a trailing CR from a line produced by splitting on LF, while keeping tabs,
 * spaces, CJK comments, and long URLs byte-for-byte intact.
 */
export function stripTrailingCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/**
 * Extracts exact verbatim text for copying a single line (preserves tabs, CJK, URLs).
 */
export function extractExactCopyLine(rawLines: readonly string[], lineIndex: number): string {
  if (lineIndex < 0 || lineIndex >= rawLines.length) return '';
  return stripTrailingCr(rawLines[lineIndex]);
}

/**
 * Guarantees that tokenized spans concatenate to the exact original line text so
 * native selection copy always produces verbatim source content.
 */
export function ensureTokensPreserveLine(line: string, tokens: readonly CodeToken[]): CodeToken[] {
  if (tokens.length === 0) return [{ text: line, kind: 'plain' }];
  let joined = '';
  for (let i = 0; i < tokens.length; i += 1) {
    joined += tokens[i].text;
  }
  if (joined === line) {
    return tokens as CodeToken[];
  }
  return [{ text: line, kind: 'plain' }];
}

/**
 * Formats 1-based visible line range for the compact subtitle under the filename.
 */
export function formatLineRangeSummary(
  visibleStartIndex: number,
  visibleEndIndex: number,
  totalLines: number,
): string {
  if (totalLines <= 0) return '0 行';
  const start = Math.max(1, Math.min(totalLines, visibleStartIndex + 1));
  const end = Math.max(start, Math.min(totalLines, visibleEndIndex + 1));
  if (start === end) {
    return `第 ${start} / ${totalLines} 行`;
  }
  return `${start}–${end} / ${totalLines} 行`;
}

export function formatReaderMetaLine(
  languageLabel: string,
  visibleStartIndex: number,
  visibleEndIndex: number,
  totalLines: number,
): string {
  const cleanLang = languageLabel.trim() || '文件';
  return `${cleanLang} · ${formatLineRangeSummary(visibleStartIndex, visibleEndIndex, totalLines)}`;
}

/**
 * Computes responsive gutter width, narrow-screen line-number visibility default,
 * available code width, and horizontal scroll width.
 */
export function computeReaderLayout(input: ReaderLayoutInput): ReaderLayoutMetrics {
  const viewportWidth = Math.max(240, input.viewportWidth);
  const fontScale = Math.max(0.85, input.fontScale || 1);
  const charWidth = Math.max(4, input.charWidth);
  const effectiveViewport = viewportWidth / fontScale;
  const isNarrow = viewportWidth < 380 || effectiveViewport < 340;

  const digits = Math.max(2, String(Math.max(1, input.totalLines)).length);
  const gutterPad = isNarrow ? 12 : 16;
  const minGutter = isNarrow ? 30 : 36;
  const gutterWidth = Math.max(minGutter, Math.ceil(digits * charWidth) + gutterPad);

  const codePaddingHorizontal = isNarrow ? 8 : 10;
  const codeWidthWithGutter = viewportWidth - gutterWidth - codePaddingHorizontal * 2;
  const defaultShowLineNumbers = !(
    viewportWidth < 340 ||
    codeWidthWithGutter < 236 ||
    (viewportWidth < 380 && fontScale >= 1.35)
  );
  const showLineNumbers = input.lineNumbersOverride ?? defaultShowLineNumbers;
  const activeGutterWidth = showLineNumbers ? gutterWidth : 0;
  const availableCodeWidth = Math.max(120, viewportWidth - activeGutterWidth - codePaddingHorizontal * 2);

  const horizontalContentWidth = Math.max(
    viewportWidth,
    activeGutterWidth + Math.ceil(input.maxVisualColumns * charWidth) + codePaddingHorizontal * 2 + 56,
  );
  const lineHeight = Math.round(input.fontSize * 1.54);

  return {
    isNarrow,
    gutterWidth,
    defaultShowLineNumbers,
    showLineNumbers,
    activeGutterWidth,
    codePaddingHorizontal,
    availableCodeWidth,
    horizontalContentWidth,
    lineHeight,
  };
}

/**
 * Picks which line should stay anchored in the viewport across wrap, font-size,
 * or line-number layout transitions.
 */
export function pickViewportAnchorLine(input: ViewportAnchorInput): ViewportAnchorTarget {
  const maxIndex = Math.max(0, input.totalLines - 1);
  const first = Math.max(0, Math.min(maxIndex, input.firstVisibleIndex));
  const last = Math.max(first, Math.min(maxIndex, input.lastVisibleIndex));
  const span = Math.max(1, last - first);

  if (
    input.selectedLine !== null &&
    input.selectedLine >= first &&
    input.selectedLine <= last
  ) {
    const ratio = (input.selectedLine - first) / span;
    return {
      index: input.selectedLine,
      viewPosition: Math.max(0.12, Math.min(0.45, Number(ratio.toFixed(3)))),
    };
  }

  if (
    input.activeMatchLine !== null &&
    input.activeMatchLine >= first &&
    input.activeMatchLine <= last
  ) {
    return {
      index: input.activeMatchLine,
      viewPosition: 0.35,
    };
  }

  return {
    index: first,
    viewPosition: first === 0 ? 0 : 0.02,
  };
}

/**
 * Estimates vertical pixel offset for `targetIndex` so FlatList scroll restoration
 * lands accurately even when toggling softWrap on long files.
 */
export function estimateLineOffsetY(params: {
  lines: readonly string[];
  targetIndex: number;
  softWrap: boolean;
  availableCodeWidth: number;
  charWidth: number;
  lineHeight: number;
  rowPaddingVertical?: number;
  topPadding?: number;
}): number {
  const {
    lines,
    softWrap,
    availableCodeWidth,
    charWidth,
    lineHeight,
    rowPaddingVertical = 2,
    topPadding = 8,
  } = params;
  const clampedTarget = Math.max(0, Math.min(lines.length - 1, params.targetIndex));
  if (clampedTarget <= 0) return 0;

  if (!softWrap) {
    return topPadding + clampedTarget * (lineHeight + rowPaddingVertical);
  }

  const colsPerLine = Math.max(8, Math.floor(availableCodeWidth / Math.max(4, charWidth)));
  let totalVisualLines = 0;
  for (let i = 0; i < clampedTarget; i += 1) {
    const cols = measureLineVisualColumns(lines[i], { tabSize: 4, cjkWidth: 2 });
    const wrappedRows = Math.max(1, Math.ceil(cols / colsPerLine));
    totalVisualLines += wrappedRows;
  }
  return topPadding + totalVisualLines * lineHeight + clampedTarget * rowPaddingVertical;
}

/**
 * Computes horizontal scroll X so an in-file search match is clearly visible to the
 * right of the sticky line-number gutter, accounting for tabs and CJK prefixes.
 */
export function computeHorizontalMatchScrollX(params: {
  line: string;
  matchStart: number;
  charWidth: number;
  viewportWidth: number;
  activeGutterWidth: number;
  codePaddingHorizontal: number;
  horizontalContentWidth: number;
}): number {
  const prefixCols = measurePrefixVisualColumns(params.line, params.matchStart, {
    tabSize: 8,
    cjkWidth: 2.05,
  });
  const matchX = params.codePaddingHorizontal + prefixCols * params.charWidth;
  const visibleCodeWidth = Math.max(80, params.viewportWidth - params.activeGutterWidth);
  const desired = matchX - visibleCodeWidth * 0.35;
  const maxScrollX = Math.max(0, params.horizontalContentWidth - params.viewportWidth);
  return Math.max(0, Math.min(maxScrollX, Math.round(desired)));
}

/**
 * Blends a hex tint onto an opaque hex base color and returns an opaque #RRGGBB color.
 * Ensures sticky line-number gutters never allow horizontally scrolled code to bleed through.
 */
export function blendOpaqueHex(baseHex: string, tintHex: string, alpha: number): string {
  const parse = (hex: string): [number, number, number] | null => {
    const clean = hex.trim().replace('#', '');
    if (clean.length === 3) {
      const r = parseInt(clean[0] + clean[0], 16);
      const g = parseInt(clean[1] + clean[1], 16);
      const b = parseInt(clean[2] + clean[2], 16);
      return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
    }
    if (clean.length === 6) {
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
    }
    return null;
  };

  const base = parse(baseHex);
  const tint = parse(tintHex);
  if (!base || !tint) return baseHex;
  const a = Math.max(0, Math.min(1, alpha));
  const mix = (bVal: number, tVal: number) =>
    Math.round(bVal * (1 - a) + tVal * a)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${mix(base[0], tint[0])}${mix(base[1], tint[1])}${mix(base[2], tint[2])}`;
}
