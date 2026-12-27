export type MarkdownBlock =
  | { type: 'code'; lang: string; content: string; closed: boolean; startOffset: number; endOffset: number }
  | { type: 'heading'; level: number; content: string; startOffset: number; endOffset: number }
  | { type: 'quote'; content: string; startOffset: number; endOffset: number }
  | { type: 'hr'; startOffset: number; endOffset: number }
  | { type: 'list'; ordered: boolean; items: string[]; startOffset: number; endOffset: number }
  | { type: 'table'; headers: string[]; rows: string[][]; alignments: ('left' | 'center' | 'right')[]; startOffset: number; endOffset: number }
  | { type: 'paragraph'; content: string; startOffset: number; endOffset: number };

export interface IncrementalMarkdownState {
  source: string;
  blocks: MarkdownBlock[];
}

export type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'italic'; value: string }
  | { type: 'strike'; value: string }
  | { type: 'link'; label: string; target: string; isSafeWebUrl: boolean };

interface LineSlice {
  text: string;
  startOffset: number;
  endOffset: number;
}

function splitLinesWithOffsets(src: string, baseOffset = 0): LineSlice[] {
  const result: LineSlice[] = [];
  let lineStart = 0;
  for (let i = 0; i < src.length; i++) {
    if (src.charCodeAt(i) === 10) {
      const hasCr = i > lineStart && src.charCodeAt(i - 1) === 13;
      const textEnd = hasCr ? i - 1 : i;
      result.push({
        text: src.slice(lineStart, textEnd),
        startOffset: baseOffset + lineStart,
        endOffset: baseOffset + i + 1,
      });
      lineStart = i + 1;
    }
  }
  if (lineStart <= src.length) {
    const hasCr = src.length > lineStart && src.charCodeAt(src.length - 1) === 13;
    const textEnd = hasCr ? src.length - 1 : src.length;
    if (lineStart < src.length || result.length === 0) {
      result.push({
        text: src.slice(lineStart, textEnd),
        startOffset: baseOffset + lineStart,
        endOffset: baseOffset + src.length,
      });
    }
  }
  return result;
}

function matchOpeningFence(line: string): { char: '`' | '~'; length: number; lang: string } | null {
  const m = /^[ \t]{0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
  if (!m) return null;
  const marker = m[1];
  const char = marker[0] as '`' | '~';
  const info = m[2];
  // CommonMark: backtick fence info strings cannot contain backticks (prevents matching inline ```code```).
  if (char === '`' && info.includes('`')) return null;
  return {
    char,
    length: marker.length,
    lang: info.trim(),
  };
}

function isClosingFence(line: string, char: '`' | '~', minLength: number): boolean {
  const m = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!m) return false;
  return m[1][0] === char && m[1].length >= minLength;
}

function isStandaloneDetailsTagLine(line: string): boolean {
  return /^\s*<\/?(?:details|summary)(?:\s[^>]*)?>\s*$/i.test(line);
}

function isTableSeparatorLine(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function splitTableRow(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Clean simple HTML break/disclosure tags ONLY in ordinary prose text (never inside code fences or inline code).
 */
export function cleanProseHtmlTags(prose: string): string {
  return prose
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:details|summary)(?:\s[^>]*)?>/gi, '');
}

/**
 * Parse Markdown into blocks while preserving fenced code blocks character-for-character.
 * HTML tag normalization never runs before fence detection.
 */
export function parseMarkdownBlocks(src: string, baseOffset = 0): MarkdownBlock[] {
  if (!src) return [];
  const lines = splitLinesWithOffsets(src, baseOffset);
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const current = lines[i];
    const line = current.text;

    // 1. Fenced code block — recognized BEFORE any HTML tag normalization
    const fence = matchOpeningFence(line);
    if (fence) {
      const startOffset = current.startOffset;
      const codeStart = current.endOffset - baseOffset;
      let closed = false;
      i++;
      while (i < lines.length) {
        if (isClosingFence(lines[i].text, fence.char, fence.length)) {
          closed = true;
          i++;
          break;
        }
        i++;
      }
      const endOffset = i > 0 ? lines[i - 1].endOffset : current.endOffset;
      blocks.push({
        type: 'code',
        lang: fence.lang,
        content: src.slice(codeStart, closed ? lines[i - 1].startOffset - baseOffset : src.length),
        closed,
        startOffset,
        endOffset,
      });
      continue;
    }

    if (!line.trim() || isStandaloneDetailsTagLine(line)) {
      i++;
      continue;
    }

    // 2. Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push({
        type: 'hr',
        startOffset: current.startOffset,
        endOffset: current.endOffset,
      });
      i++;
      continue;
    }

    // 3. Heading
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length,
        content: heading[2].trim(),
        startOffset: current.startOffset,
        endOffset: current.endOffset,
      });
      i++;
      continue;
    }

    // 4. Blockquote
    if (/^>\s?/.test(line)) {
      const startOffset = current.startOffset;
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].text)) {
        qLines.push(lines[i].text.replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({
        type: 'quote',
        content: qLines.join('\n'),
        startOffset,
        endOffset: lines[i - 1].endOffset,
      });
      continue;
    }

    // 5. Pipe table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1].text)) {
      const startOffset = current.startOffset;
      const headers = splitTableRow(line);
      const alignments = splitTableRow(lines[i + 1].text).map(spec =>
        spec.endsWith(':') ? (spec.startsWith(':') ? 'center' : 'right') : 'left',
      );
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].text.includes('|') && lines[i].text.trim() && !matchOpeningFence(lines[i].text)) {
        rows.push(splitTableRow(lines[i].text));
        i++;
      }
      blocks.push({
        type: 'table',
        headers,
        alignments,
        rows,
        startOffset,
        endOffset: lines[i - 1].endOffset,
      });
      continue;
    }

    // 6. Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const startOffset = current.startOffset;
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i].text)) {
        items.push(lines[i].text.replace(/^\s*[-*+]\s+/, ''));
        i++;
      }
      blocks.push({
        type: 'list',
        ordered: false,
        items,
        startOffset,
        endOffset: lines[i - 1].endOffset,
      });
      continue;
    }

    // 7. Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const startOffset = current.startOffset;
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i].text)) {
        items.push(lines[i].text.replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      blocks.push({
        type: 'list',
        ordered: true,
        items,
        startOffset,
        endOffset: lines[i - 1].endOffset,
      });
      continue;
    }

    // 8. Paragraph
    const startOffset = current.startOffset;
    const pLines: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].text.trim() &&
      !isStandaloneDetailsTagLine(lines[i].text) &&
      !matchOpeningFence(lines[i].text) &&
      !/^#{1,6}\s+/.test(lines[i].text) &&
      !/^>\s?/.test(lines[i].text) &&
      !/^\s*[-*+]\s+/.test(lines[i].text) &&
      !/^\s*\d+\.\s+/.test(lines[i].text) &&
      !/^\s*([-*_])\1{2,}\s*$/.test(lines[i].text) &&
      !(lines[i].text.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1].text))
    ) {
      pLines.push(lines[i].text);
      i++;
    }
    blocks.push({
      type: 'paragraph',
      content: pLines.join('\n'),
      startOffset,
      endOffset: lines[i - 1].endOffset,
    });
  }

  return blocks;
}

/**
 * Incremental parser for streaming replies: reuses already-closed prefix blocks and only re-parses
 * the active tail, avoiding O(N^2) full-document re-parsing on every streaming delta.
 */
export function parseMarkdownBlocksIncremental(
  prev: IncrementalMarkdownState | null,
  nextSrc: string,
): IncrementalMarkdownState {
  if (prev && prev.source === nextSrc) {
    return prev;
  }

  if (prev && nextSrc.startsWith(prev.source) && prev.blocks.length >= 2) {
    // Freeze blocks up to the last block that is guaranteed closed and cannot merge with newly appended text.
    let safePrefixCount = 0;
    for (let k = prev.blocks.length - 2; k >= 0; k--) {
      const candidate = prev.blocks[k];
      const nextBlock = prev.blocks[k + 1];
      const isDefinitelyClosed =
        (candidate.type === 'code' && candidate.closed) ||
        candidate.type === 'heading' ||
        candidate.type === 'hr' ||
        prev.source.slice(candidate.endOffset, nextBlock.startOffset).includes('\n');
      if (isDefinitelyClosed) {
        safePrefixCount = k + 1;
        break;
      }
    }

    if (safePrefixCount > 0) {
      const tailStart = prev.blocks[safePrefixCount].startOffset;
      const tailBlocks = parseMarkdownBlocks(nextSrc.slice(tailStart), tailStart);
      return {
        source: nextSrc,
        blocks: [...prev.blocks.slice(0, safePrefixCount), ...tailBlocks],
      };
    }
  }

  return {
    source: nextSrc,
    blocks: parseMarkdownBlocks(nextSrc, 0),
  };
}

function isSafeWebUrl(target: string): boolean {
  return /^(?:https?:\/\/|mailto:)/i.test(target.trim());
}

/**
 * Tokenize inline Markdown while preserving inline code spans verbatim (single or multi-backtick).
 * HTML <br>/<details>/<summary> cleanup runs ONLY on plain text outside inline code spans.
 */
export function tokenizeInlineMarkdown(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let cursor = 0;
  const len = text.length;

  const pushProseSegment = (segment: string) => {
    if (!segment) return;
    const cleaned = cleanProseHtmlTags(segment);
    if (!cleaned) return;
    const regex = /(\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|\[[^\]]+\]\([^)\s]+\))/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(cleaned)) !== null) {
      if (match.index > last) {
        tokens.push({ type: 'text', value: cleaned.slice(last, match.index) });
      }
      const raw = match[0];
      if (raw.startsWith('**') || raw.startsWith('__')) {
        tokens.push({ type: 'bold', value: raw.slice(2, -2) });
      } else if (raw.startsWith('~~')) {
        tokens.push({ type: 'strike', value: raw.slice(2, -2) });
      } else if (raw.startsWith('*')) {
        tokens.push({ type: 'italic', value: raw.slice(1, -1) });
      } else if (raw.startsWith('[')) {
        const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(raw);
        if (lm) {
          tokens.push({
            type: 'link',
            label: lm[1],
            target: lm[2],
            isSafeWebUrl: isSafeWebUrl(lm[2]),
          });
        } else {
          tokens.push({ type: 'text', value: raw });
        }
      }
      last = match.index + raw.length;
    }
    if (last < cleaned.length) {
      tokens.push({ type: 'text', value: cleaned.slice(last) });
    }
  };

  let plainStart = 0;
  while (cursor < len) {
    if (text.charCodeAt(cursor) === 96) {
      // Count opening backticks
      let tickEnd = cursor;
      while (tickEnd < len && text.charCodeAt(tickEnd) === 96) tickEnd++;
      const tickCount = tickEnd - cursor;

      // Search for matching closing backticks of exact length
      let search = tickEnd;
      let foundStart = -1;
      while (search < len) {
        if (text.charCodeAt(search) === 96) {
          let closeEnd = search;
          while (closeEnd < len && text.charCodeAt(closeEnd) === 96) closeEnd++;
          if (closeEnd - search === tickCount) {
            foundStart = search;
            break;
          }
          search = closeEnd;
        } else {
          search++;
        }
      }

      if (foundStart !== -1) {
        if (cursor > plainStart) {
          pushProseSegment(text.slice(plainStart, cursor));
        }
        let codeContent = text.slice(tickEnd, foundStart);
        // CommonMark: strip one leading & trailing space if both present and content is not all spaces
        if (
          codeContent.length >= 2 &&
          codeContent.startsWith(' ') &&
          codeContent.endsWith(' ') &&
          codeContent.trim().length > 0
        ) {
          codeContent = codeContent.slice(1, -1);
        }
        tokens.push({ type: 'code', value: codeContent });
        cursor = foundStart + tickCount;
        plainStart = cursor;
        continue;
      }

      cursor = tickEnd;
      continue;
    }
    cursor++;
  }

  if (plainStart < len) {
    pushProseSegment(text.slice(plainStart));
  }

  return tokens;
}
