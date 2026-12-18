import { z } from "zod";
import { isStartInterval } from "@/lib/start-interval";

const minutes = z.number().refine(isStartInterval);
const list = z.array(minutes).max(24).refine(values => new Set(values).size === values.length);
export const intervalVersion = z.string().regex(/^[0-9a-f]{32}$/);
export const intervalChange = z.object({
  enabled: z.boolean(),
  allowed: list,
  suggested: minutes,
  version: intervalVersion,
}).strict().refine(v => v.allowed.includes(v.suggested));

export const intervalSettings = z.object({
  enabled: z.boolean(),
  allowed: list,
  suggested: minutes,
  version: intervalVersion,
  used: list,
  assignments: z.array(z.object({ id: z.string().uuid(), name: z.string().nullable(), minutes })),
  override: minutes.nullable(),
}).refine(v => v.allowed.includes(v.suggested) && v.used.every(m => v.allowed.includes(m))
  && v.assignments.every(a => v.used.includes(a.minutes))
  && (v.override === null || v.allowed.includes(v.override)));

export type IntervalSettings = z.infer<typeof intervalSettings>;

// Only for display on admin lists. Never substitute the base value in the editor.
export function intervalForDisplay(settings: IntervalSettings | null | undefined) {
  const overrides = new Map(settings?.assignments.map(item => [item.id, item.minutes]));
  return (row: { id: string; start_interval_minutes: number }) => {
    if (settings === null) return null;
    return settings?.enabled ? overrides.get(row.id) ?? row.start_interval_minutes : row.start_interval_minutes;
  };
}

export function intervalLabel(minutes: number | null) {
  return minutes === null ? "Intervalo sin verificar" : `Inicios cada ${minutes} min`;
}

export function exampleStarts(step: number) {
  if (!isStartInterval(step)) return "";
  return [0, 1, 2].map(i => {
    const minute = 9 * 60 + i * step;
    return [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, "0")).join(":");
  }).join(", ");
}
