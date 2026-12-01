import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TreatmentDetailContent } from "@/components/treatments/TreatmentDetailContent";
import type { Treatment, TreatmentCategory, TreatmentCombo } from "@/domain/treatment";
import { loadBookingConfigCatalog } from "@/lib/admin/booking-config-editor-data";
import { requireAdmin } from "@/lib/admin/require-admin";
import { BookingConfigSchema } from "@/lib/booking-config";
import { getPublicCatalogSnapshot } from "@/lib/supabase/public-catalog";

export const metadata: Metadata = {
  title: "Vista previa de tratamiento",
  robots: { index: false, follow: false },
};

export default async function TreatmentPreviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase } = await requireAdmin();
  const { data: row } = await supabase.from("treatments")
    .select("id,category_id,specialty_id,professional_id,requires_professional_assignment,name,slug,short_description,description,expectations,characteristics,duration_minutes,buffer_minutes,start_interval_minutes,selection_mode,booking_config,config_enabled,price_cents,preparation,contraindications,image_path,image_alt,image_focal_x,image_focal_y,is_active,display_order,created_at,updated_at,category:treatment_categories(id,name,slug,short_description,icon_name,display_order,is_active),professional:professionals!treatments_professional_id_fkey(public_name,full_name,is_active)")
    .eq("id", id).single();
  if (!row) notFound();
  const categoryRaw = Array.isArray(row.category) ? row.category[0] : row.category;
  const professionalRaw = Array.isArray(row.professional) ? row.professional[0] : row.professional;
  if (!categoryRaw) notFound();
  const imageUrl = row.image_path
    ? row.image_path.startsWith("/") || row.image_path.startsWith("https://")
      ? row.image_path
      : supabase.storage.from("treatment-media").getPublicUrl(row.image_path).data.publicUrl
    : null;
  const category: TreatmentCategory = {
    id: categoryRaw.id,
    name: categoryRaw.name,
    slug: categoryRaw.slug as TreatmentCategory["slug"],
    shortDescription: categoryRaw.short_description,
    icon: categoryRaw.icon_name as TreatmentCategory["icon"],
    displayOrder: categoryRaw.display_order,
    isActive: categoryRaw.is_active,
  };
  let combos: TreatmentCombo[] = [];
  let bookableComboIds: string[] = [];
  let publicPreviewUnavailable = false;
  let zoneOrder: Treatment["zoneOrder"];
  let configured: Pick<Treatment, "configEnabled" | "bookingConfig" | "bookingOptions" | "bookingCombinations"> | undefined;
  let allowConfiguredCalendar = false;
  if (row.config_enabled) {
    const parsed = BookingConfigSchema.safeParse(row.booking_config);
    if (!parsed.success) {
      return <div className="admin-preview-page"><h1>{row.name}</h1><p className="form-message form-message--error" role="alert">Revisá la configuración de reserva antes de abrir la vista previa.</p></div>;
    }
    const [catalog, published] = await Promise.all([
      loadBookingConfigCatalog(supabase, id),
      row.is_active ? getPublicCatalogSnapshot()
        .then((snapshot) => snapshot.treatments.find((item) => item.id === id && item.isActive && item.configEnabled && item.bookingConfig))
        .catch(() => undefined) : undefined,
    ]);
    allowConfiguredCalendar = Boolean(published);
    configured = {
      configEnabled: true,
      bookingConfig: published?.bookingConfig ?? parsed.data,
      bookingOptions: published?.bookingOptions ?? catalog.options.filter((item) => item.is_active && item.price_cents > 0).map((item) => ({
        id: item.id, name: item.name, priceCents: item.price_cents, durationMinutes: item.duration_minutes,
        displayOrder: item.display_order, isActive: item.is_active,
      })),
      bookingCombinations: published?.bookingCombinations ?? catalog.combinations.filter((item) => item.is_active && item.price_cents > 0).map((item) => ({
        id: item.id, name: item.name, kind: item.kind, priceCents: item.price_cents, durationMinutes: item.duration_minutes,
        includedOptionIds: item.included_option_ids, allowedAddonOptionIds: item.addon_option_ids,
        sessionCount: item.session_count, packageRules: item.package_rules ?? undefined,
        displayOrder: item.display_order, isActive: item.is_active,
      })),
    };
  } else if (row.selection_mode !== "simple") {
    // Public availability must be checked with the anonymous client. The admin
    // client also sees drafts and cannot prove that a customer can book them.
    const [extrasResult, allowedExtrasResult, publicCatalogResult] = await Promise.all([
      supabase.from("treatment_combo_extras")
        .select("id,treatment_id,name,description,audience,price_cents,duration_minutes,is_active,display_order")
        .eq("treatment_id", id).eq("is_active", true).order("display_order"),
      supabase.from("treatment_combo_allowed_extras").select("combo_id,extra_id"),
      getPublicCatalogSnapshot().then((catalog) => ({ catalog, failed: false })).catch(() => ({ catalog: null, failed: true })),
    ]);
    if (extrasResult.error || allowedExtrasResult.error) {
      throw new Error(`No se pudo preparar la vista previa de extras: ${extrasResult.error?.code ?? allowedExtrasResult.error?.code ?? "query"}`);
    }
    publicPreviewUnavailable = publicCatalogResult.failed;
    zoneOrder = publicCatalogResult.catalog?.treatments.find(item => item.id === id)?.zoneOrder;
    bookableComboIds = publicCatalogResult.catalog?.treatments.find((item) => item.id === id && item.isActive)
      ?.combos.filter((combo) => combo.isActive).map((combo) => combo.id) ?? [];
    const { data: comboRows, error: combosError } = await supabase.from("treatment_combos")
      .select("id,treatment_id,name,description,audience,mode,session_count,pricing_mode,discount_percent,tier_min_items,tier_discount_percent,allow_public_extras,fixed_price_cents,appointment_duration_minutes,validity_days,is_active,display_order,zones:treatment_combo_zones(display_order,zone:depilation_zones(id,name,audience,reference_price_cents,duration_minutes,is_active,display_order))")
      .eq("treatment_id", id)
      .order("display_order");
    if (combosError) throw new Error(`No se pudo preparar la vista previa de combos: ${combosError.code ?? "query"}`);
    combos = (comboRows ?? []).flatMap((combo) => {
      const zones = (combo.zones ?? []).flatMap((link) => {
        const zone = Array.isArray(link.zone) ? link.zone[0] : link.zone;
        return zone ? [{
          id: zone.id,
          name: zone.name,
          audience: zone.audience,
          referencePriceCents: zone.reference_price_cents,
          durationMinutes: zone.duration_minutes,
          displayOrder: zone.display_order,
          isActive: zone.is_active,
        }] : [];
      });
      if (zones.length === 0) return [];
      const referencePriceCents = zones.reduce((total, zone) => total + zone.referencePriceCents, 0) * combo.session_count;
      return [{
        id: combo.id,
        treatmentId: combo.treatment_id,
        name: combo.name,
        description: combo.description,
        audience: combo.audience,
        mode: combo.mode,
        sessionCount: combo.session_count,
        pricingMode: combo.pricing_mode,
        discountPercent: combo.discount_percent === null ? null : Number(combo.discount_percent),
        tierMinItems: combo.tier_min_items,
        tierDiscountPercent: combo.tier_discount_percent === null ? null : Number(combo.tier_discount_percent),
        allowPublicExtras: combo.allow_public_extras,
        fixedPriceCents: combo.fixed_price_cents,
        appointmentDurationMinutes: combo.appointment_duration_minutes,
        referencePriceCents,
        pricePerSessionCents: Math.round(combo.fixed_price_cents / combo.session_count),
        savingsCents: Math.max(0, referencePriceCents - combo.fixed_price_cents),
        durationMinutes: combo.appointment_duration_minutes ?? zones.reduce((total, zone) => total + zone.durationMinutes, 0),
        validityDays: combo.validity_days,
        zones,
        extras: (extrasResult.data ?? []).filter((extra) =>
          (allowedExtrasResult.data ?? []).some((link) => link.combo_id === combo.id && link.extra_id === extra.id)
        ).map((extra) => ({
          id: extra.id, treatmentId: extra.treatment_id, name: extra.name, description: extra.description,
          audience: extra.audience, priceCents: extra.price_cents, durationMinutes: extra.duration_minutes,
          displayOrder: extra.display_order, isActive: extra.is_active,
        })),
        displayOrder: combo.display_order,
        isActive: combo.is_active,
      } satisfies TreatmentCombo];
    });
  }
  const treatment: Treatment = {
    id: row.id,
    categoryId: row.category_id,
    specialtyId: row.specialty_id,
    professionalId: row.professional_id,
    professionalIds: row.professional_id ? [row.professional_id] : [],
    requiresProfessionalAssignment: row.requires_professional_assignment,
    name: row.name,
    slug: row.slug,
    shortDescription: row.short_description,
    description: row.description,
    expectations: row.expectations,
    characteristics: row.characteristics,
    durationMinutes: row.duration_minutes,
    bufferMinutes: row.buffer_minutes,
    startIntervalMinutes: row.start_interval_minutes,
    selectionMode: row.selection_mode,
    ...configured,
    combos,
    zoneOrder,
    priceCents: row.price_cents,
    preparation: row.preparation,
    contraindications: row.contraindications,
    professional: professionalRaw?.is_active ? (professionalRaw.public_name || null) : null,
    image: imageUrl && row.image_alt ? {
      src: imageUrl,
      alt: row.image_alt,
      focalPoint: `${Math.round(Number(row.image_focal_x) * 100)}% ${Math.round(Number(row.image_focal_y) * 100)}%`,
      width: 1086,
      height: 1449,
    } : null,
    isActive: row.is_active,
    displayOrder: row.display_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  return <div className="admin-preview-page"><div className="admin-preview-banner"><strong>Vista previa administrativa</strong><span>{row.is_active ? "Tratamiento publicado" : "Todavía no visible en el catálogo público"}</span></div>
    {configured && !allowConfiguredCalendar ? <p className="form-message" role="status">{row.is_active
      ? "No se pudo comprobar la disponibilidad pública. El calendario queda deshabilitado en esta vista."
      : "Podés probar la selección y revisar el total. El calendario se habilita al publicar el tratamiento."}</p> : null}
    {!configured && row.selection_mode !== "simple" && !zoneOrder?.ready && (publicPreviewUnavailable || bookableComboIds.length === 0) ? <p className="form-message form-message--error" role="alert">{publicPreviewUnavailable
      ? "No pudimos verificar la disponibilidad pública. Podés revisar la propuesta, pero el acceso al turnero queda deshabilitado hasta volver a consultar."
      : "Esta vista incluye borradores. Todavía no hay combos visibles para el público: revisá la publicación del tratamiento, de cada combo y el selector público. Si ya están habilitados, contactá a soporte para revisar los permisos del catálogo."}</p> : null}
    <TreatmentDetailContent treatment={treatment} category={category} preview allowConfiguredCalendar={allowConfiguredCalendar} bookableComboIds={bookableComboIds} /></div>;
}
