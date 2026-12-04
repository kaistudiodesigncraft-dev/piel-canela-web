"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { manualBookingAgendaHref } from "@/lib/admin/agenda";
import {
  adminSubmittedDateTimeToIso,
  argentinaLocalDateTimeToIso,
  pesosToCents,
  slugifySpecialty,
} from "@/lib/admin/operations";
import { ADMIN_IMAGE_MAX_BYTES, ADMIN_IMAGE_TYPES, hasExpectedImageSignature } from "@/lib/admin/image-upload";
import { isOperationalAdminRole, requireAdmin } from "@/lib/admin/require-admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createZoneOrderQuote } from "@/lib/supabase/depilation-order";
import { treatmentUsesCombos, type TreatmentSelectionMode } from "@/domain/treatment";
import {
  isTreatmentDeleteCodeConfigured,
  verifyTreatmentDeleteCode,
} from "@/lib/admin/treatment-delete-code";

const loginSchema = z.object({ email: z.string().email(), password: z.string().min(8) });
const weeklyAvailabilityRuleSchema = z.object({
  weekday: z.number().int().min(0).max(6),
  start_time: z.string().regex(/^\d{2}:\d{2}$/),
  end_time: z.string().regex(/^\d{2}:\d{2}$/),
}).refine((rule) => rule.start_time < rule.end_time);
const weeklyAvailabilitySchema = z.object({
  specialtyId: z.string().uuid(),
  rules: z.array(weeklyAvailabilityRuleSchema).max(56),
});
const specialtySchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500),
});
const bookingStatusSchema = z.enum([
  "pending", "awaiting_deposit", "confirmed", "completed", "cancelled", "no_show", "expired",
]);
const deleteBookingSchema = z.object({
  bookingId: z.string().uuid(),
  confirmationCode: z.string().trim().min(4).max(128),
  confirmTestReservation: z.literal("on"),
});
const initialBookingStatusSchema = z.enum(["pending", "awaiting_deposit", "confirmed"]);
const manualBookingSchema = z.object({
  idempotencyKey: z.string().uuid(),
  treatmentId: z.string().uuid(),
  comboId: z.string().uuid().optional(),
  extraIds: z.array(z.string().uuid()).max(24).default([]),
  zoneOrder: z.boolean().default(false),
  zoneIds: z.array(z.string().uuid()).max(100).default([]),
  monthlySpecialId: z.string().uuid().optional(),
  professionalId: z.string().uuid().optional(),
  startsAt: z.string(),
  status: initialBookingStatusSchema,
  fullName: z.string().trim().min(2).max(100),
  phone: z.string().trim().min(8).max(30),
  email: z.string().trim().email().max(180).optional(),
  customerNotes: z.string().trim().max(240).optional(),
  internalNotes: z.string().trim().max(1000).optional(),
});
const manualBookingAvailabilitySchema = z.object({
  treatmentId: z.string().uuid(),
  comboId: z.string().uuid().optional(),
  extraIds: z.array(z.string().uuid()).max(24).default([]),
  zoneOrder: z.boolean().default(false),
  zoneIds: z.array(z.string().uuid()).max(100).default([]),
  professionalId: z.string().uuid().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
const manualBookingReceipt = z.tuple([z.object({ booking_id: z.string().uuid() })]);
const availabilityExceptionSchema = z.object({
  specialtyId: z.string().uuid(),
  kind: z.enum(["open", "blocked"]),
  startsAt: z.string(),
  endsAt: z.string(),
  publicReason: z.string().trim().max(180).optional(),
  internalReason: z.string().trim().max(500).optional(),
});
const monthlySpecialSchema = z.object({
  specialId: z.string().uuid().optional(),
  treatmentId: z.string().uuid(),
  title: z.string().trim().min(2).max(120),
  shortDescription: z.string().trim().min(10).max(240),
  detail: z.string().trim().min(20).max(1400),
  imageAlt: z.string().trim().min(3).max(240),
  specialPricePesos: z.coerce.number().int().min(0),
  referencePricePesos: z.coerce.number().int().positive().optional(),
  startsAt: z.string(),
  endsAt: z.string(),
  terms: z.string().trim().max(500).optional(),
  displayOrder: z.coerce.number().int().min(1).max(4),
});
const imageExtension: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif",
};

export async function signInAdmin(formData: FormData) {
  const parsed = loginSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/admin/login?error=invalid");
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) redirect("/admin/login?error=credentials");
  const userId = data.user?.id;
  const { data: profile } = userId
    ? await supabase
        .from("profiles")
        .select("is_active,role")
        .eq("user_id", userId)
        .maybeSingle()
    : { data: null };
  if (!profile?.is_active || !isOperationalAdminRole(profile.role)) {
    await supabase.auth.signOut();
    redirect("/admin/login?error=profile");
  }
  redirect("/admin");
}

export async function signOutAdmin() {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect("/admin/login");
}

export async function createSpecialty(formData: FormData) {
  const { supabase } = await requireAdmin();
  const parsed = specialtySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/admin?specialtyError=invalid#especialidades");
  const slug = slugifySpecialty(parsed.data.name);
  if (!slug) redirect("/admin?specialtyError=invalid#especialidades");
  const { data: last } = await supabase.from("specialties").select("display_order")
    .order("display_order", { ascending: false }).limit(1).maybeSingle();
  const { error } = await supabase.from("specialties").insert({
    name: parsed.data.name,
    slug,
    description: parsed.data.description,
    display_order: (last?.display_order ?? 0) + 1,
    is_active: formData.get("isActive") === "on",
  });
  if (error) redirect(`/admin?specialtyError=${error.code === "23505" ? "duplicate" : "save"}#especialidades`);
  revalidatePath("/admin");
  redirect("/admin?specialtySaved=1#especialidades");
}

export async function toggleSpecialty(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = z.string().uuid().safeParse(formData.get("id"));
  const isActive = z.enum(["true", "false"]).safeParse(formData.get("isActive"));
  if (!id.success || !isActive.success) redirect("/admin?specialtyError=invalid#especialidades");
  const { error } = await supabase.from("specialties")
    .update({ is_active: isActive.data === "true" }).eq("id", id.data);
  if (error) redirect("/admin?specialtyError=save#especialidades");
  revalidatePath("/admin");
  redirect("/admin?specialtySaved=1#especialidades");
}

export interface WeeklyAvailabilityActionState {
  status: "idle" | "error";
  error?: "invalid" | "overlap" | "specialty" | "save";
}

export async function saveWeeklyAvailability(
  _previousState: WeeklyAvailabilityActionState,
  formData: FormData,
): Promise<WeeklyAvailabilityActionState> {
  const { supabase } = await requireAdmin();
  let rules: unknown;
  try {
    rules = JSON.parse(String(formData.get("rules") ?? "[]"));
  } catch {
    return { status: "error", error: "invalid" };
  }
  const parsed = weeklyAvailabilitySchema.safeParse({
    specialtyId: formData.get("specialtyId"),
    rules,
  });
  if (!parsed.success) return { status: "error", error: "invalid" };

  const { error } = await supabase.rpc("replace_specialty_weekly_availability", {
    requested_specialty_id: parsed.data.specialtyId,
    requested_rules: parsed.data.rules,
  });
  if (error) {
    if (error.message.includes("overlap")) return { status: "error", error: "overlap" };
    if (error.message.includes("specialty")) return { status: "error", error: "specialty" };
    if (error.message.includes("invalid")) return { status: "error", error: "invalid" };
    return { status: "error", error: "save" };
  }
  revalidatePath("/admin");
  revalidatePath("/reservar");
  redirect(`/admin?availabilitySaved=1&availabilitySpecialty=${parsed.data.specialtyId}#disponibilidad`);
}

export async function createAvailabilityException(formData: FormData) {
  const { supabase, userId } = await requireAdmin();
  const parsed = availabilityExceptionSchema.safeParse({
    specialtyId: formData.get("specialtyId"), kind: formData.get("kind"),
    startsAt: formData.get("startsAt"), endsAt: formData.get("endsAt"),
    publicReason: formData.get("publicReason") || undefined,
    internalReason: formData.get("internalReason") || undefined,
  });
  const startsAt = parsed.success ? argentinaLocalDateTimeToIso(parsed.data.startsAt) : null;
  const endsAt = parsed.success ? argentinaLocalDateTimeToIso(parsed.data.endsAt) : null;
  if (!parsed.success || !startsAt || !endsAt || startsAt >= endsAt) {
    redirect("/admin?exceptionError=invalid#excepciones");
  }
  const { error } = await supabase.from("availability_exceptions").insert({
    specialty_id: parsed.data.specialtyId, kind: parsed.data.kind,
    starts_at: startsAt, ends_at: endsAt,
    public_reason: parsed.data.publicReason || null,
    internal_reason: parsed.data.internalReason || null,
    created_by: userId,
  });
  if (error) redirect("/admin?exceptionError=save#excepciones");
  revalidatePath("/admin");
  redirect("/admin?exceptionSaved=1#excepciones");
}

export async function deleteAvailabilityException(formData: FormData) {
  const { supabase } = await requireAdmin();
  const id = z.string().uuid().safeParse(formData.get("id"));
  if (!id.success) redirect("/admin?exceptionError=invalid#excepciones");
  const { error } = await supabase.from("availability_exceptions").delete().eq("id", id.data);
  if (error) redirect("/admin?exceptionError=delete#excepciones");
  revalidatePath("/admin");
  redirect("/admin?exceptionSaved=1#excepciones");
}

export async function createManualBooking(formData: FormData) {
  const { supabase } = await requireAdmin();
  const parsed = manualBookingSchema.safeParse({
    idempotencyKey: formData.get("idempotencyKey"),
    treatmentId: formData.get("treatmentId"),
    comboId: formData.get("comboId") || undefined,
    extraIds: formData.getAll("extraIds"),
    zoneOrder: formData.get("zoneOrder") === "on",
    zoneIds: formData.getAll("zoneIds"),
    monthlySpecialId: formData.get("monthlySpecialId") || undefined,
    professionalId: formData.get("professionalId") || undefined,
    startsAt: formData.get("startsAt"), status: formData.get("status"),
    fullName: formData.get("fullName"), phone: formData.get("phone"),
    email: formData.get("email") || undefined,
    customerNotes: formData.get("customerNotes") || undefined,
    internalNotes: formData.get("internalNotes") || undefined,
  });
  const startsAt = parsed.success ? adminSubmittedDateTimeToIso(parsed.data.startsAt) : null;
  if (!parsed.success || !startsAt) redirect("/admin?manualBookingError=invalid#asignar");
  let result: { data: unknown; error: { message: string } | null };
  if (parsed.data.zoneOrder) {
    if (process.env.DEPILATION_ZONES_ENABLED !== "true"
      || parsed.data.monthlySpecialId || parsed.data.extraIds.length
      || (!parsed.data.comboId && parsed.data.zoneIds.length === 0)) {
      redirect("/admin?manualBookingError=invalid#asignar");
    }
    const secret = process.env.BOOKING_GUARD_SECRET;
    if (!secret || secret.length < 32) redirect("/admin?manualBookingError=save#asignar");
    try {
      const quote = await createZoneOrderQuote(
        parsed.data.treatmentId, parsed.data.comboId ?? null, parsed.data.zoneIds, secret,
      );
      result = await supabase.rpc("create_admin_booking_for_zone_order", {
        payload: quote.payload,
        signature: quote.signature,
        requested_starts_at: startsAt,
        requested_status: parsed.data.status,
        requested_idempotency_key: parsed.data.idempotencyKey,
        customer_full_name: parsed.data.fullName,
        customer_phone: parsed.data.phone,
        customer_email: parsed.data.email ?? "",
        customer_notes: parsed.data.customerNotes ?? "",
        internal_notes: parsed.data.internalNotes ?? "",
        requested_professional_id: parsed.data.professionalId ?? null,
      });
    } catch {
      redirect("/admin?manualBookingError=invalid#asignar");
    }
  } else {
    result = await supabase.rpc("create_admin_booking_for_selection", {
      requested_treatment_id: parsed.data.treatmentId,
      requested_combo_id: parsed.data.comboId ?? null,
      requested_monthly_special_id: parsed.data.monthlySpecialId ?? null,
      requested_starts_at: startsAt,
      requested_status: parsed.data.status,
      requested_idempotency_key: parsed.data.idempotencyKey,
      customer_full_name: parsed.data.fullName,
      customer_phone: parsed.data.phone,
      customer_email: parsed.data.email ?? "",
      customer_notes: parsed.data.customerNotes ?? "",
      internal_notes: parsed.data.internalNotes ?? "",
      requested_extra_ids: parsed.data.extraIds,
      requested_professional_id: parsed.data.professionalId ?? null,
    });
  }
  if (result.error) {
    const reason = result.error.message.includes("slot_not_available") ? "conflict" : "save";
    redirect(`/admin?manualBookingError=${reason}#asignar`);
  }
  const receipt = manualBookingReceipt.safeParse(result.data);
  revalidatePath("/admin");
  if (!receipt.success) redirect(manualBookingAgendaHref(startsAt));

  // An idempotent RPC can return an existing row. Verify it belongs to this request
  // before claiming success, using the same authenticated read as the agenda.
  const { data: booking, error: lookupError } = await supabase.from("bookings")
    .select("id,starts_at,treatment_combo_id,professional_id,customer:customers(full_name,phone)")
    .eq("id", receipt.data[0].booking_id)
    .eq("idempotency_key", parsed.data.idempotencyKey)
    .eq("treatment_id", parsed.data.treatmentId)
    .eq("starts_at", startsAt)
    .maybeSingle();
  const customer = Array.isArray(booking?.customer) ? booking.customer[0] : booking?.customer;
  if (lookupError || !booking || customer?.full_name !== parsed.data.fullName || customer.phone !== parsed.data.phone
    || booking.treatment_combo_id !== (parsed.data.comboId ?? null)
    || (parsed.data.professionalId && booking.professional_id !== parsed.data.professionalId)) {
    redirect(manualBookingAgendaHref(startsAt));
  }
  redirect(manualBookingAgendaHref(booking.starts_at, booking.id));
}

export type ManualBookingSlotsResult =
  | { ok: true; slots: { startsAt: string; endsAt: string }[] }
  | { ok: false; reason: "invalid" | "unavailable" | "server" };

export async function getManualBookingSlots(input: unknown): Promise<ManualBookingSlotsResult> {
  const { supabase } = await requireAdmin();
  const parsed = manualBookingAvailabilitySchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const offeredResult = await supabase.rpc("is_treatment_offered_on_date", {
    requested_treatment_id: parsed.data.treatmentId,
    requested_date: parsed.data.date,
  });
  if (offeredResult.error) return { ok: false, reason: "server" };
  if (!offeredResult.data) return { ok: true, slots: [] };
  if (parsed.data.zoneOrder) {
    if (process.env.DEPILATION_ZONES_ENABLED !== "true" || parsed.data.extraIds.length
      || (!parsed.data.comboId && parsed.data.zoneIds.length === 0)) {
      return { ok: false, reason: "invalid" };
    }
    const secret = process.env.BOOKING_GUARD_SECRET;
    if (!secret || secret.length < 32) return { ok: false, reason: "server" };
    try {
      const quote = await createZoneOrderQuote(
        parsed.data.treatmentId, parsed.data.comboId ?? null, parsed.data.zoneIds, secret,
      );
      const { data, error } = await supabase.rpc("get_admin_available_slots_for_zone_order", {
        payload: quote.payload,
        signature: quote.signature,
        requested_date: parsed.data.date,
        requested_professional_id: parsed.data.professionalId ?? null,
      });
      if (error) return { ok: false, reason: error.message.includes("not_available") ? "unavailable" : "server" };
      return {
        ok: true,
        slots: ((data ?? []) as { starts_at: string; ends_at: string }[]).map((slot) => ({
          startsAt: slot.starts_at,
          endsAt: slot.ends_at,
        })),
      };
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  }
  const payload = {
    requested_treatment_id: parsed.data.treatmentId,
    requested_combo_id: parsed.data.comboId ?? null,
    requested_date: parsed.data.date,
    requested_extra_ids: parsed.data.extraIds,
    requested_professional_id: parsed.data.professionalId ?? null,
  };
  const { data, error } = await supabase.rpc("get_admin_available_slots_for_selection", payload);
  if (error) return { ok: false, reason: error.message.includes("not_available") ? "unavailable" : "server" };
  return {
    ok: true,
    slots: ((data ?? []) as { starts_at: string; ends_at: string }[]).map((slot) => ({
      startsAt: slot.starts_at,
      endsAt: slot.ends_at,
    })),
  };
}

export async function updateBookingStatus(formData: FormData) {
  const { supabase } = await requireAdmin();
  const bookingId = z.string().uuid().safeParse(formData.get("bookingId"));
  const nextStatus = bookingStatusSchema.safeParse(formData.get("status"));
  const reason = z.string().trim().max(500).optional().safeParse(formData.get("reason") || undefined);
  if (!bookingId.success || !nextStatus.success || !reason.success) redirect("/admin?bookingError=invalid#reservas");
  const { error } = await supabase.rpc("transition_admin_booking", {
    requested_booking_id: bookingId.data,
    requested_status: nextStatus.data,
    requested_reason: reason.data ?? null,
  });
  if (error) {
    const errorCode = error.message.includes("status_reason_required")
      ? "reason"
      : error.message.includes("booking_start_passed")
        ? "past"
        : error.code === "23P01"
          ? "conflict"
      : error.message.includes("invalid_status_transition")
        ? "transition"
        : "save";
    redirect(`/admin?bookingError=${errorCode}#reservas`);
  }
  revalidatePath("/admin");
  revalidatePath("/admin/clientes");
  revalidatePath("/admin/seguridad");
  redirect("/admin?bookingSaved=1#reservas");
}

function bookingDeleteRedirect(error?: string, incidentId?: string): never {
  const params = new URLSearchParams({ module: "agenda", agendaView: "all" });
  if (error) params.set("bookingDeleteError", error);
  else params.set("bookingDeleted", "1");
  if (incidentId) params.set("support", incidentId);
  redirect(`/admin?${params.toString()}#reservas`);
}

export async function deleteTestBooking(formData: FormData) {
  const { supabase } = await requireAdmin();
  const parsed = deleteBookingSchema.safeParse({
    bookingId: formData.get("bookingId"),
    confirmationCode: formData.get("confirmationCode"),
    confirmTestReservation: formData.get("confirmTestReservation"),
  });
  if (!parsed.success) bookingDeleteRedirect("confirmation");
  if (!isTreatmentDeleteCodeConfigured()) bookingDeleteRedirect("configuration");

  const attempt = await supabase.rpc("register_admin_protected_action_attempt", {
    requested_action: "delete_booking",
  });
  if (attempt.error || attempt.data !== true) bookingDeleteRedirect("rateLimited");
  if (!verifyTreatmentDeleteCode(parsed.data.confirmationCode)) bookingDeleteRedirect("code");

  const guardSecret = process.env.BOOKING_GUARD_SECRET;
  if (!guardSecret || guardSecret.length < 32) bookingDeleteRedirect("configuration");

  const { error } = await supabase.rpc("delete_booking_if_safe", {
    requested_booking_id: parsed.data.bookingId,
    request_guard_secret: guardSecret,
  });
  if (error) {
    const reason = error.message.includes("booking_must_be_final")
      ? "active"
      : error.message.includes("booking_has_package_history")
        ? "package"
        : error.code === "42501"
          ? "configuration"
          : error.code === "P0002"
            ? "missing"
            : "save";
    const incidentId = reason === "save" ? randomUUID().slice(0, 8).toUpperCase() : undefined;
    if (incidentId) console.error("admin_booking_delete", { incidentId, code: error.code ?? "unknown" });
    bookingDeleteRedirect(reason, incidentId);
  }

  await supabase.rpc("clear_admin_protected_action_attempts", {
    requested_action: "delete_booking",
  });
  revalidatePath("/admin");
  revalidatePath("/admin/clientes");
  revalidatePath("/admin/seguridad");
  bookingDeleteRedirect();
}

export async function saveMonthlySpecial(formData: FormData) {
  const { supabase, userId } = await requireAdmin();
  const parsed = monthlySpecialSchema.safeParse({
    specialId: formData.get("specialId") || undefined,
    treatmentId: formData.get("treatmentId"), title: formData.get("title"),
    shortDescription: formData.get("shortDescription"), detail: formData.get("detail"),
    imageAlt: formData.get("imageAlt"), specialPricePesos: formData.get("specialPricePesos"),
    referencePricePesos: formData.get("referencePricePesos") || undefined,
    startsAt: formData.get("startsAt"), endsAt: formData.get("endsAt"),
    terms: formData.get("terms") || undefined, displayOrder: formData.get("displayOrder"),
  });
  const startsAt = parsed.success ? argentinaLocalDateTimeToIso(parsed.data.startsAt) : null;
  const endsAt = parsed.success ? argentinaLocalDateTimeToIso(parsed.data.endsAt) : null;
  if (!parsed.success || !startsAt || !endsAt || startsAt >= endsAt) {
    redirect("/admin?specialError=invalid#especiales-mes");
  }
  const { data: selectedTreatment } = await supabase.from("treatments")
    .select("selection_mode").eq("id", parsed.data.treatmentId).single();
  if (!selectedTreatment) redirect("/admin?specialError=treatment#especiales-mes");
  const pricingMode = treatmentUsesCombos(selectedTreatment.selection_mode as TreatmentSelectionMode) ? "combo_catalog" : "special_price";
  const specialPrice = pricingMode === "combo_catalog" ? 0 : pesosToCents(parsed.data.specialPricePesos);
  const referencePrice = pricingMode === "combo_catalog" ? null : parsed.data.referencePricePesos ? pesosToCents(parsed.data.referencePricePesos) : null;
  if ((pricingMode === "special_price" && specialPrice <= 0) || (referencePrice !== null && referencePrice <= specialPrice)) {
    redirect("/admin?specialError=price#especiales-mes");
  }
  let imagePath: string | null = null;
  let previousImagePath: string | null = null;
  let uploadedImagePath: string | null = null;
  if (parsed.data.specialId) {
    const { data: current } = await supabase.from("monthly_specials")
      .select("image_path").eq("id", parsed.data.specialId).single();
    imagePath = current?.image_path ?? null;
    previousImagePath = imagePath;
  }
  const file = formData.get("imageFile");
  if (file instanceof File && file.size > 0) {
    if (file.size > ADMIN_IMAGE_MAX_BYTES || !ADMIN_IMAGE_TYPES.has(file.type) || !(await hasExpectedImageSignature(file))) {
      redirect("/admin?specialError=image#especiales-mes");
    }
    imagePath = `specials/${randomUUID()}.${imageExtension[file.type]}`;
    uploadedImagePath = imagePath;
    const { error: uploadError } = await supabase.storage.from("treatment-media")
      .upload(imagePath, file, { contentType: file.type, upsert: false });
    if (uploadError) redirect("/admin?specialError=upload#especiales-mes");
  }
  if (!imagePath) redirect("/admin?specialError=imageRequired#especiales-mes");
  const payload = {
    treatment_id: parsed.data.treatmentId,
    title: parsed.data.title,
    short_description: parsed.data.shortDescription,
    detail: parsed.data.detail,
    image_path: imagePath,
    image_alt: parsed.data.imageAlt,
    pricing_mode: pricingMode,
    special_price_cents: specialPrice,
    reference_price_cents: referencePrice,
    starts_at: startsAt,
    ends_at: endsAt,
    terms: parsed.data.terms || null,
    is_active: formData.get("isActive") === "on",
    display_order: parsed.data.displayOrder,
  };
  const result = parsed.data.specialId
    ? await supabase.from("monthly_specials").update(payload).eq("id", parsed.data.specialId)
    : await supabase.from("monthly_specials").insert({ ...payload, created_by: userId });
  if (result.error) {
    if (uploadedImagePath) await supabase.storage.from("treatment-media").remove([uploadedImagePath]);
    redirect(`/admin?specialError=${result.error.code === "23P01" ? "overlap" : "save"}#especiales-mes`);
  }
  if (uploadedImagePath && previousImagePath && previousImagePath !== uploadedImagePath
    && !previousImagePath.startsWith("/") && !previousImagePath.startsWith("https://")) {
    await supabase.storage.from("treatment-media").remove([previousImagePath]);
  }
  revalidatePath("/");
  revalidatePath("/tratamientos");
  revalidatePath("/admin");
  redirect("/admin?specialSaved=1#especiales-mes");
}
