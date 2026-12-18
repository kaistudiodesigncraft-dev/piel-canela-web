import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TreatmentEditor } from "./TreatmentEditor";

const uploadToSignedUrl = vi.fn(async () => ({ error: null }));
const createIntent = vi.fn(async (treatmentId: string) => {
  void treatmentId;
  return { ok: true, intent: { id: "50000000-0000-4000-8000-000000000001", path: "user/image.webp", token: "signed", expiresAt: new Date(Date.now() + 1000).toISOString() } };
});
const finalizeUpload = vi.fn(async (uploadId: string) => {
  void uploadId;
  return { ok: true, imagePath: "treatments/40000000-0000-4000-8000-000000000001/image.webp", width: 1080, height: 1350 };
});

vi.mock("@/app/admin/catalogo/actions", () => ({
  initialSaveTreatmentState: { status: "idle" },
  saveTreatment: vi.fn(),
  deleteTreatment: vi.fn(),
}));
vi.mock("@/app/admin/removal-actions", () => ({ removeCatalogEntry: vi.fn() }));
vi.mock("@/app/admin/catalogo/media-actions", () => ({
  createTreatmentMediaUploadIntent: (treatmentId: string) => createIntent(treatmentId),
  finalizeTreatmentMediaUpload: (uploadId: string) => finalizeUpload(uploadId),
}));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({ storage: { from: () => ({ uploadToSignedUrl }) } }),
}));
vi.mock("@/lib/admin/treatment-media", async () => {
  const actual = await vi.importActual<typeof import("@/lib/admin/treatment-media")>("@/lib/admin/treatment-media");
  return {
    ...actual,
    normalizeTreatmentImage: vi.fn(async () => ({ blob: new Blob(["webp"], { type: "image/webp" }), width: 1080, height: 1350, sourceInspection: { valid: true, width: 1080, height: 1350 } })),
  };
});

Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:preview") });
Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });

const category = { id: "10000000-0000-4000-8000-000000000001", name: "Bienestar", slug: "bienestar", short_description: "Tratamientos para acompañar el bienestar.", icon_name: "FlowerLotus", display_order: 1, is_active: true };
const specialty = { id: "20000000-0000-4000-8000-000000000001", name: "Masoterapia", is_active: true };
const otherSpecialty = { id: "20000000-0000-4000-8000-000000000002", name: "Estética corporal", is_active: true };
const compatibleProfessional = { id: "30000000-0000-4000-8000-000000000001", specialty_id: specialty.id, specialty_ids: [specialty.id], full_name: "Profesional compatible", public_name: null, is_active: true };
const incompatibleProfessional = { id: "30000000-0000-4000-8000-000000000002", specialty_id: otherSpecialty.id, specialty_ids: [otherSpecialty.id], full_name: "Profesional de otra especialidad", public_name: null, is_active: true };
const savedTreatment = {
  id: "40000000-0000-4000-8000-000000000001",
  updated_at: "2026-10-14T12:00:00.000Z",
  category_id: category.id,
  specialty_id: specialty.id,
  professional_id: compatibleProfessional.id,
  professional_ids: [compatibleProfessional.id],
  requires_professional_assignment: true,
  name: "Relajación profunda",
  slug: "relajacion-profunda",
  short_description: "Una propuesta de relajación corporal.",
  description: "Tratamiento corporal orientado a liberar tensiones y recuperar bienestar.",
  expectations: [],
  characteristics: [],
  duration_minutes: 60,
  buffer_minutes: 15,
  start_interval_minutes: 30 as const,
  service_frequency: "weekly" as const,
  monthly_weekday: null,
  monthly_occurrence_ordinals: [],
  selection_mode: "simple" as const,
  price_cents: 6500000,
  preparation: null,
  contraindications: null,
  image_path: null,
  image_url: null,
  image_alt: null,
  image_focal_x: 0.5,
  image_focal_y: 0.5,
  is_active: true,
  display_order: 1,
  future_booking_count: 0,
  future_booking_count_available: true,
  deletion_usage_available: true,
  total_booking_count: 0,
  monthly_special_count: 0,
  treatment_combo_count: 0,
};

describe("TreatmentEditor", () => {
  beforeEach(() => vi.clearAllMocks());
  const intervals = {allowed:[5,10,30], suggested:5, enabled:true, override:null, used:[], assignments:[], version:"a".repeat(32)};

  it("sugiere el intervalo sólo en altas y conserva el valor base de la ficha", () => {
    const {container} = render(<TreatmentEditor treatmentId={savedTreatment.id} isNew intervals={intervals}
      categories={[category]} specialties={[specialty]} professionals={[]} />);
    expect(screen.getByRole("combobox",{name:/Frecuencia de inicio/})).toHaveValue("5");
    expect(screen.getByText(/09:00, 09:05, 09:10/)).toBeVisible();
    const values = new FormData(container.querySelector("form")!);
    expect(values.get("startIntervalMinutes")).toBe("30");
    expect(values.get("assignedMinutes")).toBe("5");
  });
  it("no personaliza tratamientos existentes sin elegirlo", () => {
    render(<TreatmentEditor treatmentId={savedTreatment.id} isNew={false} intervals={intervals}
      treatment={savedTreatment} categories={[category]} specialties={[specialty]} professionals={[compatibleProfessional]} />);
    expect(screen.getByRole("combobox",{name:/Frecuencia de inicio/})).toHaveValue("original");
  });
  it("requiere confirmar la vuelta al intervalo original", async () => {
    render(<TreatmentEditor treatmentId={savedTreatment.id} isNew={false} intervals={{...intervals,override:10,used:[10]}}
      treatment={savedTreatment} categories={[category]} specialties={[specialty]} professionals={[compatibleProfessional]} />);
    const field = screen.getByRole("combobox",{name:/Frecuencia de inicio/});
    expect(field).toHaveValue("10");
    await userEvent.setup().selectOptions(field,"original");
    expect(field).toHaveValue("original");
    expect(screen.getByRole("checkbox",{name:/Volver al intervalo original/})).toBeRequired();
  });

  it("separates draft saving from publication", () => {
    render(<TreatmentEditor treatmentId="40000000-0000-4000-8000-000000000001" isNew categories={[category]} specialties={[specialty]} professionals={[]} />);
    expect(screen.getByRole("button", { name: "Guardar borrador" })).toHaveAttribute("value", "draft");
    expect(screen.getByRole("button", { name: "Publicar tratamiento" })).toHaveAttribute("value", "publish");
  });

  it("configures exact monthly service days without changing the weekly default", async () => {
    const user = userEvent.setup();
    render(<TreatmentEditor treatmentId="40000000-0000-4000-8000-000000000001" isNew categories={[category]} specialties={[specialty]} professionals={[]} />);

    const frequency = screen.getByRole("combobox", { name: /Cuándo se ofrece/i });
    expect(frequency).toHaveValue("weekly");
    await user.selectOptions(frequency, "monthly");
    await user.selectOptions(screen.getByRole("combobox", { name: /Día de atención/i }), "4");

    expect(screen.getByRole("checkbox", { name: /Primer jueves/i })).toBeChecked();
    expect(screen.getByText("1 vez por mes.")).toBeInTheDocument();
  });

  it("keeps media optional so catalog work can continue without a photograph", () => {
    render(<TreatmentEditor treatmentId="40000000-0000-4000-8000-000000000001" isNew categories={[category]} specialties={[specialty]} professionals={[]} />);

    expect(screen.getByLabelText(/subir o reemplazar imagen/i)).not.toBeRequired();
    expect(screen.getByText(/podés guardar o publicar el tratamiento sin imagen/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Guardar borrador" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Publicar tratamiento" })).toBeEnabled();
  });

  it("only offers professionals enabled for the selected specialty", () => {
    render(<TreatmentEditor treatmentId="40000000-0000-4000-8000-000000000001" isNew categories={[category]} specialties={[specialty, otherSpecialty]} professionals={[compatibleProfessional, incompatibleProfessional]} />);

    expect(screen.getByText(/elegí una especialidad para ver solamente/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Especialidad"), { target: { value: specialty.id } });

    expect(screen.getByRole("checkbox", { name: /profesional compatible/i })).toBeEnabled();
    expect(screen.queryByText("Profesional de otra especialidad")).not.toBeInTheDocument();
  });

  it("clears an assignment when the specialty changes to an incompatible one", async () => {
    const user = userEvent.setup();
    render(<TreatmentEditor treatmentId="40000000-0000-4000-8000-000000000001" isNew categories={[category]} specialties={[specialty, otherSpecialty]} professionals={[compatibleProfessional, incompatibleProfessional]} />);

    fireEvent.change(screen.getByLabelText("Especialidad"), { target: { value: specialty.id } });
    const checkbox = screen.getByRole("checkbox", { name: /profesional compatible/i });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();

    fireEvent.change(screen.getByLabelText("Especialidad"), { target: { value: otherSpecialty.id } });
    expect(screen.queryByText("Profesional compatible")).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /profesional de otra especialidad/i })).not.toBeChecked();
  });

  it("uploads normalized media directly and only then exposes the final path", async () => {
    const user = userEvent.setup();
    const { container } = render(<TreatmentEditor treatmentId="40000000-0000-4000-8000-000000000001" isNew categories={[category]} specialties={[specialty]} professionals={[]} />);
    await user.upload(screen.getByLabelText(/subir o reemplazar imagen/i), new File(["image"], "tratamiento.jpg", { type: "image/jpeg" }));
    expect(await screen.findByText("Imagen lista para guardar.")).toBeInTheDocument();
    expect(uploadToSignedUrl).toHaveBeenCalledTimes(1);
    expect(finalizeUpload).toHaveBeenCalledTimes(1);
    expect(container.querySelector('input[name="imagePath"]')).toHaveValue("treatments/40000000-0000-4000-8000-000000000001/image.webp");
  });

  it("does not invalidate publication when optional media fails", async () => {
    const { normalizeTreatmentImage } = await import("@/lib/admin/treatment-media");
    vi.mocked(normalizeTreatmentImage).mockRejectedValueOnce(new Error("image_decode_failed"));
    const user = userEvent.setup();
    render(<TreatmentEditor treatmentId="40000000-0000-4000-8000-000000000001" isNew categories={[category]} specialties={[specialty]} professionals={[]} />);
    const input = screen.getByLabelText(/subir o reemplazar imagen/i) as HTMLInputElement;
    await user.upload(input, new File(["invalid"], "foto.jpg", { type: "image/jpeg" }));
    expect(await screen.findByText(/el intento fallido se descartó/i)).toBeInTheDocument();
    expect(input.validity.customError).toBe(false);
    expect(input.value).toBe("");
    expect(screen.getByRole("button", { name: "Publicar tratamiento" })).toBeEnabled();
  });

  it("offers the protected removal workflow from an existing treatment", () => {
    render(<TreatmentEditor treatmentId={savedTreatment.id} isNew={false} categories={[category]} specialties={[specialty]} professionals={[compatibleProfessional]} treatment={savedTreatment} />);
    expect(screen.getByRole("button", { name: "Eliminar o archivar tratamiento" })).toBeInTheDocument();
  });
});
