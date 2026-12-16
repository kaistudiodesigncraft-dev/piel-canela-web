// Minutes from local midnight. Endpoints are exclusive, as in PostgreSQL [).
export type Span = [number, number];
export interface DaySchedule {
  windows: Span[];
  blocks: Span[];
  staff: {
    name: string;
    windows: Span[] | null; // null: inherits specialty hours; []: closed
    blocks: Span[];
    busy: Span[];
  }[];
  duration: number;
  buffer: number;
  step: number;
  earliest: number;
}

function clock(value: number) {
  return [Math.floor(value / 60), value % 60].map(n => String(n).padStart(2, "0")).join(":");
}

function describe(spans: Span[]) {
  return spans.map(([a,b]) => `${clock(a)}–${clock(b)} (${b-a} min)`).join(", ");
}

function subtract(windows: Span[], exclusions: Span[]) {
  return exclusions.reduce<Span[]>((free, [a,b]) => free.flatMap<Span>(([start,end]) => {
    if (end <= a || start >= b) return [[start,end]];
    const next: Span[] = [];
    if (a > start) next.push([start,a]);
    if (b < end) next.push([b,end]);
    return next;
  }), windows);
}

export function explainDay(day: DaySchedule) {
  const { windows, blocks, staff, duration, buffer, step, earliest } = day;
  const needed = duration + buffer;
  if (!windows.length) return ["La especialidad no tiene horario habitual ni apertura para ese día."];
  if (!staff.length) return ["No hay profesionales activos asignados y habilitados para esta especialidad."];
  if (!(step > 0 && needed > 0)) return ["Revisá la duración y el intervalo de inicio del tratamiento."];
  const lines = [
    `Necesitás ${needed} min seguidos: ${duration} de atención y ${buffer} de margen.`,
    `Horario de la especialidad: ${describe(windows)}.`,
  ];
  if (blocks.length) lines.push(`Bloqueos de la especialidad: ${describe(blocks)}.`);
  if (earliest > 0) lines.push(earliest >= 1440 ? "Ya pasó el plazo mínimo para reservar ese día." : `Por anticipación mínima, se puede empezar desde las ${clock(earliest)}.`);
  for (const person of staff) {
    const overlap = windows.flatMap(([a,b]) => (person.windows ?? [[a,b] as Span])
      .map<Span>(([c,d]) => [Math.max(a,c),Math.min(b,d)]).filter(([x,y]) => y>x));
    if (!overlap.length) {
      lines.push(`${person.name}: su horario no coincide con el de la especialidad ese día.`);
      continue;
    }
    const free = subtract(overlap, [...blocks,...person.blocks,...person.busy,[0,Math.max(0,earliest)]]);
    const starts = new Set<number>();
    for (const [a,b] of windows) {
      for (let t=a; t+needed<=b; t+=step) {
        if (free.some(([x,y]) => x<=t && t+needed<=y)) starts.add(t);
      }
    }
    const longest = Math.max(0,...free.map(([x,y]) => y-x));
    const reason = starts.size ? `Inicios posibles: ${[...starts].sort((a,b)=>a-b).map(clock).join(", ")}.`
      : !longest ? "No queda tiempo libre dentro del horario habilitado."
      : longest < needed ? `El mayor hueco es de ${longest} min. Faltan ${needed-longest} min seguidos.`
      : `No coincide con los inicios cada ${step} min desde la apertura.`;
    lines.push(`${person.name}: ${reason}`);
    if (person.busy.length) lines.push(`Turnos que ocupan la agenda: ${describe(person.busy)}.`);
    if (person.blocks.length) lines.push(`Bloqueos personales: ${describe(person.blocks)}.`);
    if (free.length) lines.push(`Franjas libres: ${describe(free)}.`);
  }
  return lines;
}
