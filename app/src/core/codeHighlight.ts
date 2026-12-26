import type { HighlightLanguage } from './fileUtils.ts';
import type { ThemeMode } from './types.ts';

export type CodeTokenKind =
  | 'plain'
  | 'keyword'
  | 'type'
  | 'string'
  | 'number'
  | 'comment'
  | 'property'
  | 'function'
  | 'punctuation'
  | 'tag'
  | 'variable';

export interface CodeToken {
  text: string;
  kind: CodeTokenKind;
}

export interface SearchSegment {
  text: string;
  kind: CodeTokenKind;
  matchIndex: number | null;
}

export interface CodeMatchLocation {
  lineIndex: number;
  start: number;
  end: number;
}

export interface SyntaxPalette {
  plain: string;
  keyword: string;
  type: string;
  string: string;
  number: string;
  comment: string;
  property: string;
  function: string;
  punctuation: string;
  tag: string;
  variable: string;
  matchBg: string;
  activeMatchBg: string;
  activeMatchText: string;
}

const DARK_PALETTE: SyntaxPalette = {
  plain: '#E6EDF3',
  keyword: '#FF7B72',
  type: '#FFA657',
  string: '#A5D6FF',
  number: '#79C0FF',
  comment: '#8B949E',
  property: '#79C0FF',
  function: '#D2A8FF',
  punctuation: '#9DA5B4',
  tag: '#7EE787',
  variable: '#FFA657',
  matchBg: 'rgba(245, 158, 11, 0.28)',
  activeMatchBg: '#F59E0B',
  activeMatchText: '#111111',
};

const LIGHT_PALETTE: SyntaxPalette = {
  plain: '#1F2328',
  keyword: '#CF222E',
  type: '#953800',
  string: '#0A3069',
  number: '#0550AE',
  comment: '#6E7781',
  property: '#0550AE',
  function: '#8250DF',
  punctuation: '#57606A',
  tag: '#116329',
  variable: '#953800',
  matchBg: 'rgba(245, 158, 11, 0.26)',
  activeMatchBg: '#D97706',
  activeMatchText: '#FFFFFF',
};

export function getSyntaxPalette(mode: ThemeMode): SyntaxPalette {
  return mode === 'light' ? LIGHT_PALETTE : DARK_PALETTE;
}

const KEYWORDS_BY_LANG: Partial<Record<HighlightLanguage, Set<string>>> = {
  typescript: new Set([
    'import', 'export', 'from', 'default', 'as', 'type', 'interface', 'enum', 'namespace',
    'const', 'let', 'var', 'function', 'class', 'extends', 'implements', 'abstract',
    'return', 'if', 'else', 'switch', 'case', 'for', 'while', 'do', 'break', 'continue',
    'try', 'catch', 'finally', 'throw', 'new', 'delete', 'typeof', 'instanceof', 'keyof',
    'in', 'of', 'async', 'await', 'yield', 'void', 'readonly', 'private', 'protected',
    'public', 'static', 'get', 'set', 'true', 'false', 'null', 'undefined', 'this', 'super',
  ]),
  javascript: new Set([
    'import', 'export', 'from', 'default', 'as', 'const', 'let', 'var', 'function', 'class',
    'extends', 'return', 'if', 'else', 'switch', 'case', 'for', 'while', 'do', 'break',
    'continue', 'try', 'catch', 'finally', 'throw', 'new', 'delete', 'typeof', 'instanceof',
    'in', 'of', 'async', 'await', 'yield', 'void', 'static', 'get', 'set', 'true', 'false',
    'null', 'undefined', 'this', 'super',
  ]),
  python: new Set([
    'import', 'from', 'as', 'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while',
    'break', 'continue', 'pass', 'try', 'except', 'finally', 'raise', 'with', 'yield',
    'lambda', 'async', 'await', 'in', 'is', 'not', 'and', 'or', 'global', 'nonlocal',
    'del', 'assert', 'True', 'False', 'None', 'self',
  ]),
  go: new Set([
    'package', 'import', 'func', 'type', 'struct', 'interface', 'map', 'chan', 'var', 'const',
    'return', 'if', 'else', 'switch', 'case', 'default', 'for', 'range', 'break', 'continue',
    'go', 'defer', 'select', 'fallthrough', 'true', 'false', 'nil', 'iota',
  ]),
  rust: new Set([
    'use', 'mod', 'pub', 'crate', 'fn', 'struct', 'enum', 'trait', 'impl', 'type', 'let',
    'mut', 'const', 'static', 'ref', 'move', 'return', 'if', 'else', 'match', 'for', 'in',
    'while', 'loop', 'break', 'continue', 'async', 'await', 'unsafe', 'where', 'as', 'self',
    'Self', 'true', 'false', 'Some', 'None', 'Ok', 'Err',
  ]),
  java: new Set([
    'package', 'import', 'public', 'private', 'protected', 'class', 'interface', 'enum',
    'extends', 'implements', 'static', 'final', 'abstract', 'void', 'return', 'if', 'else',
    'switch', 'case', 'default', 'for', 'while', 'do', 'break', 'continue', 'try', 'catch',
    'finally', 'throw', 'throws', 'new', 'this', 'super', 'true', 'false', 'null', 'record',
  ]),
  kotlin: new Set([
    'package', 'import', 'fun', 'val', 'var', 'class', 'object', 'interface', 'data', 'sealed',
    'enum', 'override', 'open', 'private', 'public', 'internal', 'protected', 'companion',
    'return', 'if', 'else', 'when', 'for', 'in', 'while', 'do', 'break', 'continue', 'try',
    'catch', 'finally', 'throw', 'is', 'as', 'suspend', 'true', 'false', 'null', 'this', 'super',
  ]),
  c: new Set([
    'include', 'define', 'ifdef', 'ifndef', 'endif', 'struct', 'union', 'enum', 'typedef',
    'const', 'static', 'extern', 'inline', 'void', 'int', 'long', 'short', 'char', 'float',
    'double', 'bool', 'auto', 'class', 'namespace', 'template', 'typename', 'public', 'private',
    'protected', 'virtual', 'override', 'return', 'if', 'else', 'switch', 'case', 'default',
    'for', 'while', 'do', 'break', 'continue', 'sizeof', 'new', 'delete', 'true', 'false', 'nullptr', 'NULL',
  ]),
  swift: new Set([
    'import', 'func', 'let', 'var', 'struct', 'class', 'enum', 'protocol', 'extension',
    'public', 'private', 'internal', 'fileprivate', 'static', 'override', 'return', 'if',
    'else', 'guard', 'switch', 'case', 'default', 'for', 'in', 'while', 'repeat', 'break',
    'continue', 'try', 'catch', 'throw', 'throws', 'async', 'await', 'true', 'false', 'nil', 'self',
  ]),
  shell: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case',
    'esac', 'function', 'local', 'export', 'unset', 'readonly', 'return', 'exit', 'trap',
    'set', 'shift', 'source', 'true', 'false', 'FROM', 'RUN', 'CMD', 'COPY', 'ADD', 'ENV',
    'WORKDIR', 'EXPOSE', 'ENTRYPOINT', 'ARG',
  ]),
  sql: new Set([
    'SELECT', 'FROM', 'WHERE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'ON', 'AS', 'AND',
    'OR', 'NOT', 'IN', 'IS', 'NULL', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE',
    'CREATE', 'TABLE', 'ALTER', 'DROP', 'INDEX', 'GROUP', 'BY', 'ORDER', 'LIMIT', 'OFFSET',
    'HAVING', 'DISTINCT', 'UNION', 'ALL', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
    'select', 'from', 'where', 'join', 'left', 'right', 'inner', 'outer', 'on', 'as', 'and',
    'or', 'not', 'in', 'is', 'null', 'insert', 'into', 'values', 'update', 'set', 'delete',
    'create', 'table', 'alter', 'drop', 'index', 'group', 'by', 'order', 'limit', 'offset',
    'having', 'distinct', 'union', 'all', 'case', 'when', 'then', 'else', 'end',
  ]),
};

function usesHashComment(lang: HighlightLanguage): boolean {
  return lang === 'python' || lang === 'shell' || lang === 'yaml' || lang === 'toml';
}

function usesSlashComment(lang: HighlightLanguage): boolean {
  return (
    lang === 'typescript' ||
    lang === 'javascript' ||
    lang === 'go' ||
    lang === 'rust' ||
    lang === 'java' ||
    lang === 'kotlin' ||
    lang === 'c' ||
    lang === 'swift' ||
    lang === 'css' ||
    lang === 'json'
  );
}

function pushToken(out: CodeToken[], text: string, kind: CodeTokenKind) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
  } else {
    out.push({ text, kind });
  }
}

function tokenizeMarkdownLine(line: string): CodeToken[] {
  if (/^\s*#{1,6}\s/.test(line)) return [{ text: line, kind: 'keyword' }];
  if (/^\s*(```|~~~)/.test(line)) return [{ text: line, kind: 'comment' }];
  if (/^\s*>/.test(line)) return [{ text: line, kind: 'comment' }];
  const out: CodeToken[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(line)) !== null) {
    if (m.index > last) pushToken(out, line.slice(last, m.index), 'plain');
    const chunk = m[0];
    if (chunk.startsWith('`')) pushToken(out, chunk, 'string');
    else if (chunk.startsWith('**')) pushToken(out, chunk, 'type');
    else pushToken(out, chunk, 'property');
    last = regex.lastIndex;
  }
  if (last < line.length) pushToken(out, line.slice(last), 'plain');
  return out.length > 0 ? out : [{ text: line, kind: 'plain' }];
}

function tokenizeJsonLine(line: string): CodeToken[] {
  const out: CodeToken[] = [];
  const regex = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\/\/.*$/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(line)) !== null) {
    if (m.index > last) pushToken(out, line.slice(last, m.index), 'plain');
    const full = m[0];
    if (full.startsWith('//')) {
      pushToken(out, full, 'comment');
    } else if (m[1]) {
      pushToken(out, m[1], m[2] ? 'property' : 'string');
      if (m[2]) pushToken(out, m[2], 'punctuation');
    } else if (m[3]) {
      pushToken(out, m[3], 'keyword');
    } else {
      pushToken(out, full, 'number');
    }
    last = regex.lastIndex;
  }
  if (last < line.length) pushToken(out, line.slice(last), 'plain');
  return out.length > 0 ? out : [{ text: line, kind: 'plain' }];
}

function tokenizeYamlOrTomlLine(line: string): CodeToken[] {
  if (/^\s*#/.test(line)) return [{ text: line, kind: 'comment' }];
  if (/^\s*\[[^\]]+\]\s*$/.test(line)) return [{ text: line, kind: 'type' }];
  const m = /^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(\s*[:=])(.*)$/.exec(line);
  if (!m) return [{ text: line, kind: 'plain' }];
  const out: CodeToken[] = [];
  if (m[1]) pushToken(out, m[1], 'punctuation');
  pushToken(out, m[2], 'property');
  pushToken(out, m[3], 'punctuation');
  const rest = m[4];
  const hashIdx = rest.indexOf(' #');
  const valPart = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest;
  const commentPart = hashIdx >= 0 ? rest.slice(hashIdx) : '';
  const trimmed = valPart.trim();
  if (/^(true|false|null|yes|no|~)$/i.test(trimmed)) {
    pushToken(out, valPart, 'keyword');
  } else if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    pushToken(out, valPart, 'number');
  } else if (/^["'].*["']$/.test(trimmed)) {
    pushToken(out, valPart, 'string');
  } else {
    pushToken(out, valPart, 'plain');
  }
  if (commentPart) pushToken(out, commentPart, 'comment');
  return out;
}

function tokenizeHtmlLine(line: string, inBlockComment: boolean): { tokens: CodeToken[]; inBlockComment: boolean } {
  const out: CodeToken[] = [];
  let i = 0;
  let inComment = inBlockComment;
  while (i < line.length) {
    if (inComment) {
      const end = line.indexOf('-->', i);
      if (end === -1) {
        pushToken(out, line.slice(i), 'comment');
        return { tokens: out, inBlockComment: true };
      }
      pushToken(out, line.slice(i, end + 3), 'comment');
      i = end + 3;
      inComment = false;
      continue;
    }
    if (line.startsWith('<!--', i)) {
      inComment = true;
      continue;
    }
    if (line[i] === '<') {
      const close = line.indexOf('>', i);
      if (close === -1) {
        pushToken(out, line.slice(i), 'tag');
        break;
      }
      const tagStr = line.slice(i, close + 1);
      const tagMatch = /^(<\/?[A-Za-z0-9:_-]+)([\s\S]*?)(\/?>)$/.exec(tagStr);
      if (tagMatch) {
        pushToken(out, tagMatch[1], 'tag');
        const attrs = tagMatch[2];
        const attrRe = /([A-Za-z0-9:_-]+)(=)("[^"]*"|'[^']*')/g;
        let last = 0;
        let am: RegExpExecArray | null;
        while ((am = attrRe.exec(attrs)) !== null) {
          if (am.index > last) pushToken(out, attrs.slice(last, am.index), 'plain');
          pushToken(out, am[1], 'property');
          pushToken(out, am[2], 'punctuation');
          pushToken(out, am[3], 'string');
          last = attrRe.lastIndex;
        }
        if (last < attrs.length) pushToken(out, attrs.slice(last), 'plain');
        pushToken(out, tagMatch[3], 'tag');
      } else {
        pushToken(out, tagStr, 'tag');
      }
      i = close + 1;
      continue;
    }
    const nextLt = line.indexOf('<', i);
    if (nextLt === -1) {
      pushToken(out, line.slice(i), 'plain');
      break;
    }
    pushToken(out, line.slice(i, nextLt), 'plain');
    i = nextLt;
  }
  return { tokens: out.length > 0 ? out : [{ text: line, kind: 'plain' }], inBlockComment: inComment };
}

/**
 * Offline syntax highlighting with cross-line comment handling and a plain-text fallback.
 */
export function highlightCodeLines(content: string, language: HighlightLanguage): CodeToken[][] {
  const lines = content.split('\n');
  if (language === 'plain' || content.length > 1_048_576 || lines.some(line => line.length > 16_384)) {
    return lines.map(line => [{ text: line, kind: 'plain' }]);
  }
  if (language === 'markdown') {
    return lines.map(tokenizeMarkdownLine);
  }
  if (language === 'json') {
    return lines.map(tokenizeJsonLine);
  }
  if (language === 'yaml' || language === 'toml') {
    return lines.map(tokenizeYamlOrTomlLine);
  }
  if (language === 'html') {
    let inHtmlComment = false;
    return lines.map(line => {
      const res = tokenizeHtmlLine(line, inHtmlComment);
      inHtmlComment = res.inBlockComment;
      return res.tokens;
    });
  }

  const keywords = KEYWORDS_BY_LANG[language] ?? new Set<string>();
  const slashComments = usesSlashComment(language);
  const hashComments = usesHashComment(language);
  const sqlComments = language === 'sql';

  let inBlockComment = false;
  return lines.map(line => {
    const out: CodeToken[] = [];
    let i = 0;
    const n = line.length;

    while (i < n) {
      if (inBlockComment) {
        const end = line.indexOf('*/', i);
        if (end === -1) {
          pushToken(out, line.slice(i), 'comment');
          i = n;
          break;
        }
        pushToken(out, line.slice(i, end + 2), 'comment');
        i = end + 2;
        inBlockComment = false;
        continue;
      }

      const ch = line[i];
      const next = line[i + 1];

      if (slashComments && ch === '/' && next === '*') {
        inBlockComment = true;
        const end = line.indexOf('*/', i + 2);
        if (end === -1) {
          pushToken(out, line.slice(i), 'comment');
          i = n;
        } else {
          pushToken(out, line.slice(i, end + 2), 'comment');
          i = end + 2;
          inBlockComment = false;
        }
        continue;
      }

      if (slashComments && ch === '/' && next === '/') {
        pushToken(out, line.slice(i), 'comment');
        break;
      }

      if (hashComments && ch === '#') {
        pushToken(out, line.slice(i), 'comment');
        break;
      }

      if (sqlComments && ch === '-' && next === '-') {
        pushToken(out, line.slice(i), 'comment');
        break;
      }

      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = ch;
        let j = i + 1;
        while (j < n) {
          if (line[j] === '\\') {
            j += 2;
            continue;
          }
          if (line[j] === quote) {
            j += 1;
            break;
          }
          j += 1;
        }
        pushToken(out, line.slice(i, j), 'string');
        i = j;
        continue;
      }

      if (language === 'shell' && ch === '$') {
        const vm = /^\$(?:\{[^}]+\}|[A-Za-z0-9_?@#*$!-]+)/.exec(line.slice(i));
        if (vm) {
          pushToken(out, vm[0], 'variable');
          i += vm[0].length;
          continue;
        }
      }

      if ((language === 'python' || language === 'typescript' || language === 'java' || language === 'kotlin') && ch === '@') {
        const dm = /^@[A-Za-z_][A-Za-z0-9_]*/.exec(line.slice(i));
        if (dm) {
          pushToken(out, dm[0], 'function');
          i += dm[0].length;
          continue;
        }
      }

      if (language === 'css' && ch === '#') {
        const hm = /^#[0-9a-fA-F]{3,8}\b/.exec(line.slice(i));
        if (hm) {
          pushToken(out, hm[0], 'number');
          i += hm[0].length;
          continue;
        }
      }

      if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
        const nm = /^(?:0x[0-9a-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?(?:px|rem|em|%|ms|s)?)/.exec(
          line.slice(i),
        );
        if (nm) {
          pushToken(out, nm[0], 'number');
          i += nm[0].length;
          continue;
        }
      }

      if (/[A-Za-z_$]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_$-]/.test(line[j])) {
          if (line[j] === '-' && language !== 'css') break;
          j += 1;
        }
        const word = line.slice(i, j);
        let kind: CodeTokenKind = 'plain';
        if (keywords.has(word)) {
          kind = 'keyword';
        } else if (language === 'css' && line[j] === ':') {
          kind = 'property';
        } else if (line[j] === '(') {
          kind = 'function';
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) {
          kind = 'type';
        }
        pushToken(out, word, kind);
        i = j;
        continue;
      }

      pushToken(out, ch, /[{}()[\].,;:=<>!&|+\-*/?~^]/.test(ch) ? 'punctuation' : 'plain');
      i += 1;
    }

    return out.length > 0 ? out : [{ text: '', kind: 'plain' }];
  });
}

export function findCodeMatches(lines: string[], rawQuery: string): CodeMatchLocation[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];
  const matches: CodeMatchLocation[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const lower = lines[lineIndex].toLowerCase();
    let offset = 0;
    while (offset <= lower.length - q.length) {
      const idx = lower.indexOf(q, offset);
      if (idx === -1) break;
      matches.push({ lineIndex, start: idx, end: idx + q.length });
      offset = idx + q.length;
    }
  }
  return matches;
}

/**
 * Splits syntax tokens along case-insensitive search match spans so search highlights
 * compose cleanly on top of syntax colors.
 */
export function applySearchHighlights(
  tokens: CodeToken[],
  lineMatches: Array<{ start: number; end: number; globalIndex: number }>,
): SearchSegment[] {
  if (lineMatches.length === 0) {
    return tokens.map(t => ({ text: t.text, kind: t.kind, matchIndex: null }));
  }
  const out: SearchSegment[] = [];
  let cursor = 0;
  let mIdx = 0;

  for (const token of tokens) {
    const tStart = cursor;
    const tEnd = cursor + token.text.length;
    let pos = tStart;

    while (mIdx < lineMatches.length && lineMatches[mIdx].end <= tStart) {
      mIdx += 1;
    }

    let scan = mIdx;
    while (scan < lineMatches.length && lineMatches[scan].start < tEnd) {
      const m = lineMatches[scan];
      if (m.start > pos) {
        out.push({
          text: token.text.slice(pos - tStart, m.start - tStart),
          kind: token.kind,
          matchIndex: null,
        });
      }
      const overlapStart = Math.max(pos, m.start);
      const overlapEnd = Math.min(tEnd, m.end);
      if (overlapEnd > overlapStart) {
        out.push({
          text: token.text.slice(overlapStart - tStart, overlapEnd - tStart),
          kind: token.kind,
          matchIndex: m.globalIndex,
        });
      }
      pos = overlapEnd;
      if (m.end <= tEnd) {
        scan += 1;
      } else {
        break;
      }
    }

    if (pos < tEnd) {
      out.push({
        text: token.text.slice(pos - tStart),
        kind: token.kind,
        matchIndex: null,
      });
    }
    cursor = tEnd;
  }

  return out;
}
