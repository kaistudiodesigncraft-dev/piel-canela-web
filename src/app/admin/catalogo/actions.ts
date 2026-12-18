"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { pesosToCents, slugifySpecialty } from "@/lib/admin/operations";
import {
  OCCUPYING_BOOKING_STATUSES,
  percentageToFocalPoint,
  splitAdminLines,
} from "@/lib/admin/catalog";
import { requireAdmin } from "@/lib/admin/require-admin";
import { loadIntervalSettings } from "@/lib/admin/load-interval-settings";
import {
  isTreatmentDeleteCodeConfigured,
  verifyTreatmentDeleteCode,
} from "@/lib/admin/treatment-delete-code";
import type { SaveTreatmentState } from "@/lib/admin/treatment-action-state";

const treatmentSchema = z.object({
  treatmentId: z.string().uuid(),
  categoryId: z.string().uuid(),
  specialtyId: z.string().uuid(),
  professionalId: z.string().uuid().optional(),
  professionalIds: z.array(z.string().uuid()).default([]),
  requiresProfessionalAssignment: z.coerce.boolean().default(true),
  name: z.string().trim().min(2).max(120),
  shortDescription: z.string().trim().max(240),
  description: z.string().trim().max(3000),
  durationMinutes: z.coerce.number().int().min(5).max(480),
  bufferMinutes: z.coerce.number().int().min(0).max(180),
  startIntervalMinutes: z.coerce.number().int().refine((value) => [15, 30, 60].includes(value)),
  serviceFrequency: z.enum(["weekly", "monthly"]),
  monthlyWeekday: z.coerce.number().int().min(0).max(6).nullable(),
  monthlyOccurrenceOrdinals: z.array(z.coerce.number().int().refine((value) => [-1, 1, 2, 3, 4].includes(value))).max(5),
  selectionMode: z.enum(["simple", "closed_combo", "combo_with_extras"]),
  pricePesos: z.coerce.number().int().min(0),
  preparation: z.string().trim().max(1400).optional(),
  contraindications: z.string().trim().max(1400).optional(),
  imageAlt: z.string().trim().max(240).optional(),
  focalX: z.coerce.number().min(0).max(100),
  focalY: z.coerce.number().min(0).max(100),
  displayOrder: z.coerce.number().int().min(0).max(999),
});

const categorySchema = z.object({
  categoryId: z.string().uuid(),
  name: z.string().trim().min(2).max(80),
  shortDescription: z.string().trim().min(10).max(240),
});

const deleteTreatmentSchema = z.object({
  treatmentId: z.string().uuid(),
  confirmationCode: z.string().trim().min(4).max(128),
  confirmDeletion: z.literal("on"),
});

function newIncidentId() {
  return randomUUID().slice(0, 8).toUpperCase();
}

function treatmentFailure(error: string, fieldErrors?: Record<string, string[]>): SaveTreatmentState {
  const incidentId = newIncidentId();
  const report = error === "stale" ? console.warn : console.error;
  report("admin_treatment_mutation", {
    stage: error,
    incidentId,
    fieldKeys: fieldErrors ? Object.keys(fieldErrors) : [],
  });
  return {
    status: error === "save" || error === "missing" ? "failed" : "invalid",
    error,
    fieldErrors,
    incidentId,
  };
}

function operationalFailure(stage: string, code?: string): SaveTreatmentState {
  const incidentId = newIncidentId();
  console.error("admin_treatment_mutation", { stage, code: code ?? "unknown", incidentId });
  return { status: "failed", error: "save", incidentId };
}

function treatmentConstraintFailure(message: string): SaveTreatmentState | null {
  if (message.includes("treatment_version_conflict")) return treatmentFailure("stale");
  if (message.includes("professional_specialty_mismatch") || message.includes("professional_not_available")) {
    return treatmentFailure("professional", { professionalIds: ["Revisá que los profesionales estén habilitados para esta especialidad."] });
  }
  if (message.includes("published_treatment_requires_active_professional")) {
    return treatmentFailure("professional", { professionalIds: ["Asigná al menos un profesional activo antes de publicar."] });
  }
  if (message.includes("published_treatment_requires_active_combo")) {
    return treatmentFailure("publishable", { selectionMode: ["Guardá este tratamiento como borrador, cargá y publicá al menos un combo, y después publicá el tratamiento."] });
  }
  if (message.includes("closed_combos_requires_active_combination")) {
    return treatmentFailure("publishable", { selectionMode: ["En Configurar forma de reserva, dejá al menos un combo disponible con precio antes de publicar."] });
  }
  if (message.includes("options_config_requires_active_option") || message.includes("combos_config_requires_public_selection") || message.includes("package_config_requires_active_package")) {
    return treatmentFailure("publishable", { selectionMode: ["En Configurar forma de reserva, dejá disponible una opción compatible con la modalidad y que tenga precio."] });
  }
  if (message.includes("booking_config_invalid") || message.includes("simple_config_has_active_catalog") || message.includes("options_config_disallows_active_combinations") || message.includes("package_config_has_incompatible_catalog") || message.includes("active_combination_kind_mismatch") || message.includes("active_addons_not_allowed_for_mode")) {
    return treatmentFailure("publishable", { selectionMode: ["En Configurar forma de reserva, revisá que las opciones disponibles sean compatibles con la modalidad elegida."] });
  }
  if (message.includes("published_combo_treatment_requires_feature_enabled")) {
    return treatmentFailure("publishable", { selectionMode: ["Habilitá el selector público desde la configuración de combos antes de publicar."] });
  }
  if (message.includes("simple_treatment_cannot_keep_active_combos")) {
    return treatmentFailure("publishable", { selectionMode: ["Pausá todos los combos publicados antes de volver al modo simple."] });
  }
  if (message.includes("simple_special_requires_price")) {
    return treatmentFailure("publishable", { selectionMode: ["Actualizá o pausá la promoción de combos antes de volver al modo simple."] });
  }
  if (message.includes("closed_combo_special_requires_marketing_mode")) {
    return treatmentFailure("publishable", { selectionMode: ["Los tratamientos con combos solo pueden usar especiales informativos de combos, sin descuento acumulado."] });
  }
  if (message.includes("published_treatment_requires_positive_price")) {
    return treatmentFailure("publishable", { pricePesos: ["Ingresá un precio mayor que cero para publicar tratamientos simples."] });
  }
  if (message.includes("treatment_image_requires_accessible_description") || message.includes("treatment_image_accessible_when_present")) {
    return treatmentFailure("image", { imageAlt: ["Describí la imagen con al menos 3 caracteres."] });
  }
  if (message.includes("published_treatment_requires_active_category")) {
    return treatmentFailure("taxonomy", { categoryId: ["Elegí una categoría activa."] });
  }
  if (message.includes("published_treatment_requires_active_specialty")) {
    return treatmentFailure("taxonomy", { specialtyId: ["Elegí una especialidad activa."] });
  }
  return null;
}

async function treatmentMutationFailure(
  resultError: { code?: string; message: string },
  options: { isNew?: boolean; id?: string; supabase?: Awaited<ReturnType<typeof requireAdmin>>["supabase"] } = {},
): Promise<SaveTreatmentState> {
  const known = treatmentConstraintFailure(resultError.message);
  if (known) return known;
  if (options.isNew && resultError.code === "23505" && options.supabase && options.id) {
    const { data: duplicateSubmission } = await options.supabase.from("treatments").select("id").eq("id", options.id).maybeSingle();
    if (duplicateSubmission) redirect(`/admin/catalogo/${options.id}?saved=1`);
  }
  const reason = resultError.code === "23505" ? "duplicate" : "save";
  if (reason === "save") return operationalFailure("save", resultError.code);
  return treatmentFailure(reason, { name: ["Ya existe un tratamiento con esta URL."] });
}

function schemaFieldErrors(error: z.ZodError) {
  const fields: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? "");
    if (!field) continue;
    fields[field] ??= [];
    fields[field].push(issue.message);
  }
  return fields;
}

function catalogRedirect(params: string, anchor = "tratamientos"): never {
  redirect(`/admin/catalogo?${params}#${anchor}`);
}

function treatmentDeleteRedirect(treatmentId: string, reason: string, incidentId?: string): never {
  const params = new URLSearchParams({ deleteError: reason });
  if (incidentId) params.set("incident", incidentId);
  redirect(`/admin/catalogo/${treatmentId}?${params.toString()}#delete-treatment`);
}

function isNextRedirect(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const digest = (error as { digest?: unknown }).digest;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

export async function saveTreatment(
  previousState: SaveTreatmentState,
  formData: FormData,
): Promise<SaveTreatmentState> {
  try {
    return await saveTreatmentImpl(previousState, formData);
  } catch (error) {
    if (isNextRedirect(error)) throw error;
    const incidentId = newIncidentId();
    const errorName = error instanceof Error ? error.name : "unknown";
    console.error("admin_treatment_mutation_unexpected", {
      incidentId,
      errorName,
    });
    return { status: "failed", error: "unexpected", incidentId };
  }
}

async function saveTreatmentImpl(
  _previousState: SaveTreatmentState,
  formData: FormData,
): Promise<SaveTreatmentState> {
  const { supabase, userId } = await requireAdmin();
  const parsed = treatmentSchema.safeParse({
    treatmentId: formData.get("treatmentId"),
    categoryId: formData.get("categoryId"),
    specialtyId: formData.get("specialtyId"),
    professionalId: formData.get("professionalId") || undefined,
    professionalIds: formData.getAll("professionalIds"),
    requiresProfessionalAssignment: formData.get("requiresProfessionalAssignment") !== "false",
    name: formData.get("name"),
    shortDescription: formData.get("shortDescription"),
    description: formData.get("description"),
    durationMinutes: formData.get("durationMinutes"),
    bufferMinutes: formData.get("bufferMinutes"),
    startIntervalMinutes: formData.get("startIntervalMinutes"),
    serviceFrequency: formData.get("serviceFrequency"),
    monthlyWeekday: formData.get("serviceFrequency") === "monthly" ? formData.get("monthlyWeekday") : null,
    monthlyOccurrenceOrdinals: [...new Set(formData.getAll("monthlyOccurrenceOrdinals"))],
    selectionMode: formData.get("selectionMode"),
    pricePesos: formData.get("pricePesos"),
    preparation: formData.get("preparation") || undefined,
    contraindications: formData.get("contraindications") || undefined,
    imageAlt: formData.get("imageAlt") || undefined,
    focalX: formData.get("focalX"),
    focalY: formData.get("focalY"),
    displayOrder: formData.get("displayOrder"),
  });
  if (!parsed.success) return treatmentFailure("invalid", schemaFieldErrors(parsed.error));
  if (parsed.data.serviceFrequency === "monthly" && parsed.data.monthlyOccurrenceOrdinals.length === 0) {
    return treatmentFailure("invalid", {
      monthlyOccurrenceOrdinals: ["Elegí al menos una aparición del día dentro del mes."],
    });
  }

  const expectations = splitAdminLines(String(formData.get("expectations") ?? ""), 8);
  const characteristics = splitAdminLines(String(formData.get("characteristics") ?? ""), 3);
  if (expectations.some((item) => item.length > 180) || characteristics.some((item) => item.length > 80)) {
    return treatmentFailure("lists", {
      ...(expectations.some((item) => item.length > 180) ? { expectations: ["Cada expectativa puede tener hasta 180 caracteres."] } : {}),
      ...(characteristics.some((item) => item.length > 80) ? { characteristics: ["Cada característica puede tener hasta 80 caracteres."] } : {}),
    });
  }

  const submitIntent = formData.get("submitIntent") === "publish" ? "publish" : "draft";
  const isActive = submitIntent === "publish";
  const isNew = formData.get("isNew") === "true";
  const id = parsed.data.treatmentId;
  const intervals = await loadIntervalSettings(supabase, isNew ? null : id);
  const input = formData.get("assignedMinutes");
  const assignment = input === "original" ? null : Number(input);
  if (intervals === null || (intervals?.enabled
    ? intervals.version !== formData.get("intervalVersion")
    : input !== null || formData.has("intervalVersion"))) {
    return treatmentFailure("stale", {startIntervalMinutes:["Recargá la ficha para verificar los intervalos vigentes."]});
  }
  if (intervals?.enabled && (assignment === null
    ? isNew || (intervals.override !== null && formData.get("restoreInterval") !== "on")
    : !intervals.allowed.includes(assignment))) {
    return treatmentFailure("invalid", {startIntervalMinutes:["Revisá la frecuencia o confirmá que querés volver al intervalo original."]});
  }
  if (!isNew && parsed.data.displayOrder <= 0) {
    return treatmentFailure("invalid", {
      displayOrder: ["Usá un número mayor que cero para ordenar un tratamiento existente."],
    });
  }
  const [{ data: category }, { data: specialty }] = await Promise.all([
    supabase.from("treatment_categories").select("id,is_active").eq("id", parsed.data.categoryId).single(),
    supabase.from("specialties").select("id,is_active").eq("id", parsed.data.specialtyId).single(),
  ]);
  if (!category?.is_active || !specialty?.is_active) {
    return treatmentFailure("taxonomy", {
      ...(!category?.is_active ? { categoryId: ["Elegí una categoría activa."] } : {}),
      ...(!specialty?.is_active ? { specialtyId: ["Elegí una especialidad activa."] } : {}),
    });
  }

  const selectedProfessionalIds = [...new Set([
    ...parsed.data.professionalIds,
    ...(parsed.data.professionalId ? [parsed.data.professionalId] : []),
  ])];
  if (selectedProfessionalIds.length > 0) {
    const [{ data: professionals, error: professionalsError }, { data: specialtyRelations, error: relationsError }] = await Promise.all([
      supabase.from("professionals")
        .select("id,is_active,specialty_id")
        .in("id", selectedProfessionalIds),
      supabase.from("professional_specialties")
        .select("professional_id,specialty_id")
        .in("professional_id", selectedProfessionalIds)
        .eq("specialty_id", parsed.data.specialtyId),
    ]);
    if (professionalsError || relationsError) {
      return operationalFailure("validate_professionals", professionalsError?.code ?? relationsError?.code);
    }
    const activeIds = new Set((professionals ?? []).filter((item) => item.is_active || !isActive).map((item) => item.id));
    if (activeIds.size !== selectedProfessionalIds.length) {
      return treatmentFailure("professional", { professionalIds: ["Elegí profesionales activos para publicar."] });
    }
    const relatedIds = new Set((specialtyRelations ?? []).map((item) => item.professional_id));
    const incompatibleProfessional = (professionals ?? []).some((item) =>
      item.specialty_id !== parsed.data.specialtyId && !relatedIds.has(item.id),
    );
    if (incompatibleProfessional) {
      return treatmentFailure("professional", {
        professionalIds: ["Uno de los profesionales no está habilitado para la especialidad elegida. Revisá la selección."],
      });
    }
  }
  if (isActive && parsed.data.requiresProfessionalAssignment && selectedProfessionalIds.length === 0) {
    return treatmentFailure("professional", { professionalIds: ["Asigná al menos un profesional para evitar turnos pisados."] });
  }
  if (isActive) {
    const availabilityResult = await supabase.from("availability_rules")
      .select("id", { count: "exact", head: true })
      .eq("specialty_id", parsed.data.specialtyId)
      .eq("is_active", true);
    if (availabilityResult.error) return operationalFailure("validate_availability", availabilityResult.error.code);
    if ((availabilityResult.count ?? 0) === 0) {
      return treatmentFailure("publishable", {
        specialtyId: ["Esta especialidad no tiene horarios activos. Configurá al menos una franja de disponibilidad antes de publicar."],
      });
    }
  }

  let existing: {
    slug: string;
    image_path: string | null;
    specialty_id: string;
    duration_minutes: number;
    buffer_minutes: number;
    start_interval_minutes: number;
    service_frequency: "weekly" | "monthly";
    monthly_weekday: number | null;
    monthly_occurrence_ordinals: number[];
    selection_mode: "simple" | "closed_combo" | "combo_with_extras";
    config_enabled: boolean;
    is_active: boolean;
  } | null = null;
  let futureBookings = 0;
  if (!isNew) {
    const treatmentResult = await supabase.from("treatments")
      .select("slug,image_path,specialty_id,duration_minutes,buffer_minutes,start_interval_minutes,service_frequency,monthly_weekday,monthly_occurrence_ordinals,selection_mode,config_enabled,is_active")
      .eq("id", id).single();
    existing = treatmentResult.data;
    if (treatmentResult.error && treatmentResult.error.code !== "PGRST116") {
      return operationalFailure("load_existing", treatmentResult.error.code);
    }
    if (!existing) return treatmentFailure("missing");
    const affectsAgenda = existing.duration_minutes !== parsed.data.durationMinutes
      || (intervals?.enabled && assignment !== intervals.override)
      || existing.buffer_minutes !== parsed.data.bufferMinutes
      || existing.start_interval_minutes !== parsed.data.startIntervalMinutes
      || existing.service_frequency !== parsed.data.serviceFrequency
      || existing.monthly_weekday !== parsed.data.monthlyWeekday
      || existing.monthly_occurrence_ordinals.join(",") !== parsed.data.monthlyOccurrenceOrdinals.join(",")
      || existing.selection_mode !== parsed.data.selectionMode
      || existing.specialty_id !== parsed.data.specialtyId
      || (existing.is_active && !isActive);
    if (affectsAgenda) {
      const bookingsResult = await supabase.from("bookings").select("id", { count: "exact", head: true })
        .eq("treatment_id", id)
        .in("status", [...OCCUPYING_BOOKING_STATUSES])
        .gte("starts_at", new Date().toISOString());
      if (bookingsResult.error) return operationalFailure("load_booking_impact", bookingsResult.error.code);
      futureBookings = bookingsResult.count ?? 0;
      if (futureBookings > 0 && formData.get("confirmImpact") !== "on") {
        return treatmentFailure("impact", { confirmImpact: ["Confirmá el impacto sobre las reservas futuras para continuar."] });
      }
    }
  }

  const submittedImagePath = String(formData.get("imagePath") ?? "").trim() || null;
  let imagePath = existing?.image_path ?? null;
  if (submittedImagePath && submittedImagePath !== existing?.image_path) {
    const { data: finalizedUpload } = await supabase.from("treatment_media_uploads")
      .select("id,final_path,status")
      .eq("user_id", userId)
      .eq("treatment_id", id)
      .eq("final_path", submittedImagePath)
      .eq("status", "finalized")
      .single();
    if (!finalizedUpload) {
      return treatmentFailure("image", { imagePath: ["La carga no pudo verificarse. Volvé a seleccionar la imagen."] });
    }
    imagePath = finalizedUpload.final_path;
  }
  if (imagePath && (!parsed.data.imageAlt || parsed.data.imageAlt.length < 3)) {
    return treatmentFailure("image", {
      imageAlt: ["Describí brevemente lo que se ve en la imagen para poder guardarla."],
    });
  }
  if (isActive) {
    const publicationErrors: Record<string, string[]> = {};
    if (parsed.data.shortDescription.length < 10) publicationErrors.shortDescription = ["Escribí al menos 10 caracteres para publicar."];
    if (parsed.data.description.length < 20) publicationErrors.description = ["Escribí al menos 20 caracteres para publicar."];
    if (!existing?.config_enabled && parsed.data.selectionMode === "simple" && parsed.data.pricePesos <= 0) publicationErrors.pricePesos = ["Ingresá un precio mayor que cero para publicar."];
    if (Object.keys(publicationErrors).length > 0) return treatmentFailure("publishable", publicationErrors);
  }

  const payload = {
    category_id: parsed.data.categoryId,
    specialty_id: parsed.data.specialtyId,
    professional_id: selectedProfessionalIds[0] ?? null,
    requires_professional_assignment: parsed.data.requiresProfessionalAssignment,
    name: parsed.data.name,
    slug: existing?.slug ?? slugifySpecialty(parsed.data.name),
    short_description: parsed.data.shortDescription,
    description: parsed.data.description,
    expectations,
    characteristics,
    duration_minutes: parsed.data.durationMinutes,
    buffer_minutes: parsed.data.bufferMinutes,
    start_interval_minutes: parsed.data.startIntervalMinutes,
    service_frequency: parsed.data.serviceFrequency,
    monthly_weekday: parsed.data.serviceFrequency === "monthly" ? parsed.data.monthlyWeekday : null,
    monthly_occurrence_ordinals: parsed.data.serviceFrequency === "monthly" ? parsed.data.monthlyOccurrenceOrdinals : [],
    selection_mode: parsed.data.selectionMode,
    price_cents: pesosToCents(parsed.data.pricePesos),
    preparation: parsed.data.preparation || null,
    contraindications: parsed.data.contraindications || null,
    image_path: imagePath,
    image_alt: parsed.data.imageAlt || null,
    image_focal_x: percentageToFocalPoint(parsed.data.focalX),
    image_focal_y: percentageToFocalPoint(parsed.data.focalY),
    is_active: isActive,
    display_order: parsed.data.displayOrder,
  };
  if (!payload.slug) {
    return treatmentFailure("invalid", { name: ["El nombre debe contener letras o números para crear la URL."] });
  }

  const params = {
    requested_treatment_id: id,
    requested_values: payload,
    requested_professional_ids: selectedProfessionalIds,
    requested_is_new: isNew,
    expected_updated_at: String(formData.get("expectedUpdatedAt") ?? "") || null,
  };
  const result = intervals?.enabled
    ? await supabase.rpc("save_treatment_with_interval", {
        ...params, selected_minutes: assignment, expected_version: intervals.version,
      })
    : await supabase.rpc("save_admin_treatment", params);
  if (result.error?.message === "interval_version_conflict") {
    return treatmentFailure("stale", {startIntervalMinutes:["Los intervalos cambiaron. Recargá la ficha antes de guardar."]});
  }
  if (result.error) return treatmentMutationFailure(result.error, { isNew, id, supabase });

  revalidatePath("/");
  revalidatePath("/tratamientos");
  revalidatePath(`/tratamientos/${payload.slug}`);
  revalidatePath("/reservar");
  revalidatePath("/admin");
  revalidatePath("/admin/catalogo");
  redirect(`/admin/catalogo/${id}?${isActive ? "published" : "saved"}=1`);
}

export async function updateTreatmentCategory(formData: FormData) {
  const { supabase } = await requireAdmin();
  const parsed = categorySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) catalogRedirect("categoryError=invalid", "categorias");
  const { error } = await supabase.from("treatment_categories").update({
    name: parsed.data.name,
    short_description: parsed.data.shortDescription,
  }).eq("id", parsed.data.categoryId);
  if (error) catalogRedirect("categoryError=save", "categorias");
  revalidatePath("/");
  revalidatePath("/tratamientos");
  revalidatePath("/admin/catalogo");
  catalogRedirect("categorySaved=1", "categorias");
}

export async function deleteTreatment(formData: FormData) {
  const { supabase } = await requireAdmin();
  const requestedTreatmentId = String(formData.get("treatmentId") ?? "");
  const parsed = deleteTreatmentSchema.safeParse({
    treatmentId: requestedTreatmentId,
    confirmationCode: formData.get("confirmationCode"),
    confirmDeletion: formData.get("confirmDeletion"),
  });
  if (!parsed.success) {
    if (z.string().uuid().safeParse(requestedTreatmentId).success) treatmentDeleteRedirect(requestedTreatmentId, "deleteConfirmation");
    catalogRedirect("treatmentError=deleteConfirmation");
  }
  if (!isTreatmentDeleteCodeConfigured()) treatmentDeleteRedirect(parsed.data.treatmentId, "deleteNotConfigured");
  const attempt = await supabase.rpc("register_admin_protected_action_attempt", {
    requested_action: "delete_treatment",
  });
  if (attempt.error || attempt.data !== true) treatmentDeleteRedirect(parsed.data.treatmentId, "deleteRateLimited");
  if (!verifyTreatmentDeleteCode(parsed.data.confirmationCode)) treatmentDeleteRedirect(parsed.data.treatmentId, "deleteCode");
  const guardSecret = process.env.BOOKING_GUARD_SECRET;
  if (!guardSecret || guardSecret.length < 32) treatmentDeleteRedirect(parsed.data.treatmentId, "deleteNotConfigured");

  const [treatmentResult, bookingResult, specialResult, comboResult] = await Promise.all([
    supabase.from("treatments").select("id,slug,image_path").eq("id", parsed.data.treatmentId).single(),
    supabase.from("bookings").select("id", { count: "exact", head: true }).eq("treatment_id", parsed.data.treatmentId),
    supabase.from("monthly_specials").select("id", { count: "exact", head: true }).eq("treatment_id", parsed.data.treatmentId),
    supabase.from("treatment_combos").select("id", { count: "exact", head: true }).eq("treatment_id", parsed.data.treatmentId),
  ]);
  const treatment = treatmentResult.data;
  if (!treatment) treatmentDeleteRedirect(parsed.data.treatmentId, "deleteMissing");
  if (bookingResult.error || specialResult.error || comboResult.error) {
    const incidentId = newIncidentId();
    console.error("admin_treatment_delete_preflight", {
      incidentId,
      bookingCode: bookingResult.error?.code ?? null,
      specialCode: specialResult.error?.code ?? null,
      comboCode: comboResult.error?.code ?? null,
    });
    treatmentDeleteRedirect(parsed.data.treatmentId, "deleteFailed", incidentId);
  }
  if ((bookingResult.count ?? 0) > 0 || (specialResult.count ?? 0) > 0 || (comboResult.count ?? 0) > 0) {
    treatmentDeleteRedirect(parsed.data.treatmentId, "deleteLinked");
  }

  const { error } = await supabase.rpc("delete_treatment_if_unlinked", {
    requested_treatment_id: parsed.data.treatmentId,
    request_guard_secret: guardSecret,
  });
  if (error) {
    const reason = error.code === "23503" ? "deleteLinked" : error.code === "42501" ? "deleteNotConfigured" : "deleteFailed";
    const incidentId = reason === "deleteFailed" ? newIncidentId() : undefined;
    if (incidentId) console.error("admin_treatment_delete", { incidentId, code: error.code ?? "unknown" });
    treatmentDeleteRedirect(parsed.data.treatmentId, reason, incidentId);
  }
  await supabase.rpc("clear_admin_protected_action_attempts", {
    requested_action: "delete_treatment",
  });

  revalidatePath("/");
  revalidatePath("/tratamientos");
  revalidatePath(`/tratamientos/${treatment.slug}`);
  revalidatePath("/reservar");
  revalidatePath("/admin");
  revalidatePath("/admin/catalogo");
  // The image remains immutable for rollback and is reclaimed only by an
  // owner-operated, reference-aware maintenance job.
  catalogRedirect("treatmentDeleted=1");
}
