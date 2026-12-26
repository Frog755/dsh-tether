// Display values only. The provider's original key is sent back unchanged.
const levels: Record<string, [string, string]> = {
  off: ['Off', '#81858C'],
  none: ['None', '#81858C'],
  minimal: ['Minimal', '#60A5FA'],
  light: ['Light', '#60A5FA'],
  low: ['Low', '#4D93F8'],
  medium: ['Medium', '#3859DB'],
  high: ['High', '#9333EA'],
  on: ['On', '#9333EA'],
  extra_high: ['Extra High', '#7C3AED'],
  xhigh: ['XHigh', '#7C3AED'],
  max: ['Max', '#8B5CF6'],
  ultra: ['Ultra', '#8B5CF6'],
};
const order = Object.keys(levels);

export function formatEffortLabel(key?: string): string {
  return key ? levels[key.toLowerCase()]?.[0] ?? key : '';
}

export function getEffortColor(key: string | undefined, fallback: string): string {
  return key ? levels[key.toLowerCase()]?.[1] ?? fallback : fallback;
}

export function effortSteps(efforts: string[]): Array<string | undefined> {
  const rank = (key: string) => {
    const index = order.indexOf(key.toLowerCase());
    return index < 0 ? order.length : index;
  };
  // Default clears the explicit choice. It is distinct from the provider's Off.
  return [undefined, ...Array.from(new Set(efforts.filter(Boolean))).sort((a, b) => rank(a) - rank(b))];
}

export function trackPosition(x: number, travel: number): number {
  'worklet';
  return Math.max(0, Math.min(1, x / Math.max(1, travel)));
}

export function dragOrigin(touchX: number, current: number, travel: number): number {
  'worklet';
  // Preserve the grab offset anywhere within the thumb's 44 dp touch target.
  return Math.abs(touchX - current * travel) <= 22 ? current * travel : touchX;
}

export function nearestStep(position: number, last: number): number {
  'worklet';
  return Math.max(0, Math.min(last, Math.round(position * last)));
}

// Default and explicit Off/None occupy stops but don't consume any of the
// active colour / motion range. Models can expose very different ladders.
export function effortIntensity(position: number, last: number, inactive: number): number {
  'worklet';
  return trackPosition(position * last - inactive, last - inactive);
}

// Distance in dp, integrated on the UI thread. Changing intensity changes
// velocity without seeking through the animation or restarting the tile.
export function starlightDelta(intensity: number, elapsedMs: number): number {
  'worklet';
  if (intensity <= 0) return 0;
  const speed = 14 + 46 * intensity + 88 * intensity * intensity;
  return speed * Math.min(48, Math.max(0, elapsedMs)) / 1000;
}
