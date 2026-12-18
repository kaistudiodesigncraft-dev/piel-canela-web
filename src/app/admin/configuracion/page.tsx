import type { Metadata } from "next";
import { ExternalLink, LogOut } from "lucide-react";
import Link from "next/link";
import { signOutAdmin } from "@/app/admin/actions";
import { AdminRouteNav } from "@/components/admin/AdminRouteNav";
import { BusinessSettingsAdmin, type BusinessSettingsRow } from "@/components/admin/BusinessSettingsAdmin";
import { requireAdmin } from "@/lib/admin/require-admin";
import { IntervalSettingsAdmin } from "@/components/admin/IntervalSettingsAdmin";
import { loadIntervalSettings } from "@/lib/admin/load-interval-settings";
import { PUBLIC_BUSINESS_DETAILS_COLUMNS } from "@/lib/admin/public-business-details";

export const metadata: Metadata = {
  title: "Configuración",
  description: "Configuración comercial y reglas del turnero de Piel Canela.",
};

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase, profile } = await requireAdmin();
  const intervals = await loadIntervalSettings(supabase);
  const { data, error } = await supabase.from("business_settings")
    .select("singleton,business_name,timezone,minimum_notice_minutes,maximum_advance_days,pending_expiry_minutes,whatsapp_number,address,public_email,instagram_url,deposit_text,cancellation_policy,updated_at")
    .eq("singleton", true)
    .single();
  if (error || !data) throw new Error(`No se pudo cargar la configuración: ${error?.message ?? "missing_settings"}`);
  const detailsResult = await supabase.from("business_settings").select(PUBLIC_BUSINESS_DETAILS_COLUMNS).eq("singleton", true).single();
  const publicDetailsAvailable = !detailsResult.error && Boolean(detailsResult.data);
  const settings = { ...data, ...(publicDetailsAvailable ? detailsResult.data : {}) } as BusinessSettingsRow;
  return (
    <div className="live-admin site-container">
      <header className="live-admin__header">
        <div><p className="eyebrow">Reglas del negocio</p><h1>Datos públicos y condiciones operativas.</h1><p>{profile.full_name}, estos ajustes gobiernan el calendario, el cierre por WhatsApp y la información de contacto.</p></div>
        <div className="live-admin__actions"><Link className="button button--quiet" href="/" target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" strokeWidth={1.75} />Ver sitio</Link><form action={signOutAdmin}><button className="button button--quiet" type="submit"><LogOut aria-hidden="true" strokeWidth={1.75} />Cerrar sesión</button></form></div>
      </header>
      <AdminRouteNav current="settings" canManageAccess={profile.role === "admin"} />
      {!settings.whatsapp_number?.trim() || !settings.public_email?.trim() ? <p className="form-message form-message--error" role="alert">Faltan datos de contacto público. Completá WhatsApp con código de país y correo en este formulario, guardá y verificá el pie de la web pública. El enlace “Consultar” depende de estos datos.</p> : null}
      <BusinessSettingsAdmin settings={settings} publicDetailsAvailable={publicDetailsAvailable} feedback={await searchParams} />
      {intervals && <IntervalSettingsAdmin initial={intervals} />}
      {intervals === null && <p role="alert">No se pudieron leer los intervalos. Recargá la página antes de cambiarlos.</p>}
    </div>
  );
}
