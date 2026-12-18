import type { Metadata } from "next";
import { ArrowLeft, ExternalLink } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminRouteNav } from "@/components/admin/AdminRouteNav";
import { DepilationComboAdmin } from "@/components/admin/DepilationComboAdmin";
import { DepilationDiscountForm } from "@/components/admin/DepilationDiscountForm";
import { treatmentUsesCombos, type TreatmentSelectionMode } from "@/domain/treatment";
import { requireAdmin } from "@/lib/admin/require-admin";
import { loadIntervalSettings } from "@/lib/admin/load-interval-settings";
import { intervalForDisplay } from "@/lib/admin/interval-settings";

export const metadata: Metadata = { title: "Combos de depilación" };

export default async function TreatmentCombosPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const { supabase, profile } = await requireAdmin();
  const zoneOrdersEnabled = process.env.DEPILATION_ZONES_ENABLED === "true";
  const discountResult = zoneOrdersEnabled ? await supabase.from("business_settings")
    .select("depilation_discount_percent").eq("singleton", true).maybeSingle() : null;
  const [intervalSettings, treatmentResult, zonesResult, combosResult, linksResult, extrasResult, allowedExtrasResult, bookingsResult, packagesResult, settingsResult] = await Promise.all([
    loadIntervalSettings(supabase),
    supabase.from("treatments").select("id,name,slug,selection_mode,buffer_minutes,start_interval_minutes").eq("id", id).maybeSingle(),
    supabase.from("depilation_zones").select("id,name,audience,reference_price_cents,duration_minutes,is_active,display_order,updated_at").order("display_order").order("name"),
    supabase.from("treatment_combos").select("id,name,description,audience,mode,session_count,pricing_mode,discount_percent,tier_min_items,tier_discount_percent,allow_public_extras,fixed_price_cents,appointment_duration_minutes,validity_days,is_active,display_order,updated_at").eq("treatment_id", id).order("display_order").order("name"),
    supabase.from("treatment_combo_zones").select("combo_id,zone_id,display_order").order("display_order"),
    supabase.from("treatment_combo_extras").select("id,treatment_id,name,description,audience,price_cents,duration_minutes,is_active,display_order").eq("treatment_id", id).order("display_order").order("name"),
    supabase.from("treatment_combo_allowed_extras").select("combo_id,extra_id"),
    supabase.from("bookings").select("treatment_combo_id").eq("treatment_id", id).not("treatment_combo_id", "is", null),
    supabase.from("customer_packages").select("combo_id").eq("treatment_id", id),
    supabase.from("business_settings").select("depilation_combos_enabled").eq("singleton", true).maybeSingle(),
  ]);
  const error = treatmentResult.error ?? zonesResult.error ?? combosResult.error ?? linksResult.error ?? extrasResult.error ?? allowedExtrasResult.error ?? settingsResult.error;
  if (error) throw new Error(`No se pudo cargar la configuración de combos: ${error.code ?? "query"}`);
  if (!treatmentResult.data) notFound();
  if (!treatmentUsesCombos(treatmentResult.data.selection_mode as TreatmentSelectionMode)) notFound();
  const linksByCombo = new Map<string, string[]>();
  const extrasByCombo = new Map<string, string[]>();
  const linkCountsByZone = new Map<string, number>();
  for (const link of linksResult.data ?? []) {
    linksByCombo.set(link.combo_id, [...(linksByCombo.get(link.combo_id) ?? []), link.zone_id]);
    linkCountsByZone.set(link.zone_id, (linkCountsByZone.get(link.zone_id) ?? 0) + 1);
  }
  for (const link of allowedExtrasResult.data ?? []) {
    extrasByCombo.set(link.combo_id, [...(extrasByCombo.get(link.combo_id) ?? []), link.extra_id]);
  }
  const bookingCounts = new Map<string, number>();
  for (const row of bookingsResult.data ?? []) if (row.treatment_combo_id) bookingCounts.set(row.treatment_combo_id, (bookingCounts.get(row.treatment_combo_id) ?? 0) + 1);
  const packageCounts = new Map<string, number>();
  for (const row of packagesResult.data ?? []) packageCounts.set(row.combo_id, (packageCounts.get(row.combo_id) ?? 0) + 1);
  // A failed history query is unknown, never an empty history authorizing deletion.
  const combos = (combosResult.data ?? []).map((combo) => ({ ...combo, zone_ids: linksByCombo.get(combo.id) ?? [], extra_ids: extrasByCombo.get(combo.id) ?? [], booking_count: bookingsResult.error ? -1 : bookingCounts.get(combo.id) ?? 0, package_count: packagesResult.error ? -1 : packageCounts.get(combo.id) ?? 0 }));
  const zones = (zonesResult.data ?? []).map((zone) => ({ ...zone, link_count: linkCountsByZone.get(zone.id) ?? 0 }));
  return <div className="live-admin site-container"><header className="live-admin__header admin-editor-page-header"><div><Link className="admin-back-link" href={`/admin/catalogo/${id}`}><ArrowLeft aria-hidden="true" />Editar tratamiento</Link><p className="eyebrow">Configuración comercial</p><h1>Combos de {treatmentResult.data.name}</h1><p>Prepará zonas y combos sin modificar las reservas históricas.</p></div><div className="live-admin__actions"><Link className="button button--quiet" href={`/admin/catalogo/${id}/preview`} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" />Vista previa</Link></div></header>
    <AdminRouteNav current="catalog" canManageAccess={profile.role === "admin"} />
    {zoneOrdersEnabled ? discountResult?.data && !discountResult.error
      ? <DepilationDiscountForm initialPercent={Number(discountResult.data.depilation_discount_percent)} />
      : <p className="form-message form-message--error" role="alert">El descuento global todavía no está disponible. Falta verificar la migración; no se modificaron tus precios.</p> : null}
    <DepilationComboAdmin zoneOrdersEnabled={zoneOrdersEnabled} treatmentId={id} treatmentName={treatmentResult.data.name} treatmentBufferMinutes={treatmentResult.data.buffer_minutes} startIntervalMinutes={intervalForDisplay(intervalSettings)(treatmentResult.data)} featureEnabled={settingsResult.data?.depilation_combos_enabled ?? false} zones={zones} extras={extrasResult.data ?? []} combos={combos} feedback={await searchParams} /></div>;
}
