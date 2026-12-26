export interface MenuRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// Both rectangles are measured in window coordinates. The list page already
// sits inside safe-area padding, whereas the drawer covers the entire window.
export function menuFrame(row: MenuRect, root: MenuRect, height: number,
  insets: { top: number; bottom: number; left: number; right: number }) {
  const left = insets.left + 12;
  const top = insets.top + 12;
  const right = root.width - insets.right - 12;
  const bottom = root.height - insets.bottom - 12;
  const width = Math.max(1, Math.min(340, right - left));
  const maxHeight = Math.max(1, bottom - top);
  const h = Math.min(maxHeight, Math.max(1, height));
  const cx = row.x + row.width / 2 - root.x;
  const cy = row.y + row.height / 2 - root.y;
  const x = Math.max(left, Math.min(right - width, cx - width / 2));
  // Keep the title close to the row. Grow up when the lower edge is near.
  const y = Math.max(top, Math.min(bottom - h, cy - Math.min(h / 2, row.height / 2)));
  return {
    left: x, top: y, width, maxHeight,
    dx: cx - (x + width / 2), dy: cy - (y + h / 2),
    scaleX: Math.min(1, row.width / width),
    scaleY: Math.min(1, row.height / h),
  };
}
