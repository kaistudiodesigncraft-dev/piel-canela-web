import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(),
  quote: vi.fn(), revalidatePath: vi.fn(),
  redirect: vi.fn((url: string): never => { throw new Error(`NEXT_REDIRECT:${url}`); }),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/admin/require-admin", () => ({ requireAdmin: async () => ({ supabase: { rpc: mocks.rpc, from: mocks.from } }) }));
vi.mock("@/lib/supabase/depilation-order", () => ({ createZoneOrderQuote: mocks.quote }));

import { createManualBooking } from "./actions";

const id = "70000000-0000-4000-8000-000000000001";
const treatmentId = "70000000-0000-4000-8000-000000000002";
const attemptId = "70000000-0000-4000-8000-000000000003";
const startsAt = "2026-12-12T01:30:00.000Z";
const focusedDay = "/admin?module=agenda&agendaView=day&agendaDate=2026-12-11";
const validBooking = {
  id, starts_at: startsAt, treatment_combo_id: null, professional_id: null,
  customer: { full_name: "Cliente QA", phone: "3510000000" },
};

function bookingForm(key = attemptId) {
  const form = new FormData();
  Object.entries({ idempotencyKey: key, treatmentId, startsAt, status: "confirmed",
    fullName: " Cliente QA ", phone: "3510000000" }).forEach(([name, value]) => form.set(name, value));
  return form;
}

describe("manual booking save → agenda", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.from.mockReturnValue({ select: mocks.select });
    mocks.select.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockReturnValue({ eq: mocks.eq, maybeSingle: mocks.maybeSingle });
    mocks.rpc.mockResolvedValue({ data: [{ booking_id: id }], error: null });
    mocks.maybeSingle.mockResolvedValue({ data: validBooking, error: null });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("opens the exact future booking on its local day only after read-back", async () => {
    await expect(createManualBooking(bookingForm())).rejects.toThrow(`${focusedDay}&manualBookingSaved=1&manualBookingId=${id}#reservas`);
    expect(mocks.rpc).toHaveBeenCalledWith("create_admin_booking_for_selection", expect.objectContaining({ requested_idempotency_key: attemptId }));
    expect(mocks.from).toHaveBeenCalledWith("bookings");
    expect(mocks.eq.mock.calls).toEqual([["id", id], ["idempotency_key", attemptId], ["treatment_id", treatmentId], ["starts_at", startsAt]]);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin");
  });

  it("checks the same receipt for manual Depilación orders", async () => {
    vi.stubEnv("DEPILATION_ZONES_ENABLED", "true");
    vi.stubEnv("BOOKING_GUARD_SECRET", "s".repeat(32));
    const zoneId = "70000000-0000-4000-8000-000000000005";
    const form = bookingForm();
    form.set("zoneOrder", "on");
    form.append("zoneIds", zoneId);
    mocks.quote.mockResolvedValue({ payload: "quote", signature: "signature" });
    await expect(createManualBooking(form)).rejects.toThrow(`${focusedDay}&manualBookingSaved=1&manualBookingId=${id}#reservas`);
    expect(mocks.quote).toHaveBeenCalledWith(treatmentId, null, [zoneId], "s".repeat(32));
    expect(mocks.rpc).toHaveBeenCalledWith("create_admin_booking_for_zone_order", expect.objectContaining({ requested_idempotency_key: attemptId }));
  });

  it("does not announce success for an empty RPC receipt or an old booking", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: [], error: null });
    await expect(createManualBooking(bookingForm())).rejects.toThrow(`${focusedDay}&manualBookingError=unverified#reservas`);
    expect(mocks.from).not.toHaveBeenCalled();

    mocks.maybeSingle.mockResolvedValueOnce({ data: { ...validBooking, customer: { full_name: "Otro turno QA", phone: "3510000001" } }, error: null });
    await expect(createManualBooking(bookingForm())).rejects.toThrow(`${focusedDay}&manualBookingError=unverified#reservas`);

    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    await expect(createManualBooking(bookingForm())).rejects.toThrow(`${focusedDay}&manualBookingError=unverified#reservas`);
  });

  it("forwards the same key on request replay and a distinct key for a new attempt", async () => {
    const nextKey = "70000000-0000-4000-8000-000000000004";
    for (const key of [attemptId, attemptId, nextKey]) {
      await expect(createManualBooking(bookingForm(key))).rejects.toThrow("manualBookingSaved=1");
    }
    expect(mocks.rpc.mock.calls.map(([, args]) => args.requested_idempotency_key)).toEqual([attemptId, attemptId, nextKey]);
  });

  it("keeps a genuine availability conflict separate from unverified saves", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "slot_not_available" } });
    await expect(createManualBooking(bookingForm())).rejects.toThrow("/admin?manualBookingError=conflict#asignar");
    expect(mocks.from).not.toHaveBeenCalled();
  });
});
