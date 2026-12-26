import assert from 'node:assert/strict';
import test from 'node:test';
import { highlightCodeLines } from '../src/core/codeHighlight.ts';
import {
  blendOpaqueHex,
  computeHorizontalMatchScrollX,
  computeMaxVisualColumns,
  computeReaderLayout,
  ensureTokensPreserveLine,
  estimateLineOffsetY,
  extractExactCopyLine,
  formatLineRangeSummary,
  formatReaderMetaLine,
  measureLineVisualColumns,
  measurePrefixVisualColumns,
  pickViewportAnchorLine,
  stripTrailingCr,
} from '../src/core/readerLayout.ts';

test('subtitle formats language and visible line range cleanly across edge cases', () => {
  assert.equal(formatLineRangeSummary(0, 0, 0), '0 行');
  assert.equal(formatLineRangeSummary(0, 0, 1), '第 1 / 1 行');
  assert.equal(formatLineRangeSummary(0, 39, 320), '1–40 / 320 行');
  assert.equal(formatLineRangeSummary(14, 14, 200), '第 15 / 200 行');
  assert.equal(formatLineRangeSummary(500, 600, 120), '第 120 / 120 行');
  assert.equal(formatReaderMetaLine('TypeScript', 19, 51, 480), 'TypeScript · 20–52 / 480 行');
  assert.equal(formatReaderMetaLine('', 0, 9, 10), '文件 · 1–10 / 10 行');
});

test('long URLs, Chinese comments, and tabs preserve exact verbatim text when highlighted and copied', () => {
  const mixedLines = [
    '\t// 中文注释：接口地址 https://api.example.com/v2/workspaces/1234567890/files?path=src/index.ts&raw=1',
    '\t\tconst url = "https://cdn.example.org/a/b/c/very-long-segment-without-breaks?foo=bar&lang=zh-CN"; // 说明\t对齐',
    '\treturn url;\r',
  ];

  // Raw single-line copy strips only CRLF trailing \r while keeping tabs, Chinese, and URLs untouched
  assert.equal(extractExactCopyLine(mixedLines, 0), mixedLines[0]);
  assert.equal(extractExactCopyLine(mixedLines, 1), mixedLines[1]);
  assert.equal(extractExactCopyLine(mixedLines, 2), '\treturn url;');
  assert.equal(extractExactCopyLine(mixedLines, 99), '');

  const cleaned = mixedLines.map(stripTrailingCr);
  const tokenized = highlightCodeLines(cleaned.join('\n'), 'typescript');
  cleaned.forEach((line, idx) => {
    const safeTokens = ensureTokensPreserveLine(line, tokenized[idx] ?? []);
    assert.equal(safeTokens.map(t => t.text).join(''), line);
  });

  // Guard falls back to plain verbatim line if tokens ever mismatch
  const corrupted = ensureTokensPreserveLine('\t中文\thttps://a.test', [{ text: '  中文  https://a.test', kind: 'plain' }]);
  assert.deepEqual(corrupted, [{ text: '\t中文\thttps://a.test', kind: 'plain' }]);
});

test('visual column width accounts for tabs, CJK comments, and long URLs without mutating text', () => {
  const asciiCols = measureLineVisualColumns('const x = 1;');
  const cjkCols = measureLineVisualColumns('// 中文注释');
  const tabCols = measureLineVisualColumns('\t\tcode', { tabSize: 8 });

  assert.equal(asciiCols, 12);
  // '// ' (3) + 4 CJK chars * 2 = 11
  assert.equal(cjkCols, 11);
  // two 8-col tabs + 'code' (4) = 20
  assert.equal(tabCols, 20);

  const mixed = '\t// 中文 https://example.com/very/long/url';
  assert.ok(measureLineVisualColumns(mixed, { tabSize: 8, cjkWidth: 2.05 }) > mixed.length);
  assert.equal(
    computeMaxVisualColumns(['short', mixed], { tabSize: 8, cjkWidth: 2 }),
    measureLineVisualColumns(mixed, { tabSize: 8, cjkWidth: 2 }),
  );
  assert.equal(measurePrefixVisualColumns('\t中文abc', 3, { tabSize: 4, cjkWidth: 2 }), 8);
});

test('narrow screens and large font scales prioritize code width and default to hiding line numbers unless overridden', () => {
  const desktopLike = computeReaderLayout({
    viewportWidth: 412,
    fontSize: 13,
    fontScale: 1,
    charWidth: 8,
    totalLines: 400,
    maxVisualColumns: 120,
    lineNumbersOverride: null,
  });
  assert.equal(desktopLike.isNarrow, false);
  assert.equal(desktopLike.defaultShowLineNumbers, true);
  assert.equal(desktopLike.showLineNumbers, true);
  assert.ok(desktopLike.activeGutterWidth >= 36);

  const veryNarrow = computeReaderLayout({
    viewportWidth: 320,
    fontSize: 14,
    fontScale: 1.2,
    charWidth: 9.5,
    totalLines: 1200,
    maxVisualColumns: 100,
    lineNumbersOverride: null,
  });
  assert.equal(veryNarrow.isNarrow, true);
  assert.equal(veryNarrow.defaultShowLineNumbers, false);
  assert.equal(veryNarrow.showLineNumbers, false);
  assert.equal(veryNarrow.activeGutterWidth, 0);
  assert.ok(veryNarrow.availableCodeWidth > veryNarrow.gutterWidth * 4);

  // User manual override restores line numbers even on narrow viewport
  const forcedOn = computeReaderLayout({
    viewportWidth: 320,
    fontSize: 14,
    fontScale: 1.2,
    charWidth: 9.5,
    totalLines: 1200,
    maxVisualColumns: 100,
    lineNumbersOverride: true,
  });
  assert.equal(forcedOn.showLineNumbers, true);
  assert.equal(forcedOn.activeGutterWidth, forcedOn.gutterWidth);

  // Large system font on 360dp phone also defaults to hiding line numbers to protect code area
  const largeFontNarrow = computeReaderLayout({
    viewportWidth: 360,
    fontSize: 15,
    fontScale: 1.4,
    charWidth: 11,
    totalLines: 500,
    maxVisualColumns: 80,
    lineNumbersOverride: null,
  });
  assert.equal(largeFontNarrow.defaultShowLineNumbers, false);
  assert.equal(largeFontNarrow.showLineNumbers, false);
});

test('viewport anchor preservation keeps selected, active-match, or top visible line anchored across wrap toggle', () => {
  // Prefer visible selected line
  const selectedAnchor = pickViewportAnchorLine({
    firstVisibleIndex: 80,
    lastVisibleIndex: 110,
    selectedLine: 92,
    activeMatchLine: 100,
    totalLines: 500,
  });
  assert.equal(selectedAnchor.index, 92);
  assert.ok(selectedAnchor.viewPosition >= 0.12 && selectedAnchor.viewPosition <= 0.45);

  // Fall back to visible active search match if selected line is off-screen
  const matchAnchor = pickViewportAnchorLine({
    firstVisibleIndex: 80,
    lastVisibleIndex: 110,
    selectedLine: 10,
    activeMatchLine: 98,
    totalLines: 500,
  });
  assert.deepEqual(matchAnchor, { index: 98, viewPosition: 0.35 });

  // Fall back to first visible line otherwise
  const topAnchor = pickViewportAnchorLine({
    firstVisibleIndex: 145,
    lastVisibleIndex: 175,
    selectedLine: null,
    activeMatchLine: null,
    totalLines: 500,
  });
  assert.deepEqual(topAnchor, { index: 145, viewPosition: 0.02 });

  // Y-offset estimate reflects wrapped expansion vs single-line horizontal scroll
  const lines = [
    'short line',
    'https://example.com/' + 'segment/'.repeat(20),
    'target line',
  ];
  const wrappedY = estimateLineOffsetY({
    lines,
    targetIndex: 2,
    softWrap: true,
    availableCodeWidth: 240,
    charWidth: 8,
    lineHeight: 20,
  });
  const unwrappedY = estimateLineOffsetY({
    lines,
    targetIndex: 2,
    softWrap: false,
    availableCodeWidth: 240,
    charWidth: 8,
    lineHeight: 20,
  });
  assert.ok(wrappedY > unwrappedY);
});

test('horizontal match scroll and opaque sticky gutter blending behave accurately', () => {
  const line = '\t// 中文注释 prefix ' + 'x'.repeat(60) + 'TARGET_TOKEN';
  const matchStart = line.indexOf('TARGET_TOKEN');
  const scrollX = computeHorizontalMatchScrollX({
    line,
    matchStart,
    charWidth: 8,
    viewportWidth: 360,
    activeGutterWidth: 44,
    codePaddingHorizontal: 10,
    horizontalContentWidth: 960,
  });
  assert.ok(scrollX > 350 && scrollX <= 600);

  // Opaque hex blend produces solid 6-digit hex colors for sticky gutter readability
  const darkSelectedGutter = blendOpaqueHex('#191C22', '#91A6FF', 0.15);
  const lightSelectedGutter = blendOpaqueHex('#FFFFFF', '#3859DB', 0.11);
  assert.match(darkSelectedGutter, /^#[0-9A-F]{6}$/);
  assert.match(lightSelectedGutter, /^#[0-9A-F]{6}$/);
  assert.notEqual(darkSelectedGutter, '#191C22');
  assert.notEqual(lightSelectedGutter, '#FFFFFF');
});
