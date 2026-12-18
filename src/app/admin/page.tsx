import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { LiveAdminDashboard } from "@/components/admin/LiveAdminDashboard";
import {
  ADMIN_AGENDA_PAGE_SIZE,
  adminAgendaPageRange,
  getAdminAgendaRange,
  getManualBookingFocusId,
  parseAdminAgendaQuery,
} from "@/lib/admin/agenda";
import { requireAdmin } from "@/lib/admin/require-admin";
import { loadIntervalSettings } from "@/lib/admin/load-interval-settings";
import { intervalForDisplay, intervalLabel } from "@/lib/admin/interval-settings";
import { MESSAGE_EVENTS, type MessageEvent, type MessageTemplates } from "@/domain/whatsapp";
import { buildAdminHealthNotices } from "@/lib/admin/catalog-health";
import { createSupportCode, reportOperationalEvent } from "@/lib/observability";

export const metadata: Metadata = {
  title: "Panel administrativo",
  description: "Agenda y configuración operativa de Piel Canela.",
};

interface AdminPageProps {
  searchParams: Promise<Record<string, string | undefined>>;
}

const bookingSelect = "id,treatment_id,treatment_combo_id,professional_id,professional:professionals!bookings_professional_id_fkey(full_name,public_name),booking_code,status,starts_at,ends_at,duration_snapshot_minutes,applied_price_snapshot_cents,customer_notes,internal_notes,created_at,rescheduled_at,reschedule_count,status_reason,status_changed_at,deposit_confirmed_at,completed_at,no_show_at,treatment_name_snapshot,combo_name_snapshot,combo_zones_snapshot,combo_extras_snapshot,package_charge_kind,customer_package_id,customer:customers(full_name,phone,email),treatment:treatments(name)";

function snapshotNames(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((item: unknown) =>
    item && typeof item === "object" && "name" in item && typeof item.name === "string" ? [item.name] : []) : [];
}

interface BookingHistoryRow {
  id: number;
  booking_id: string;
  previous_status: "pending" | "awaiting_deposit" | "confirmed" | "cancelled" | "completed" | "no_show" | "expired" | null;
  next_status: "pending" | "awaiting_deposit" | "confirmed" | "cancelled" | "completed" | "no_show" | "expired";
  reason: string | null;
  created_at: string;
  actor: { full_name: string }[] | { full_name: string } | null;
}

export default async function AdminPage({ searchParams }: AdminPageProps) {
  const { supabase, profile } = await requireAdmin();
  const query = await searchParams;
  const now = new Date();
  const nowIso = now.toISOString();
  const agendaQuery = parseAdminAgendaQuery(query, now);
  const manualBookingFocusId = getManualBookingFocusId(query);
  const agendaRange = getAdminAgendaRange(agendaQuery);
  const { from, to } = adminAgendaPageRange(agendaQuery.page);
  const todayRange = getAdminAgendaRange({
    ...agendaQuery,
    view: "day",
    date: parseAdminAgendaQuery({}, now).date,
    page: 1,
  });

  let searchedIds: string[] | null = null;
  let searchTotal: number | null = null;
  let searchError: { code: string } | null = null;
  if (agendaQuery.search && !manualBookingFocusId) {
    const result = await supabase.rpc("search_admin_booking_ids", {
      p_query: agendaQuery.search, p_starts_at: agendaRange.startsAt,
      p_ends_at: agendaRange.endsAt, p_status: agendaQuery.status,
      p_page: agendaQuery.page, p_page_size: ADMIN_AGENDA_PAGE_SIZE,
      p_ascending: agendaQuery.view !== "all",
    });
    const payload = result.data as { ids?: unknown; total?: unknown } | null;
    if (result.error || !Array.isArray(payload?.ids) || !payload.ids.every((id) => typeof id === "string") || typeof payload.total !== "number") {
      searchError = { code: result.error?.code ?? "invalid_search_response" };
      searchedIds = [];
    } else { searchedIds = payload.ids; searchTotal = payload.total; }
  }
  let bookingsRequest = supabase.from("bookings")
    .select(bookingSelect, { count: "exact" });
  if (agendaRange.startsAt && agendaRange.endsAt) {
    bookingsRequest = bookingsRequest
      .gte("starts_at", agendaRange.startsAt)
      .lt("starts_at", agendaRange.endsAt);
  }
  if (agendaQuery.status !== "all") {
    bookingsRequest = bookingsRequest.eq("status", agendaQuery.status);
  }
  bookingsRequest = bookingsRequest.order("starts_at", { ascending: agendaQuery.view !== "all" }).order("id");
  if (manualBookingFocusId) bookingsRequest = bookingsRequest.eq("id", manualBookingFocusId);
  else if (searchedIds !== null) bookingsRequest = bookingsRequest.in("id", searchedIds);
  else bookingsRequest = bookingsRequest.range(from, to);

  const [
    intervalSettings,
    specialtiesResult,
    rulesResult,
    exceptionsResult,
    treatmentsResult,
    combosResult,
    zonesResult,
    comboZonesResult,
    comboExtrasResult,
    comboAllowedExtrasResult,
    professionalsResult,
    treatmentProfessionalsResult,
    professionalSpecialtiesResult,
    specialsResult,
    bookingsResult,
    todayCountResult,
    attentionCountResult,
    confirmedCountResult,
  ] = await Promise.all([
    loadIntervalSettings(supabase),
    supabase.from("specialties").select("id,name,slug,description,display_order,is_active").order("display_order"),
    supabase.from("availability_rules").select("id,specialty_id,weekday,start_time,end_time").eq("is_active", true).order("weekday").order("start_time"),
    supabase.from("availability_exceptions").select("id,specialty_id,kind,starts_at,ends_at,public_reason,internal_reason").gte("ends_at", nowIso).order("starts_at").limit(40),
    supabase.from("treatments").select("id,name,specialty_id,duration_minutes,buffer_minutes,start_interval_minutes,service_frequency,monthly_weekday,monthly_occurrence_ordinals,selection_mode,price_cents,is_active").eq("is_active", true).order("name"),
    supabase.from("treatment_combos").select("id,treatment_id,name,mode,session_count,fixed_price_cents,allow_public_extras,is_active").eq("is_active", true).order("display_order"),
    supabase.from("depilation_zones").select("id,name,audience,reference_price_cents,duration_minutes,is_active,display_order").eq("is_active", true).gt("reference_price_cents", 0).order("display_order").order("name"),
    supabase.from("treatment_combo_zones").select("combo_id,zone_id"),
    supabase.from("treatment_combo_extras").select("id,treatment_id,name,price_cents,duration_minutes,is_active").eq("is_active", true).order("display_order"),
    supabase.from("treatment_combo_allowed_extras").select("combo_id,extra_id"),
    supabase.from("professionals").select("id,full_name,public_name,specialty_id,is_active,display_order").eq("is_active", true).order("display_order").order("full_name"),
    supabase.from("treatment_professionals").select("treatment_id,professional_id").eq("is_active", true),
    supabase.from("professional_specialties").select("professional_id,specialty_id"),
    supabase.from("monthly_specials").select("id,updated_at,treatment_id,title,short_description,detail,image_path,image_alt,pricing_mode,special_price_cents,reference_price_cents,starts_at,ends_at,terms,is_active,display_order").order("display_order"),
    bookingsRequest,
    supabase.from("bookings").select("id", { count: "exact", head: true })
      .gte("starts_at", todayRange.startsAt as string)
      .lt("starts_at", todayRange.endsAt as string),
    supabase.from("bookings").select("id", { count: "exact", head: true })
      .in("status", ["pending", "awaiting_deposit"]),
    supabase.from("bookings").select("id", { count: "exact", head: true })
      .eq("status", "confirmed")
      .gte("starts_at", nowIso),
  ]);

  const failures = [
    ["Especialidades", specialtiesResult.error], ["Horarios", rulesResult.error],
    ["Excepciones", exceptionsResult.error], ["Tratamientos", treatmentsResult.error],
    ["Combos", combosResult.error ?? zonesResult.error ?? comboZonesResult.error ?? comboExtrasResult.error ?? comboAllowedExtrasResult.error], ["Profesionales", professionalsResult.error ?? treatmentProfessionalsResult.error ?? professionalSpecialtiesResult.error],
    ["Especiales", specialsResult.error],
    ["Reservas", bookingsResult.error ?? searchError], ["Resumen de hoy", todayCountResult.error],
    ["Pendientes", attentionCountResult.error], ["Confirmadas", confirmedCountResult.error],
  ] as const;
  const warnings: string[] = [];
  const correlationId = createSupportCode();
  for (const [stage, error] of failures) {
    if (!error) continue;
    reportOperationalEvent({ event: "admin_module_failed", stage, code: error.code, supportCode: correlationId });
    warnings.push(`${stage} no pudo cargarse.`);
  }

  const bookingRows = bookingsResult.data ?? [];
  const bookingIds = bookingRows.map((booking) => booking.id);
  const templatesByTreatment = new Map<string, MessageTemplates>();
  if (bookingRows.length > 0) {
    const templatesResult = await supabase.from("treatment_message_templates").select("treatment_id,event,body").in("treatment_id", [...new Set(bookingRows.map((booking) => booking.treatment_id))]);
    if (templatesResult.error) {
      reportOperationalEvent({ event: "admin_module_failed", stage: "message_templates", code: templatesResult.error.code, supportCode: correlationId });
      warnings.push("Los mensajes personalizados no están disponibles; se usará el texto estándar.");
    }
    for (const template of templatesResult.data ?? []) {
      if (!(MESSAGE_EVENTS as readonly string[]).includes(template.event)) continue;
      const current = templatesByTreatment.get(template.treatment_id) ?? {};
      current[template.event as MessageEvent] = template.body;
      templatesByTreatment.set(template.treatment_id, current);
    }
  }
  let bookingHistoryRows: BookingHistoryRow[] = [];
  if (bookingIds.length > 0) {
    const bookingHistoryResult = await supabase.from("booking_status_history")
      .select("id,booking_id,previous_status,next_status,reason,created_at,actor:profiles(full_name)")
      .in("booking_id", bookingIds)
      .order("created_at", { ascending: false });
    if (bookingHistoryResult.error) {
      reportOperationalEvent({ event: "admin_module_failed", stage: "history", code: bookingHistoryResult.error.code, supportCode: correlationId });
      warnings.push("El historial de cambios no está disponible; las reservas siguen operativas.");
    }
    bookingHistoryRows = (bookingHistoryResult.data ?? []) as BookingHistoryRow[];
  }

  const historyByBooking = new Map<string, BookingHistoryRow[]>();
  for (const history of bookingHistoryRows) {
    const current = historyByBooking.get(history.booking_id) ?? [];
    current.push(history);
    historyByBooking.set(history.booking_id, current);
  }
  const bookings = bookingRows.map((booking) => ({
    ...booking,
    zone_names: [...snapshotNames(booking.combo_zones_snapshot), ...snapshotNames(booking.combo_extras_snapshot)],
    professional: Array.isArray(booking.professional) ? (booking.professional[0] ?? null) : booking.professional,
    messageTemplates: templatesByTreatment.get(booking.treatment_id) ?? {},
    customer: Array.isArray(booking.customer) ? (booking.customer[0] ?? null) : booking.customer,
    treatment: Array.isArray(booking.treatment) ? (booking.treatment[0] ?? null) : booking.treatment,
    history: (historyByBooking.get(booking.id) ?? []).map((history) => ({
      ...history,
      actor: Array.isArray(history.actor) ? (history.actor[0] ?? null) : history.actor,
    })),
  }));
  const specials = (specialsResult.data ?? []).map((special) => ({
    ...special,
    image_url: special.image_path.startsWith("/") || special.image_path.startsWith("https://")
      ? special.image_path
      : supabase.storage.from("treatment-media").getPublicUrl(special.image_path).data.publicUrl,
  }));
  const treatmentIdsByProfessional = new Map<string, string[]>();
  for (const row of treatmentProfessionalsResult.data ?? []) {
    treatmentIdsByProfessional.set(row.professional_id, [...(treatmentIdsByProfessional.get(row.professional_id) ?? []), row.treatment_id]);
  }
  const specialtyIdsByProfessional = new Map<string, string[]>();
  for (const row of professionalSpecialtiesResult.data ?? []) {
    specialtyIdsByProfessional.set(row.professional_id, [...(specialtyIdsByProfessional.get(row.professional_id) ?? []), row.specialty_id]);
  }
  const professionals = (professionalsResult.data ?? []).map((professional) => ({
    ...professional,
    treatment_ids: treatmentIdsByProfessional.get(professional.id) ?? [],
    specialty_ids: [
      ...new Set([
        ...(specialtyIdsByProfessional.get(professional.id) ?? []),
        ...(professional.specialty_id ? [professional.specialty_id] : []),
      ]),
    ],
  }));
  const allowedExtraIdsByCombo = new Map<string, string[]>();
  for (const link of comboAllowedExtrasResult.data ?? []) {
    allowedExtraIdsByCombo.set(link.combo_id, [...(allowedExtraIdsByCombo.get(link.combo_id) ?? []), link.extra_id]);
  }
  const zoneIdsByCombo = new Map<string, string[]>();
  for (const link of comboZonesResult.data ?? []) {
    zoneIdsByCombo.set(link.combo_id, [...(zoneIdsByCombo.get(link.combo_id) ?? []), link.zone_id]);
  }
  const treatmentCombos = (combosResult.data ?? []).map((combo) => ({
    ...combo,
    extra_ids: allowedExtraIdsByCombo.get(combo.id) ?? [],
    zone_ids: zoneIdsByCombo.get(combo.id) ?? [],
  }));
  const displayInterval = intervalForDisplay(intervalSettings);
  const operationalNotices = specialtiesResult.error || rulesResult.error || treatmentsResult.error || professionalsResult.error
    ? []
    : buildAdminHealthNotices({
        specialties: specialtiesResult.data ?? [],
        rules: rulesResult.data ?? [],
        treatments: treatmentsResult.data ?? [],
        professionals: professionalsResult.data ?? [],
      });

  reportOperationalEvent({
    event: "admin_dashboard_loaded",
    stage: "operational_overview",
    code: "ok",
    itemCount: bookings.length,
    warningCount: warnings.length,
  });

  return (
    <LiveAdminDashboard
      adminName={profile.full_name}
      canManageAccess={profile.role === "admin"}
      referenceTime={nowIso}
      manualBookingAttemptId={randomUUID()}
      manualBookingFocusId={manualBookingFocusId}
      specialties={specialtiesResult.data ?? []}
      rules={rulesResult.data ?? []}
      exceptions={exceptionsResult.data ?? []}
      treatments={(treatmentsResult.data ?? []).map(row => ({ ...row, interval_label: intervalLabel(displayInterval(row)) }))}
      treatmentCombos={treatmentCombos}
      depilationZones={zonesResult.data ?? []}
      treatmentComboExtras={comboExtrasResult.data ?? []}
      zoneOrdersEnabled={process.env.DEPILATION_ZONES_ENABLED === "true"}
      professionals={professionals}
      monthlySpecials={specials}
      bookings={bookings}
      agenda={{
        query: agendaQuery,
        range: agendaRange,
        total: searchTotal ?? bookingsResult.count ?? 0,
        pageSize: ADMIN_AGENDA_PAGE_SIZE,
        summary: {
          today: todayCountResult.count ?? 0,
          attention: attentionCountResult.count ?? 0,
          confirmed: confirmedCountResult.count ?? 0,
        },
      }}
      feedback={query}
      warnings={warnings}
      operationalNotices={operationalNotices}
      supportCode={warnings.length ? correlationId : undefined}
      unavailable={{
        bookings: Boolean(bookingsResult.error || searchError),
        manual: Boolean(treatmentsResult.error || specialtiesResult.error || combosResult.error || comboExtrasResult.error || comboAllowedExtrasResult.error || professionalsResult.error || treatmentProfessionalsResult.error || professionalSpecialtiesResult.error || specialsResult.error),
        availability: Boolean(specialtiesResult.error || rulesResult.error || treatmentsResult.error),
        exceptions: Boolean(specialtiesResult.error || exceptionsResult.error),
        specialties: Boolean(specialtiesResult.error),
        specials: Boolean(treatmentsResult.error || specialsResult.error),
        summary: Boolean(todayCountResult.error || attentionCountResult.error || confirmedCountResult.error || specialsResult.error),
      }}
    />
  );
}
