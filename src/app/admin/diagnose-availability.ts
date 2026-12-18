"use server";

import { z } from "zod";
import { requireAdmin } from "@/lib/admin/require-admin";
import { explainDay, type Span } from "@/lib/admin/availability-diagnosis";
import { buildBookingDates } from "@/lib/booking";
import { isStartInterval } from "@/lib/start-interval";

const request = z.object({
  treatmentId: z.string().uuid(),
  date: z.string().date(),
  minutes: z.number().int().positive().max(1440).optional(),
});
const failure = ["No pudimos comprobar la agenda completa. Volvé a consultar en unos minutos."];
type Rule = { start_time: string; end_time: string };
type Interval = { starts_at: string; ends_at: string };

function ruleSpan(rule: Rule): Span {
  const minute = (time: string) => Number(time.slice(0,2))*60 + Number(time.slice(3,5));
  return [minute(rule.start_time), minute(rule.end_time)];
}

export async function diagnoseAvailability(input: unknown): Promise<string[]> {
  const { supabase: db } = await requireAdmin();
  const parsed = request.safeParse(input);
  if (!parsed.success) return ["Revisá el tratamiento, la fecha y la duración."];
  const { treatmentId, date, minutes } = parsed.data;
  const now = new Date();
  const start = Date.parse(date+"T00:00:00-03:00");
  const weekday = new Date(start).getUTCDay();
  const from = new Date(start).toISOString();
  const to = new Date(start+86400000).toISOString();
  const span = (row: Interval): Span => [
    Math.max(0,Math.floor((Date.parse(row.starts_at)-start)/60000)),
    Math.min(1440,Math.ceil((Date.parse(row.ends_at)-start)/60000)),
  ];

  // Never call the public slots RPC: it also expires pending bookings.
  const [treatment, settings, offered, links, interval] = await Promise.all([
    db.from("treatments").select("id,name,specialty_id,professional_id,duration_minutes,buffer_minutes,start_interval_minutes,service_frequency,selection_mode,config_enabled,booking_config").eq("id",treatmentId).eq("is_active",true).maybeSingle(),
    db.from("business_settings").select("timezone,minimum_notice_minutes,maximum_advance_days,pending_expiry_minutes").eq("singleton",true).single(),
    db.rpc("is_treatment_offered_on_date",{requested_treatment_id:treatmentId,requested_date:date}),
    db.from("treatment_professionals").select("professional_id,is_active",{ count: "exact" }).eq("treatment_id",treatmentId),
    db.rpc("get_admin_start_interval", { requested_treatment_id: treatmentId }),
  ]);
  const t = treatment.data;
  const cfg = settings.data;
  if (treatment.error || !cfg || settings.error || offered.error || !links.data || links.error || links.count !== links.data.length) return failure;
  if (!t) return ["El tratamiento ya no está activo. Actualizá el panel."];
  if (t.id !== treatmentId || !t.name?.trim()) return failure;
  // A pre-Sprint 2 database has no interval RPC. Do not mask permission or data errors.
  const missingRpc = interval.error?.code === "PGRST202"
    && interval.error.message.includes("get_admin_start_interval");
  const step = missingRpc ? t.start_interval_minutes : interval.data;
  if ((interval.error && !missingRpc) || !isStartInterval(step)) return failure;
  const currentName = `Tratamiento: ${t.name.trim()}`;
  if (cfg.timezone !== "America/Argentina/Cordoba") return failure;
  const today = buildBookingDates(now,1)[0]!.value;
  if (date < today) return ["Elegí hoy o una fecha futura."];
  if (start > Date.parse(today+"T00:00:00-03:00")+cfg.maximum_advance_days*86400000)
    return [currentName, `Todavía no se puede reservar. La agenda abre con ${cfg.maximum_advance_days} días de anticipación.`];
  if (!offered.data) return [currentName, t.service_frequency === "monthly" ? "Esa fecha no coincide con la frecuencia mensual del tratamiento." : "El tratamiento no se ofrece ese día."];
  const variable = t.config_enabled ? t.booking_config?.mode !== "simple" : t.selection_mode !== "simple";
  if (variable && !minutes) return [currentName, "Ingresá la duración total de las opciones elegidas, sin margen, para simular ese turno."];
  const ids = links.data.length ? links.data.filter(l=>l.is_active).map(l=>l.professional_id) : [t.professional_id].filter(Boolean);
  if (!ids.length) return [currentName, "No hay profesionales activos asignados al tratamiento."];
  const specialty = t.specialty_id;
  const exact = { count: "exact" } as const;
  const [rules, exceptions, professionals, skills, schedules, changes, bookings] = await Promise.all([
    db.from("availability_rules").select("start_time,end_time",exact).eq("specialty_id",specialty).eq("weekday",weekday).eq("is_active",true).order("start_time"),
    db.from("availability_exceptions").select("kind,starts_at,ends_at",exact).eq("specialty_id",specialty).lt("starts_at",to).gt("ends_at",from),
    db.from("professionals").select("id,public_name,full_name,specialty_id",exact).in("id",ids).eq("is_active",true),
    db.from("professional_specialties").select("professional_id",exact).in("professional_id",ids).eq("specialty_id",specialty),
    db.from("professional_availability_rules").select("professional_id,weekday,start_time,end_time",exact).in("professional_id",ids).eq("is_active",true),
    db.from("professional_availability_exceptions").select("professional_id,kind,starts_at,ends_at",exact).in("professional_id",ids).lt("starts_at",to).gt("ends_at",from),
    db.from("bookings").select("professional_id,status,starts_at,ends_at,created_at",exact).in("professional_id",ids)
      .in("status",["confirmed","awaiting_deposit","pending"]).lt("starts_at",to).gt("ends_at",from).order("starts_at"),
  ]);
  if ([rules,exceptions,professionals,skills,schedules,changes,bookings].some(r=>r.error || !r.data || r.count!==r.data.length)) return failure;

  const windows = (rules.data ?? []).map(ruleSpan);
  const blocks: Span[] = [];
  for (const e of exceptions.data ?? []) {
    if (e.kind === "blocked") blocks.push(span(e));
    else if (e.kind === "open" && Date.parse(e.starts_at)>=start) windows.push(span(e));
  }
  const cutoff = now.getTime()-cfg.pending_expiry_minutes*60000;
  const staff = (professionals.data ?? []).filter(p=>p.specialty_id===specialty ||
    skills.data?.some(s=>s.professional_id===p.id)).map(p=>{
    const weekly = (schedules.data ?? []).filter(s=>s.professional_id===p.id);
    const personal = (changes.data ?? []).filter(c=>c.professional_id===p.id);
    return {
      name: p.public_name || p.full_name,
      windows: weekly.length ? [
        ...weekly.filter(s=>s.weekday===weekday).map(ruleSpan),
        ...personal.filter(c=>c.kind==="open").map(span),
      ] : null,
      blocks: personal.filter(c=>c.kind==="blocked").map(span),
      busy: (bookings.data ?? []).filter(b=>b.professional_id===p.id &&
        (b.status!=="pending" || Date.parse(b.created_at)>=cutoff)).map(span),
    };
  });
  return [currentName, ...explainDay({
    windows, blocks, staff, duration: variable ? minutes! : t.duration_minutes,
    buffer: t.buffer_minutes, step,
    earliest: Math.ceil((now.getTime()-start)/60000)+cfg.minimum_notice_minutes,
  })];
}
