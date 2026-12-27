// Estimate only the preferred width. Native Text wraps to as many lines as needed.
// 9 dp padding on each side plus a small allowance for glyph and pixel rounding.
const cellInset = 2 * 9 + 6;

function preferredWidth(text: string, em: number) {
  let units = 0;
  let longest = 0;
  for (const ch of text) {
    if (ch === '\n') {
      longest = Math.max(longest, units);
      units = 0;
    } else {
      units += ch.charCodeAt(0) < 128 ? 0.59 : 1;
      if (units >= 15) return Math.ceil(15 * em + cellInset);
    }
  }
  return Math.ceil(Math.max(4, units, longest) * em + cellInset);
}

// Apply each finger delta to the last visible position, including after a reversal at an edge.
export function tableOffset(offset: number, changeX: number, maxOffset: number) {
  'worklet';
  return Math.max(0, Math.min(maxOffset, offset - changeX));
}

export function tableLayout(headers: string[], rows: string[][], em: number, viewport: number) {
  const widths: number[] = [];
  for (const row of [headers, ...rows]) {
    row.forEach((cell, column) => {
      widths[column] = Math.max(widths[column] ?? 0, preferredWidth(cell, em));
    });
  }
  const natural = widths.reduce((sum, w) => sum + w, 0);
  // Share spare space without shrinking wide tables or losing pixels to rounding.
  const spare = Math.max(0, Math.floor(viewport) - natural);
  if (spare && widths.length) {
    const extra = Math.floor(spare / widths.length);
    widths.forEach((w, i) => { widths[i] = w + extra + (i < spare % widths.length ? 1 : 0); });
  }
  return { widths, width: natural + spare, scrollable: viewport > 0 && natural > viewport };
}
