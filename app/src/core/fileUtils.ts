import { BridgeApiError } from './client.ts';

export type FileVisualKind =
  | 'dir'
  | 'code'
  | 'config'
  | 'doc'
  | 'style'
  | 'shell'
  | 'image'
  | 'env'
  | 'lock'
  | 'archive'
  | 'text';

export type HighlightLanguage =
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'go'
  | 'rust'
  | 'java'
  | 'kotlin'
  | 'c'
  | 'swift'
  | 'shell'
  | 'json'
  | 'yaml'
  | 'toml'
  | 'markdown'
  | 'html'
  | 'css'
  | 'sql'
  | 'plain';

export interface FileClassification {
  visualKind: FileVisualKind;
  language: HighlightLanguage;
  languageLabel: string;
  /** Light/dark friendly accent color for semantic file iconography. */
  accentDark: string;
  accentLight: string;
}

export interface BreadcrumbSegment {
  label: string;
  subpath: string;
}

export type FileReadFailureKind = 'too-large' | 'binary' | 'not-found' | 'forbidden' | 'error';

export interface FileReadFailure {
  kind: FileReadFailureKind;
  title: string;
  detail: string;
  rawMessage: string;
}

const EXACT_NAME_MAP: Record<string, FileClassification> = {
  'package.json': {
    visualKind: 'config',
    language: 'json',
    languageLabel: 'JSON',
    accentDark: '#F59E0B',
    accentLight: '#D97706',
  },
  'package-lock.json': {
    visualKind: 'lock',
    language: 'json',
    languageLabel: 'Lockfile',
    accentDark: '#9CA3AF',
    accentLight: '#6B7280',
  },
  'yarn.lock': {
    visualKind: 'lock',
    language: 'yaml',
    languageLabel: 'Lockfile',
    accentDark: '#9CA3AF',
    accentLight: '#6B7280',
  },
  'pnpm-lock.yaml': {
    visualKind: 'lock',
    language: 'yaml',
    languageLabel: 'Lockfile',
    accentDark: '#9CA3AF',
    accentLight: '#6B7280',
  },
  'cargo.lock': {
    visualKind: 'lock',
    language: 'toml',
    languageLabel: 'Lockfile',
    accentDark: '#9CA3AF',
    accentLight: '#6B7280',
  },
  dockerfile: {
    visualKind: 'shell',
    language: 'shell',
    languageLabel: 'Dockerfile',
    accentDark: '#38BDF8',
    accentLight: '#0284C7',
  },
  makefile: {
    visualKind: 'shell',
    language: 'shell',
    languageLabel: 'Makefile',
    accentDark: '#F97316',
    accentLight: '#EA580C',
  },
  '.gitignore': {
    visualKind: 'config',
    language: 'shell',
    languageLabel: 'Git Ignore',
    accentDark: '#94A3B8',
    accentLight: '#64748B',
  },
};

const EXT_MAP: Record<string, FileClassification> = {
  ts: {
    visualKind: 'code',
    language: 'typescript',
    languageLabel: 'TypeScript',
    accentDark: '#60A5FA',
    accentLight: '#2563EB',
  },
  tsx: {
    visualKind: 'code',
    language: 'typescript',
    languageLabel: 'TSX',
    accentDark: '#60A5FA',
    accentLight: '#2563EB',
  },
  mts: {
    visualKind: 'code',
    language: 'typescript',
    languageLabel: 'TypeScript',
    accentDark: '#60A5FA',
    accentLight: '#2563EB',
  },
  cts: {
    visualKind: 'code',
    language: 'typescript',
    languageLabel: 'TypeScript',
    accentDark: '#60A5FA',
    accentLight: '#2563EB',
  },
  js: {
    visualKind: 'code',
    language: 'javascript',
    languageLabel: 'JavaScript',
    accentDark: '#FACC15',
    accentLight: '#CA8A04',
  },
  jsx: {
    visualKind: 'code',
    language: 'javascript',
    languageLabel: 'JSX',
    accentDark: '#FACC15',
    accentLight: '#CA8A04',
  },
  mjs: {
    visualKind: 'code',
    language: 'javascript',
    languageLabel: 'JavaScript',
    accentDark: '#FACC15',
    accentLight: '#CA8A04',
  },
  cjs: {
    visualKind: 'code',
    language: 'javascript',
    languageLabel: 'JavaScript',
    accentDark: '#FACC15',
    accentLight: '#CA8A04',
  },
  py: {
    visualKind: 'code',
    language: 'python',
    languageLabel: 'Python',
    accentDark: '#38BDF8',
    accentLight: '#0284C7',
  },
  go: {
    visualKind: 'code',
    language: 'go',
    languageLabel: 'Go',
    accentDark: '#22D3EE',
    accentLight: '#0891B2',
  },
  rs: {
    visualKind: 'code',
    language: 'rust',
    languageLabel: 'Rust',
    accentDark: '#FB923C',
    accentLight: '#EA580C',
  },
  java: {
    visualKind: 'code',
    language: 'java',
    languageLabel: 'Java',
    accentDark: '#F87171',
    accentLight: '#DC2626',
  },
  kt: {
    visualKind: 'code',
    language: 'kotlin',
    languageLabel: 'Kotlin',
    accentDark: '#C084FC',
    accentLight: '#9333EA',
  },
  kts: {
    visualKind: 'code',
    language: 'kotlin',
    languageLabel: 'Kotlin',
    accentDark: '#C084FC',
    accentLight: '#9333EA',
  },
  c: {
    visualKind: 'code',
    language: 'c',
    languageLabel: 'C',
    accentDark: '#93C5FD',
    accentLight: '#2563EB',
  },
  h: {
    visualKind: 'code',
    language: 'c',
    languageLabel: 'C/C++ Header',
    accentDark: '#A78BFA',
    accentLight: '#7C3AED',
  },
  cc: {
    visualKind: 'code',
    language: 'c',
    languageLabel: 'C++',
    accentDark: '#93C5FD',
    accentLight: '#2563EB',
  },
  cpp: {
    visualKind: 'code',
    language: 'c',
    languageLabel: 'C++',
    accentDark: '#93C5FD',
    accentLight: '#2563EB',
  },
  hpp: {
    visualKind: 'code',
    language: 'c',
    languageLabel: 'C++ Header',
    accentDark: '#A78BFA',
    accentLight: '#7C3AED',
  },
  swift: {
    visualKind: 'code',
    language: 'swift',
    languageLabel: 'Swift',
    accentDark: '#FB923C',
    accentLight: '#EA580C',
  },
  sh: {
    visualKind: 'shell',
    language: 'shell',
    languageLabel: 'Shell',
    accentDark: '#4ADE80',
    accentLight: '#16A34A',
  },
  bash: {
    visualKind: 'shell',
    language: 'shell',
    languageLabel: 'Bash',
    accentDark: '#4ADE80',
    accentLight: '#16A34A',
  },
  zsh: {
    visualKind: 'shell',
    language: 'shell',
    languageLabel: 'Zsh',
    accentDark: '#4ADE80',
    accentLight: '#16A34A',
  },
  json: {
    visualKind: 'config',
    language: 'json',
    languageLabel: 'JSON',
    accentDark: '#F59E0B',
    accentLight: '#D97706',
  },
  jsonc: {
    visualKind: 'config',
    language: 'json',
    languageLabel: 'JSONC',
    accentDark: '#F59E0B',
    accentLight: '#D97706',
  },
  yml: {
    visualKind: 'config',
    language: 'yaml',
    languageLabel: 'YAML',
    accentDark: '#F472B6',
    accentLight: '#DB2777',
  },
  yaml: {
    visualKind: 'config',
    language: 'yaml',
    languageLabel: 'YAML',
    accentDark: '#F472B6',
    accentLight: '#DB2777',
  },
  toml: {
    visualKind: 'config',
    language: 'toml',
    languageLabel: 'TOML',
    accentDark: '#A3A3A3',
    accentLight: '#525252',
  },
  ini: {
    visualKind: 'config',
    language: 'toml',
    languageLabel: 'INI',
    accentDark: '#A3A3A3',
    accentLight: '#525252',
  },
  gradle: {
    visualKind: 'config',
    language: 'java',
    languageLabel: 'Gradle',
    accentDark: '#34D399',
    accentLight: '#059669',
  },
  md: {
    visualKind: 'doc',
    language: 'markdown',
    languageLabel: 'Markdown',
    accentDark: '#818CF8',
    accentLight: '#4F46E5',
  },
  mdx: {
    visualKind: 'doc',
    language: 'markdown',
    languageLabel: 'MDX',
    accentDark: '#818CF8',
    accentLight: '#4F46E5',
  },
  txt: {
    visualKind: 'doc',
    language: 'plain',
    languageLabel: 'Text',
    accentDark: '#9CA3AF',
    accentLight: '#6B7280',
  },
  log: {
    visualKind: 'doc',
    language: 'plain',
    languageLabel: 'Log',
    accentDark: '#9CA3AF',
    accentLight: '#6B7280',
  },
  html: {
    visualKind: 'style',
    language: 'html',
    languageLabel: 'HTML',
    accentDark: '#FB923C',
    accentLight: '#EA580C',
  },
  xml: {
    visualKind: 'config',
    language: 'html',
    languageLabel: 'XML',
    accentDark: '#FB923C',
    accentLight: '#EA580C',
  },
  svg: {
    visualKind: 'image',
    language: 'html',
    languageLabel: 'SVG',
    accentDark: '#F472B6',
    accentLight: '#DB2777',
  },
  css: {
    visualKind: 'style',
    language: 'css',
    languageLabel: 'CSS',
    accentDark: '#38BDF8',
    accentLight: '#0284C7',
  },
  scss: {
    visualKind: 'style',
    language: 'css',
    languageLabel: 'SCSS',
    accentDark: '#F472B6',
    accentLight: '#DB2777',
  },
  less: {
    visualKind: 'style',
    language: 'css',
    languageLabel: 'Less',
    accentDark: '#60A5FA',
    accentLight: '#2563EB',
  },
  sql: {
    visualKind: 'code',
    language: 'sql',
    languageLabel: 'SQL',
    accentDark: '#34D399',
    accentLight: '#059669',
  },
  png: {
    visualKind: 'image',
    language: 'plain',
    languageLabel: 'Image',
    accentDark: '#E879F9',
    accentLight: '#C026D3',
  },
  jpg: {
    visualKind: 'image',
    language: 'plain',
    languageLabel: 'Image',
    accentDark: '#E879F9',
    accentLight: '#C026D3',
  },
  jpeg: {
    visualKind: 'image',
    language: 'plain',
    languageLabel: 'Image',
    accentDark: '#E879F9',
    accentLight: '#C026D3',
  },
  webp: {
    visualKind: 'image',
    language: 'plain',
    languageLabel: 'Image',
    accentDark: '#E879F9',
    accentLight: '#C026D3',
  },
  gif: {
    visualKind: 'image',
    language: 'plain',
    languageLabel: 'Image',
    accentDark: '#E879F9',
    accentLight: '#C026D3',
  },
  ico: {
    visualKind: 'image',
    language: 'plain',
    languageLabel: 'Icon',
    accentDark: '#E879F9',
    accentLight: '#C026D3',
  },
  zip: {
    visualKind: 'archive',
    language: 'plain',
    languageLabel: 'Archive',
    accentDark: '#FBBF24',
    accentLight: '#D97706',
  },
  gz: {
    visualKind: 'archive',
    language: 'plain',
    languageLabel: 'Archive',
    accentDark: '#FBBF24',
    accentLight: '#D97706',
  },
  tar: {
    visualKind: 'archive',
    language: 'plain',
    languageLabel: 'Archive',
    accentDark: '#FBBF24',
    accentLight: '#D97706',
  },
  apk: {
    visualKind: 'archive',
    language: 'plain',
    languageLabel: 'APK',
    accentDark: '#4ADE80',
    accentLight: '#16A34A',
  },
};

const DIR_CLASSIFICATION: FileClassification = {
  visualKind: 'dir',
  language: 'plain',
  languageLabel: '目录',
  accentDark: '#679EFE',
  accentLight: '#4D6BFE',
};

const DEFAULT_FILE_CLASSIFICATION: FileClassification = {
  visualKind: 'text',
  language: 'plain',
  languageLabel: '文件',
  accentDark: '#9CA3AF',
  accentLight: '#6B7280',
};

export function classifyFileEntry(entry: { name: string; kind: 'dir' | 'file' }): FileClassification {
  if (entry.kind === 'dir') return DIR_CLASSIFICATION;
  const lower = entry.name.toLowerCase();
  if (EXACT_NAME_MAP[lower]) return EXACT_NAME_MAP[lower];
  if (lower === '.env' || lower.startsWith('.env.')) {
    return {
      visualKind: 'env',
      language: 'shell',
      languageLabel: 'Env',
      accentDark: '#FBBF24',
      accentLight: '#D97706',
    };
  }
  const dot = lower.lastIndexOf('.');
  if (dot > 0 && dot < lower.length - 1) {
    const ext = lower.slice(dot + 1);
    if (EXT_MAP[ext]) return EXT_MAP[ext];
  }
  return DEFAULT_FILE_CLASSIFICATION;
}

export function buildBreadcrumbs(rootName: string, relativePath: string): BreadcrumbSegment[] {
  const cleanRoot = rootName.trim() || '工作区';
  const segments: BreadcrumbSegment[] = [{ label: cleanRoot, subpath: '' }];
  const normalized = relativePath.replace(/^\/+|\/+$/g, '');
  if (!normalized) return segments;
  const parts = normalized.split('/').filter(Boolean);
  let acc = '';
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    segments.push({ label: part, subpath: acc });
  }
  return segments;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function classifyFileReadError(err: unknown): FileReadFailure {
  const rawMessage = err instanceof Error ? err.message : '无法读取文件';
  if (err instanceof BridgeApiError) {
    if (err.status === 415 || err.code === 'binary-file') {
      return {
        kind: 'binary',
        title: '二进制文件无法文本预览',
        detail: '该文件包含非文本字节（如图片、压缩包、编译产物或数据库），建议复制路径后在远程终端中检查。',
        rawMessage,
      };
    }
    if (err.status === 413 || err.code === 'file-too-large') {
      return {
        kind: 'too-large',
        title: '文件体积超出预览上限',
        detail: '为保证移动端流畅度与流量占用，超大文件暂不支持全量加载。你可以复制路径并在远程终端中使用 head / tail / less 查看。',
        rawMessage,
      };
    }
    if (err.status === 404 || err.code === 'file-not-found') {
      return {
        kind: 'not-found',
        title: '文件不存在或已被移除',
        detail: '工作区内容可能刚刚被修改，请下拉刷新目录后重试。',
        rawMessage,
      };
    }
    if (err.status === 403 || err.code === 'path-outside-root') {
      return {
        kind: 'forbidden',
        title: '无权访问该路径',
        detail: '出于安全边界限制，只能浏览当前工作区根目录内的文件。',
        rawMessage,
      };
    }
  }
  if (/binary/i.test(rawMessage)) {
    return {
      kind: 'binary',
      title: '二进制文件无法文本预览',
      detail: '该文件包含非文本字节，建议复制路径后在远程终端中检查。',
      rawMessage,
    };
  }
  if (/exceeds|too large|413/i.test(rawMessage)) {
    return {
      kind: 'too-large',
      title: '文件体积超出预览上限',
      detail: '超大文件暂不支持全量加载，可复制路径并在远程终端中使用 head / tail / less 查看。',
      rawMessage,
    };
  }
  return {
    kind: 'error',
    title: '读取文件失败',
    detail: rawMessage,
    rawMessage,
  };
}
