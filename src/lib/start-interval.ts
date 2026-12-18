/** Minutes between potential starts, never the time a booking occupies. */
export function isStartInterval(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value)
    && value >= 5 && value <= 120 && value % 5 === 0;
}

type Window = readonly [number, number];

/** Intersect each opening with free time, keeping the original grid anchor. */
export function availableStarts(
  windows: readonly Window[],
  free: readonly Window[],
  occupied: number,
  step: number,
): number[] {
  if (!isStartInterval(step) || !Number.isInteger(occupied) || occupied <= 0) return [];
  const starts = new Set<number>();
  for (const [open, close] of windows) {
    if (!Number.isInteger(open) || !Number.isInteger(close) || open < 0 || close > 1440) continue;
    for (const [from, to] of free) {
      const first = open + Math.max(0, Math.ceil((from - open) / step)) * step;
      const last = Math.min(close, to) - occupied;
      for (let minute = first; minute <= last; minute += step) starts.add(minute);
    }
  }
  return [...starts].sort((a, b) => a - b);
}
