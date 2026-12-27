export function drawerEdgeWidth(screenWidth: number) {
  return Math.min(144, Math.round(screenWidth / 3));
}

// Apply the same travel threshold in either direction, even on slow drags.
export function drawerTarget(start: number, progress: number, velocityX: number): 0 | 1 {
  'worklet';
  if (velocityX > 360) return 1;
  if (velocityX < -360) return 0;
  return progress > (start >= 0.5 ? 0.66 : 0.34) ? 1 : 0;
}
