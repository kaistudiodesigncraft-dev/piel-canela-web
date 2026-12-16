import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LiveAdminDashboard } from "./LiveAdminDashboard";
vi.mock("@/app/admin/removal-actions", () => ({ removeCatalogEntry: vi.fn() }));
const { getManualBookingSlotsMock } = vi.hoisted(() => ({ getManualBookingSlotsMock: vi.fn() }));
vi.mock("@/app/admin/actions", () => ({ createAvailabilityException: vi.fn(), createManualBooking: vi.fn(), createSpecialty: vi.fn(), deleteAvailabilityException: vi.fn(), deleteTestBooking: vi.fn(), getManualBookingSlots: getManualBookingSlotsMock, saveMonthlySpecial: vi.fn(), signOutAdmin: vi.fn(), toggleSpecialty: vi.fn() }));
vi.mock("@/app/admin/reservas/actions", () => ({ getBookingRescheduleSlots: () => new Promise(() => undefined), rescheduleBooking: vi.fn(), saveBookingNotes: vi.fn() }));
vi.mock("@/components/admin/WeeklyAvailabilityEditor", () => ({ WeeklyAvailabilityEditor: () => <div>Editor semanal</div> }));
vi.mock("@/components/admin/BookingStatusTransitionForm", () => ({ BookingStatusTransitionForm: () => null }));
const props = {
  adminName: "Recepción", canManageAccess: false, referenceTime: "2026-09-10T12:00:00Z",
  manualBookingAttemptId: "70000000-0000-4000-8000-000000000002", manualBookingFocusId: null,
  specialties: [], rules: [], exceptions: [], treatments: [], treatmentCombos: [], depilationZones: [], treatmentComboExtras: [], zoneOrdersEnabled: true, professionals: [], monthlySpecials: [], bookings: [],
  agenda: { query: { view: "day" as const, date: "2026-09-10", status: "all" as const, page: 1 }, range: { startsAt: null, endsAt: null, previousDate: "2026-09-09", nextDate: "2026-09-11", label: "Hoy" }, total: 0, pageSize: 25, summary: { today: 0, attention: 0, confirmed: 0 } },
};
describe("Reception modules", () => {
  beforeEach(() => {
    getManualBookingSlotsMock.mockReturnValue(new Promise(() => undefined));
  });

  it("separates availability from commercial and reservation forms", () => {
    render(<LiveAdminDashboard {...props} feedback={{ module: "availability" }} />);
    expect(screen.getByText("Editor semanal")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Asignar un turno manual" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Especiales del mes" })).not.toBeInTheDocument();
  });
  it("does not mount an editor from unavailable data and preserves independent modules", () => {
    render(<LiveAdminDashboard {...props} feedback={{}} warnings={["Horarios no pudo cargarse."]} supportCode="qa-incident" unavailable={{ availability: true }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("qa-incident");
    expect(screen.queryByText("Editor semanal")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Agenda y reservas" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Navegación administrativa" })).toBeInTheDocument();
  });
  it("does not represent unavailable summaries as real zero counts", () => {
    render(<LiveAdminDashboard {...props} feedback={{ module: "today" }} unavailable={{ summary: true }} />);
    expect(screen.queryByRole("region", { name: "Resumen operativo" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Agenda y reservas" })).toBeInTheDocument();
  });
  it("offers auto assignment and eligible professionals in manual booking", () => {
    render(<LiveAdminDashboard
      {...props}
      feedback={{ module: "agenda" }}
      specialties={[{ id: "specialty", name: "Estética", slug: "estetica", description: "", display_order: 1, is_active: true }]}
      treatments={[{ id: "treatment", name: "Depilación", specialty_id: "specialty", duration_minutes: 30, buffer_minutes: 10, start_interval_minutes: 15, service_frequency: "weekly", monthly_weekday: null, monthly_occurrence_ordinals: [], selection_mode: "simple", price_cents: 10000, is_active: true }]}
      professionals={[
        { id: "professional-a", full_name: "Agustina", public_name: "Agustina Spertino", specialty_id: null, is_active: true, display_order: 1, specialty_ids: [], treatment_ids: ["treatment"] },
        { id: "professional-b", full_name: "Melina", public_name: null, specialty_id: "other", is_active: true, display_order: 2, specialty_ids: [], treatment_ids: [] },
      ]}
    />);
    expect(screen.getByRole("combobox", { name: /profesional/i })).toHaveTextContent("Autoasignar disponible");
    expect(screen.getByRole("option", { name: "Agustina Spertino" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Melina" })).not.toBeInTheDocument();
  });
  it("allows reception to choose standalone zones without forcing a combo", () => {
    render(<LiveAdminDashboard
      {...props}
      feedback={{ module: "agenda" }}
      specialties={[{ id: "specialty", name: "Estética", slug: "estetica", description: "", display_order: 1, is_active: true }]}
      treatments={[{ id: "treatment", name: "Depilación", specialty_id: "specialty", duration_minutes: 30, buffer_minutes: 10, start_interval_minutes: 15, service_frequency: "weekly", monthly_weekday: null, monthly_occurrence_ordinals: [], selection_mode: "combo_with_extras", price_cents: 0, is_active: true }]}
      depilationZones={[{ id: "zone-a", name: "Axilas", audience: "shared", reference_price_cents: 150000, duration_minutes: 15, is_active: true, display_order: 1 }]}
    />);

    expect(screen.getByRole("combobox", { name: /combo opcional/i })).not.toBeRequired();
    expect(screen.getByRole("option", { name: "Solo zonas sueltas" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /axilas/i })).toBeInTheDocument();
    expect(screen.getByText(/elegí un combo o al menos una zona/i)).toBeInTheDocument();
  });
  const pastBooking = {
      id: "70000000-0000-4000-8000-000000000001", treatment_id: "treatment", treatment_combo_id: null,
      professional_id: null, professional: null, booking_code: "PC-TEST0001", status: "expired" as const,
      starts_at: "2026-09-01T12:00:00Z", ends_at: "2026-09-01T13:00:00Z", duration_snapshot_minutes: 60,
      applied_price_snapshot_cents: 100000, customer_notes: null, internal_notes: null, created_at: "2026-08-01T12:00:00Z",
      rescheduled_at: null, reschedule_count: 0, status_reason: null, status_changed_at: null, deposit_confirmed_at: null,
      completed_at: null, no_show_at: null, combo_name_snapshot: null, package_charge_kind: "standard" as const,
      customer_package_id: null, history: [], customer: { full_name: "Prueba", phone: "3510000000", email: null },
      treatment: { name: "Tratamiento" }, treatment_name_snapshot: null,
  };
  it("muestra los nombres originales de cinco turnos renombrados, incluso si otra ficha reutiliza el nombre", () => {
    const cases = [
      ["Higiene facial c/ microneedling", "Higiene + dermapen con PDRN y exosomas"],
      ["Higiene Facial full con Extracciones", "Higiene Facial full Extracciones"],
      ["Higiene facial + peeling Químico", "Peeling de verano - Efecto GLOW"],
      ["Higiene facial + peeling Químico", "Peeling de verano - Efecto GLOW"],
      ["Higiene facial profunda", "Valoracion facial + Higiene express"],
    ] as const;
    const bookings = cases.map(([original,name],i)=>({
      ...pastBooking, id: String(i), booking_code: "QA-"+i,
      treatment_name_snapshot: original, treatment: {name},
    }));
    render(<LiveAdminDashboard {...props} feedback={{ module:"agenda" }} bookings={bookings} agenda={{...props.agenda,total:5}} />);
    const rows = screen.getAllByRole("article");
    expect(rows).toHaveLength(5);
    cases.forEach(([original,current],i)=>{
      expect(rows[i]).toHaveTextContent(original);
      expect(rows[i]).not.toHaveTextContent(current);
    });
  });
  it("offers protected permanent deletion only for final test reservations", () => {
    const booking = pastBooking;
    render(<LiveAdminDashboard {...props} feedback={{ module: "agenda" }} bookings={[booking]} agenda={{ ...props.agenda, total: 1 }} />);
    expect(screen.getByRole("article")).toHaveTextContent("Tratamiento");

    screen.getByText("Detalle operativo").click();
    expect(screen.getByRole("button", { name: /eliminar reserva de prueba/i })).toBeInTheDocument();
    expect(screen.getByText(/confirmo que pc-test0001 es una reserva de prueba/i)).toBeInTheDocument();
  });

  it("keeps the key on retry and replaces it after the saved booking becomes visible", () => {
    const bookingId = "70000000-0000-4000-8000-000000000001";
    const nextKey = "70000000-0000-4000-8000-000000000003";
    const booking = {
      id: bookingId, treatment_id: "treatment", treatment_combo_id: null, professional_id: null, professional: null,
      booking_code: "PC-TEST0002", status: "confirmed" as const, starts_at: "2026-09-20T12:00:00Z",
      ends_at: "2026-09-20T13:00:00Z", duration_snapshot_minutes: 60, applied_price_snapshot_cents: 100000,
      customer_notes: null, internal_notes: null, created_at: "2026-09-10T12:00:00Z", rescheduled_at: null,
      reschedule_count: 0, status_reason: null, status_changed_at: null, deposit_confirmed_at: null,
      completed_at: null, no_show_at: null, combo_name_snapshot: null, package_charge_kind: "standard" as const,
      customer_package_id: null, history: [], customer: null, treatment: { name: "Tratamiento QA" }, treatment_name_snapshot: " ",
    };
    const { container, rerender } = render(<LiveAdminDashboard {...props} feedback={{ module: "agenda" }} />);
    const formKey = () => container.querySelector('input[name="idempotencyKey"]');
    expect(formKey()).toHaveValue(props.manualBookingAttemptId);
    rerender(<LiveAdminDashboard {...props} manualBookingAttemptId={nextKey} feedback={{ module: "agenda", manualBookingError: "unverified" }} />);
    expect(formKey()).toHaveValue(props.manualBookingAttemptId);
    expect(screen.getByRole("alert")).toHaveTextContent("antes de volver a cargarlo");
    rerender(<LiveAdminDashboard {...props} manualBookingAttemptId={nextKey} manualBookingFocusId={bookingId}
      bookings={[booking]} feedback={{ module: "agenda", manualBookingSaved: "1" }}
      agenda={{ ...props.agenda, query: { ...props.agenda.query, date: "2026-09-20" }, total: 1 }} />);
    expect(formKey()).toHaveValue(nextKey);
    expect(screen.getByRole("article")).toHaveTextContent("Tratamiento QA");
    expect(screen.getByText(/Turno manual guardado: PC-TEST0002/)).toHaveAttribute("role", "status");
    expect(screen.getByLabelText("Fecha de referencia")).toHaveValue("2026-09-20");
    expect(screen.getByRole("link", { name: "Ver todos los turnos del día" })).toHaveAttribute("href", expect.stringContaining("agendaDate=2026-09-20"));
  });
});
