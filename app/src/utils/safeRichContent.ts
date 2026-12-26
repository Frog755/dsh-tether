export const MAX_HTML_PREVIEW_BYTES = 128 * 1024;
export const MAX_SVG_XML_BYTES = 64 * 1024;
export const MAX_SVG_ELEMENTS = 500;
export const MAX_SVG_NESTING_DEPTH = 24;

export interface StaticHtmlSanitizeResult {
  html: string;
  strippedUnsafe: boolean;
  exceededBudget: boolean;
}

export type SvgSanitizeResult =
  | {
      ok: true;
      xml: string;
      strippedUnsafe: boolean;
      elementCount: number;
    }
  | {
      ok: false;
      reason: string;
    };

const DANGEROUS_PAIRED_HTML_RE =
  /<(script|iframe|object|embed|applet|foreignObject|noscript|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const DANGEROUS_SINGLE_HTML_RE =
  /<\/?(?:script|iframe|object|embed|applet|foreignObject|base|meta|link|form)\b[^>]*>/gi;
const INLINE_EVENT_ATTR_RE = /\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const UNSAFE_URI_ATTR_RE =
  /\s+(href|xlink:href|src|action|formaction)\s*=\s*(?:"\s*(?:javascript:|vbscript:|data\s*:\s*text\/html|data\s*:\s*image\/svg\+xml)[^"]*"|'\s*(?:javascript:|vbscript:|data\s*:\s*text\/html|data\s*:\s*image\/svg\+xml)[^']*'|[^\s>]*(?:javascript:|vbscript:)[^\s>]*)/gi;
const EXTERNAL_CSS_URL_RE = /@import\b[^;]*;?|url\(\s*['"]?\s*(?:https?:|\/\/|javascript:|vbscript:|file:)[^)]*\)/gi;

/**
 * Sanitize HTML for static, non-scripted preview rendering.
 * Strips executable elements, event handlers, dangerous URI schemes, and external CSS fetches.
 */
export function sanitizeStaticHtml(raw: string): StaticHtmlSanitizeResult {
  if (raw.length > MAX_HTML_PREVIEW_BYTES) {
    return {
      html: '',
      strippedUnsafe: false,
      exceededBudget: true,
    };
  }

  let strippedUnsafe = false;
  const applyStrip = (input: string, re: RegExp, replacement = ''): string =>
    input.replace(re, () => {
      strippedUnsafe = true;
      return replacement;
    });

  let out = raw;
  out = applyStrip(out, DANGEROUS_PAIRED_HTML_RE, '');
  out = applyStrip(out, DANGEROUS_SINGLE_HTML_RE, '');
  out = applyStrip(out, INLINE_EVENT_ATTR_RE, '');
  out = applyStrip(out, UNSAFE_URI_ATTR_RE, '');
  out = applyStrip(out, EXTERNAL_CSS_URL_RE, '');

  // Strip src attributes pointing to remote origins so static preview cannot leak requests.
  out = out.replace(
    /\s+(src|srcset)\s*=\s*(?:"\s*(?:https?:|\/\/|file:)[^"]*"|'\s*(?:https?:|\/\/|file:)[^']*')/gi,
    () => {
      strippedUnsafe = true;
      return '';
    },
  );

  return {
    html: out,
    strippedUnsafe,
    exceededBudget: false,
  };
}

/**
 * Build a strictly isolated static HTML document (CSP blocks scripts, network, frames, and forms).
 */
export function buildIsolatedPreviewDocument(
  lang: string,
  content: string,
  colors: {
    mode: 'dark' | 'light';
    surface: string;
    text: string;
    accent: string;
    codeBg: string;
    border: string;
  },
): StaticHtmlSanitizeResult {
  const sanitized = sanitizeStaticHtml(content);
  if (sanitized.exceededBudget) return sanitized;

  const lower = lang.trim().toLowerCase();
  const isSvg = lower === 'svg' || (/^\s*<svg[\s>]/i.test(sanitized.html) && lower !== 'html');
  const body = isSvg
    ? `<div style="display:flex;justify-content:center;align-items:center;padding:8px;">${sanitized.html}</div>`
    : sanitized.html;

  const csp =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";

  const doc = `<!doctype html><html><head><meta charset="utf-8"/><meta http-equiv="Content-Security-Policy" content="${csp}"/><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"/><style>
:root{color-scheme:${colors.mode};}
html,body{margin:0;padding:10px;background:${colors.surface};color:${colors.text};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.5;overflow-x:auto;word-break:break-word;}
svg{max-width:100%;height:auto;}
img{max-width:100%;height:auto;}
table{border-collapse:collapse;width:100%;}
th,td{border:1px solid ${colors.border};padding:6px 8px;text-align:left;}
pre,code{background:${colors.codeBg};border-radius:6px;}
pre{padding:8px;overflow:auto;}
a{color:${colors.accent};pointer-events:none;text-decoration:none;}
button,input,select,textarea{pointer-events:none;}
</style></head><body>${body}</body></html>`;

  return {
    html: doc,
    strippedUnsafe: sanitized.strippedUnsafe,
    exceededBudget: false,
  };
}

const DANGEROUS_SVG_PAIRED_RE =
  /<(script|foreignObject|iframe|object|embed|applet|feImage)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const DANGEROUS_SVG_SINGLE_RE =
  /<\/?(?:script|foreignObject|iframe|object|embed|applet|feImage)\b[^>]*>/gi;
const DANGEROUS_SVG_ANIM_HREF_RE =
  /<(?:animate|set)\b[^>]*attributeName\s*=\s*(?:"(?:xlink:)?href"|'(?:xlink:)?href')[^>]*\/?>/gi;
const EXTERNAL_SVG_HREF_RE =
  /\s+(xlink:href|href)\s*=\s*(?:"\s*(?!#)(?!data:image\/(?:png|jpeg|jpg|webp|gif);base64,)[^"]*"|'\s*(?!#)(?!data:image\/(?:png|jpeg|jpg|webp|gif);base64,)[^']*')/gi;

/**
 * Validate and sanitize raw SVG XML under strict rendering rules and resource budgets.
 */
export function sanitizeSvgXml(rawXml: string): SvgSanitizeResult {
  const trimmed = rawXml.trim();
  if (!trimmed) {
    return { ok: false, reason: 'SVG 内容为空' };
  }
  if (trimmed.length > MAX_SVG_XML_BYTES) {
    return { ok: false, reason: `SVG 体积超出限制（最大 ${Math.round(MAX_SVG_XML_BYTES / 1024)} KB）` };
  }

  const svgStart = trimmed.search(/<svg[\s>]/i);
  const svgEndIdx = trimmed.toLowerCase().lastIndexOf('</svg>');
  if (svgStart < 0 || svgEndIdx < svgStart) {
    return { ok: false, reason: 'SVG 内容格式无效' };
  }
  let xml = trimmed.slice(svgStart, svgEndIdx + 6);

  let strippedUnsafe = false;
  const applyStrip = (input: string, re: RegExp): string =>
    input.replace(re, () => {
      strippedUnsafe = true;
      return '';
    });

  xml = applyStrip(xml, DANGEROUS_SVG_PAIRED_RE);
  xml = applyStrip(xml, DANGEROUS_SVG_SINGLE_RE);
  xml = applyStrip(xml, DANGEROUS_SVG_ANIM_HREF_RE);
  xml = applyStrip(xml, INLINE_EVENT_ATTR_RE);
  xml = applyStrip(xml, EXTERNAL_SVG_HREF_RE);
  xml = applyStrip(xml, EXTERNAL_CSS_URL_RE);

  // Enforce element count & nesting depth budget
  let elementCount = 0;
  let depth = 0;
  let maxDepth = 0;
  const tagRe = /<\/?([a-zA-Z][\w:-]*)(?:\s[^>]*)?(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml)) !== null) {
    const full = m[0];
    const isClosing = full.startsWith('</');
    const isSelfClosing = m[2] === '/';
    if (isClosing) {
      depth = Math.max(0, depth - 1);
    } else {
      elementCount++;
      if (elementCount > MAX_SVG_ELEMENTS) {
        return { ok: false, reason: `SVG 元素数量超出渲染预算（最多 ${MAX_SVG_ELEMENTS} 个）` };
      }
      if (!isSelfClosing) {
        depth++;
        if (depth > maxDepth) maxDepth = depth;
        if (maxDepth > MAX_SVG_NESTING_DEPTH) {
          return { ok: false, reason: `SVG 嵌套深度超出渲染预算（最多 ${MAX_SVG_NESTING_DEPTH} 层）` };
        }
      }
    }
  }

  if (elementCount === 0) {
    return { ok: false, reason: 'SVG 内容格式无效' };
  }

  return {
    ok: true,
    xml,
    strippedUnsafe,
    elementCount,
  };
}
