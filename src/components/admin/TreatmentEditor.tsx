"use client";

import { AlertCircle, Check, Eye, ImageIcon, LoaderCircle, Settings2, UploadCloud } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { preserveSubmittedForm } from "@/lib/admin/preserve-form";
import { exampleStarts, type IntervalSettings } from "@/lib/admin/interval-settings";
import { preventImplicitFormSubmit } from "@/lib/admin/form-safety";
import { useUnsavedChangesGuard } from "@/lib/admin/use-unsaved-changes-guard";
import { useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import {
  saveTreatment,
} from "@/app/admin/catalogo/actions";
import {
  createTreatmentMediaUploadIntent,
  finalizeTreatmentMediaUpload,
} from "@/app/admin/catalogo/media-actions";
import { focalPointToPercentage, linesToAdminText } from "@/lib/admin/catalog";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  initialSaveTreatmentState,
  treatmentSaveRequiresReload,
  type SaveTreatmentState,
} from "@/lib/admin/treatment-action-state";
import {
  normalizeTreatmentImage,
  TREATMENT_MEDIA_INGEST_BUCKET,
  type TreatmentMediaStage,
} from "@/lib/admin/treatment-media";
import type {
  AdminCategoryRow,
  AdminProfessionalRow,
  AdminSpecialtyRow,
  AdminTreatmentRow,
} from "@/lib/admin/treatment-editor-types";
import { CatalogRemovalDialog } from "./CatalogRemovalDialog";
import type { SpecialReassignmentTarget } from "@/lib/admin/catalog-removal";

interface TreatmentEditorProps {
  intervals?: IntervalSettings | null;
  treatmentId: string;
  isNew: boolean;
  categories: AdminCategoryRow[];
  specialties: AdminSpecialtyRow[];
  professionals: AdminProfessionalRow[];
  treatment?: AdminTreatmentRow;
  specialReassignmentTargets?: SpecialReassignmentTarget[];
}

const treatmentErrorMessages: Record<string, string> = {
  impact: "El cambio puede afectar reservas futuras.",
  publishable: "Faltan datos necesarios para publicar.",
  professional: "La asignación profesional no es válida.",
  duplicate: "La URL del tratamiento ya está en uso.",
  lists: "Revisá las listas de información pública.",
  image: "La carga de imagen no pudo verificarse.",
  taxonomy: "La categoría o especialidad ya no está disponible.",
  missing: "El tratamiento ya no existe o no está disponible.",
  invalid: "Hay datos que necesitan corrección.",
  save: "No pudimos guardar el tratamiento.",
  stale: "Este tratamiento cambió mientras lo editabas. Tus datos siguen aquí: comparalos con la versión actual antes de volver a guardar.",
  unexpected: "Se interrumpió el guardado. Volvé a intentar.",
  deleteRateLimited: "Se alcanzó el límite de intentos de eliminación. Por seguridad, esperá una hora antes de volver a probar.",
};

const mediaStageLabels: Record<TreatmentMediaStage, string> = {
  idle: "Elegí una imagen para comenzar.",
  preparing: "Preparando y quitando metadatos…",
  uploading: "Subiendo directamente al espacio seguro…",
  processing: "Verificando el archivo…",
  completed: "Imagen lista para guardar.",
  failed: "La imagen no se pudo preparar.",
};

const weekdays = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"] as const;
const monthlyOccurrences = [
  { value: 1, label: "Primer" },
  { value: 2, label: "Segundo" },
  { value: 3, label: "Tercer" },
  { value: 4, label: "Cuarto" },
  { value: -1, label: "Último" },
] as const;

function FieldError({ id, messages }: { id: string; messages?: string[] }) {
  if (!messages?.length) return null;
  return <span className="admin-field-error" id={id}>{messages[0]}</span>;
}

function TreatmentActionFeedback({ state, formId }: { state: SaveTreatmentState; formId: string }) {
  const feedbackRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status !== "idle") feedbackRef.current?.focus();
  }, [state]);
  if (state.status === "idle") return null;
  const fields = Object.entries(state.fieldErrors ?? {});
  const knownTitle = treatmentErrorMessages[state.error ?? ""];
  const unknownCode = !knownTitle && state.error ? state.error : null;
  return (
    <div className="form-message form-message--error admin-form-error-summary" role="alert" tabIndex={-1} ref={feedbackRef}>
      <strong>{knownTitle ?? "No pudimos guardar los cambios."}</strong>
      {fields.length > 0 ? (
        <ul>{fields.map(([field, messages]) => <li key={field}><a href={`#${formId}-${field}`}>{messages[0]}</a></li>)}</ul>
      ) : treatmentSaveRequiresReload(state) ? (
        <p>Recargá la versión actual para continuar. Antes, copiá cualquier texto que quieras conservar.</p>
      ) : (
        <p>Volvé a intentar. Tus datos siguen en el formulario.</p>
      )}
      {treatmentSaveRequiresReload(state) ? (
        <button className="button button--quiet" type="button" onClick={() => window.location.reload()}>
          Recargar versión actual
        </button>
      ) : null}
      {unknownCode ? <small>Detalle técnico: {unknownCode}</small> : null}
      {state.incidentId ? <small>Código de soporte: {state.incidentId}</small> : null}
    </div>
  );
}

function EditorSubmitButtons({ isNew, isPublished, mediaBusy, requiresReload }: { isNew: boolean; isPublished: boolean; mediaBusy: boolean; requiresReload: boolean }) {
  const { pending } = useFormStatus();
  const disabled = pending || mediaBusy || requiresReload;
  return (
    <div className="admin-treatment-editor-actions">
      <button className="button button--quiet" type="submit" name="submitIntent" value="draft" formNoValidate disabled={disabled}>
        {pending ? "Guardando…" : isPublished ? "Desactivar y guardar" : isNew ? "Guardar borrador" : "Guardar borrador"}
      </button>
      <button className="button button--primary" type="submit" name="submitIntent" value="publish" disabled={disabled}>
        {pending ? "Publicando…" : isPublished ? "Guardar publicado" : "Publicar tratamiento"}
      </button>
    </div>
  );
}


export function TreatmentEditor({ treatmentId, isNew, categories, specialties, professionals, treatment, intervals, specialReassignmentTargets = [] }: TreatmentEditorProps) {
  const formId = `treatment-${treatmentId}`;
  const [actionState, formAction] = useActionState(saveTreatment, initialSaveTreatmentState);
  const [selectedSpecialty, setSelectedSpecialty] = useState(treatment?.specialty_id ?? "");
  const [selectedProfessionals, setSelectedProfessionals] = useState<string[]>(treatment?.professional_ids ?? (treatment?.professional_id ? [treatment.professional_id] : []));
  const [durationMinutes, setDurationMinutes] = useState(treatment?.duration_minutes ?? 60);
  const [bufferMinutes, setBufferMinutes] = useState(treatment?.buffer_minutes ?? 15);
  const original = treatment?.start_interval_minutes ?? 30;
  const [baseInterval, setBaseInterval] = useState<number>(original);
  const [assignment, setAssignment] = useState<number | null>(
    isNew && intervals?.enabled ? intervals.suggested : intervals?.override ?? null,
  );
  const startIntervalMinutes = intervals?.enabled ? assignment ?? original : baseInterval;
  const [serviceFrequency, setServiceFrequency] = useState<"weekly" | "monthly">(treatment?.service_frequency ?? "weekly");
  const [monthlyWeekday, setMonthlyWeekday] = useState(treatment?.monthly_weekday ?? 4);
  const [monthlyOrdinals, setMonthlyOrdinals] = useState<number[]>(treatment?.monthly_occurrence_ordinals?.length ? treatment.monthly_occurrence_ordinals : [1]);
  const [selectionMode, setSelectionMode] = useState<"simple" | "closed_combo" | "combo_with_extras">(treatment?.selection_mode ?? "simple");
  const isLegacyDepilation = treatment?.catalog_group === "depilation";
  const [focalX, setFocalX] = useState(focalPointToPercentage(treatment?.image_focal_x ?? 0.5));
  const [focalY, setFocalY] = useState(focalPointToPercentage(treatment?.image_focal_y ?? 0.5));
  const [imagePath, setImagePath] = useState(treatment?.image_path ?? "");
  const [imagePreview, setImagePreview] = useState(treatment?.image_url ?? null);
  const acceptedPreview = useRef<string | null>(treatment?.image_url ?? null);
  const previewUrls = useRef(new Set<string>());
  const [mediaStage, setMediaStage] = useState<TreatmentMediaStage>(treatment?.image_path ? "completed" : "idle");
  const [mediaIssue, setMediaIssue] = useState<string | null>(null);
  const [mediaMetadata, setMediaMetadata] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const uploadSequence = useRef(0);
  const activeSpecialties = specialties.filter((item) => item.is_active || item.id === treatment?.specialty_id);
  const supportsSelectedSpecialty = (professional: AdminProfessionalRow, specialtyId = selectedSpecialty) =>
    Boolean(specialtyId) && (professional.specialty_ids ?? [professional.specialty_id]).includes(specialtyId);
  const availableProfessionals = professionals.filter((item) =>
    selectedProfessionals.includes(item.id) || (item.is_active && supportsSelectedSpecialty(item)),
  );
  const mediaBusy = mediaStage === "preparing" || mediaStage === "uploading" || mediaStage === "processing";
  const fieldError = (name: string) => actionState.fieldErrors?.[name];
  const selectedSpecialtyRow = specialties.find((item) => item.id === selectedSpecialty);
  const hasReadyProfessional = selectedProfessionals.some((id) => {
    const professional = professionals.find((item) => item.id === id);
    return Boolean(professional?.is_active && supportsSelectedSpecialty(professional));
  });
  const hasReadyAvailability = Boolean(selectedSpecialtyRow?.has_active_availability);

  useEffect(() => {
    const urls = previewUrls.current;
    return () => { urls.forEach((url) => URL.revokeObjectURL(url)); };
  }, []);

  useUnsavedChangesGuard(isDirty, "Hay cambios sin guardar. ¿Querés salir y descartarlos?", () => setIsDirty(false));

  async function uploadImage(file: File | undefined, input: HTMLInputElement) {
    const sequence = ++uploadSequence.current;
    input.setCustomValidity("");
    setMediaIssue(null);
    if (!file) return;
    const localPreview = URL.createObjectURL(file);
    previewUrls.current.add(localPreview);
    setImagePreview((current) => {
      if (current?.startsWith("blob:") && current !== acceptedPreview.current) URL.revokeObjectURL(current);
      return localPreview;
    });
    try {
      setMediaStage("preparing");
      const normalized = await normalizeTreatmentImage(file);
      if (sequence !== uploadSequence.current) return;
      const sizeText = normalized.blob.size < 1024 * 1024
        ? `${Math.max(1, Math.round(normalized.blob.size / 1024))} KB`
        : `${(normalized.blob.size / 1024 / 1024).toFixed(1)} MB`;
      setMediaMetadata(`${normalized.width} × ${normalized.height} px · ${sizeText}`);
      const intentResult = await createTreatmentMediaUploadIntent(treatmentId);
      if (!intentResult.ok) {
        console.error("treatment_media_intent_result", {
          error: intentResult.error,
          incidentId: intentResult.incidentId,
        });
        throw new Error(`intent_${intentResult.error}_${intentResult.incidentId}`);
      }
      setMediaStage("uploading");
      const client = createSupabaseBrowserClient();
      const { error: uploadError } = await client.storage.from(TREATMENT_MEDIA_INGEST_BUCKET).uploadToSignedUrl(
        intentResult.intent.path,
        intentResult.intent.token,
        normalized.blob,
        { contentType: normalized.blob.type },
      );
      if (uploadError) {
        console.error("treatment_media_upload_failed", {
          blobType: normalized.blob.type,
          blobSize: normalized.blob.size,
          errorName: uploadError.name,
        });
        throw new Error("upload_failed");
      }
      if (sequence !== uploadSequence.current) return;
      setMediaStage("processing");
      const finalized = await finalizeTreatmentMediaUpload(intentResult.intent.id);
      if (!finalized.ok) {
        console.error("treatment_media_finalize_result", {
          error: finalized.error,
          incidentId: finalized.incidentId,
        });
        throw new Error(`finalize_${finalized.error}_${finalized.incidentId}`);
      }
      if (sequence !== uploadSequence.current) return;
      setImagePath(finalized.imagePath);
      if (acceptedPreview.current?.startsWith("blob:")) URL.revokeObjectURL(acceptedPreview.current);
      acceptedPreview.current = localPreview;
      setMediaStage("completed");
      setIsDirty(true);
    } catch (error) {
      if (sequence !== uploadSequence.current) return;
      const rawCode = error instanceof Error ? error.message : "unknown";
      const code = rawCode.split(":")[0] ?? "unknown";
      console.error("treatment_media_flow_failed", { code });
      const message = code === "image_too-small"
        ? "La imagen debe tener al menos 640 × 640 píxeles."
        : code === "image_too-large"
          ? "La imagen supera los 40 megapíxeles permitidos."
          : code === "image_size"
            ? "La imagen supera el máximo de 4 MB."
            : code === "image_decode_failed"
              ? "El navegador no pudo leer esta imagen. Probá exportarla otra vez como JPG, PNG o WebP."
            : code === "image_normalization_failed"
              ? "Tu navegador no pudo convertir la imagen a WebP. Probá con JPG."
              : code === "image_canvas_unavailable"
                ? "Tu navegador no soporta la preparación de imagen en canvas."
                : code === "upload_failed"
                  ? "No pudimos subir la imagen. Revisá tu conexión e intentá nuevamente."
                  : code.startsWith("intent_") || code.startsWith("finalize_")
                    ? (() => {
                        const parts = code.split("_");
                        const stage = parts[0];
                        const reason = parts[1] ?? "unknown";
                        const support = parts[2] ?? "";
                        return `${stage === "intent" ? "La preparación" : "La finalización"} falló (${reason}). Código de soporte: ${support}`;
                      })()
                    : "No pudimos preparar la imagen. Intentá nuevamente o contactá a soporte.";
      // Media is optional: a failed candidate must not invalidate the treatment.
      input.setCustomValidity("");
      input.value = "";
      setImagePreview((current) => {
        if (current?.startsWith("blob:")) URL.revokeObjectURL(current);
        return acceptedPreview.current;
      });
      setMediaIssue(message);
      setMediaStage("failed");
    }
  }

  return (
    <div className="admin-treatment-editor-shell">
      <form action={formAction} className="admin-form admin-form--treatment admin-treatment-editor" onKeyDown={preventImplicitFormSubmit} onSubmit={(event) => preserveSubmittedForm(event.currentTarget)} onChange={() => setIsDirty(true)}>
        <input type="hidden" name="treatmentId" value={treatmentId} />
        <input type="hidden" name="isNew" value={String(isNew)} />
        <input type="hidden" name="expectedUpdatedAt" value={treatment?.updated_at ?? ""} />
        <input type="hidden" id={`${formId}-imagePath`} name="imagePath" value={imagePath} />
        <TreatmentActionFeedback state={actionState} formId={formId} />
        <nav className="treatment-editor-nav" aria-label="Secciones del tratamiento">
          <a href="#treatment-information">Información</a><a href="#treatment-scheduling">Agenda y precio</a><a href="#treatment-image">Imagen</a><a href="#treatment-publication">Publicación</a>
        </nav>

        {!isNew && treatment && treatment.selection_mode !== "simple" ? isLegacyDepilation
          ? <div className="admin-field-note admin-field-note--prominent"><strong>Configuración histórica de depilación</strong><p>Las zonas y combos existentes conservan su circuito actual.</p><Link className="button button--quiet" href={`/admin/catalogo/${treatmentId}/combos`}>Ver y editar zonas y combos</Link></div>
          : <div className="admin-field-note admin-field-note--prominent"><strong>Configuración de opciones y combos</strong><p>Definí nombres, precios, duración y modalidad sin modificar la ficha ni la agenda.</p><Link className="button button--quiet" href={`/admin/catalogo/${treatmentId}/configuracion-reserva`}>Configurar forma de reserva</Link></div>
          : null}

        <fieldset id="treatment-information">
          <legend>Información pública</legend>
          <div className="admin-form-grid admin-form-grid--3">
            <label htmlFor={`${formId}-name`}>Nombre<input id={`${formId}-name`} name="name" defaultValue={treatment?.name ?? ""} minLength={2} maxLength={120} required aria-invalid={Boolean(fieldError("name")) || undefined} aria-describedby={fieldError("name") ? `${formId}-name-error` : undefined} /><FieldError id={`${formId}-name-error`} messages={fieldError("name")} /></label>
            <label htmlFor={`${formId}-categoryId`}>Categoría<select id={`${formId}-categoryId`} name="categoryId" defaultValue={treatment?.category_id ?? ""} required aria-invalid={Boolean(fieldError("categoryId")) || undefined} aria-describedby={fieldError("categoryId") ? `${formId}-categoryId-error` : undefined}><option value="">Seleccionar</option>{categories.filter((item) => item.is_active || item.id === treatment?.category_id).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><FieldError id={`${formId}-categoryId-error`} messages={fieldError("categoryId")} /></label>
            <label htmlFor={`${formId}-displayOrder`}>{isNew ? "Orden automático" : "Orden"}<input id={`${formId}-displayOrder`} name="displayOrder" type="number" min="0" max="999" defaultValue={treatment?.display_order ?? 0} required aria-invalid={Boolean(fieldError("displayOrder")) || undefined} aria-describedby={`${formId}-displayOrder-help${fieldError("displayOrder") ? ` ${formId}-displayOrder-error` : ""}`} /><small id={`${formId}-displayOrder-help`}>{isNew ? "Si lo dejás en 0, se ubicará al final de la categoría al guardar." : "Usá 1 o más para ajustar su posición dentro de la categoría."}</small><FieldError id={`${formId}-displayOrder-error`} messages={fieldError("displayOrder")} /></label>
          </div>
          <label htmlFor={`${formId}-shortDescription`}>Descripción breve<textarea id={`${formId}-shortDescription`} name="shortDescription" defaultValue={treatment?.short_description ?? ""} rows={2} minLength={10} maxLength={240} required aria-invalid={Boolean(fieldError("shortDescription")) || undefined} aria-describedby={fieldError("shortDescription") ? `${formId}-shortDescription-error` : undefined} /><FieldError id={`${formId}-shortDescription-error`} messages={fieldError("shortDescription")} /></label>
          <label htmlFor={`${formId}-description`}>Detalle completo<textarea id={`${formId}-description`} name="description" defaultValue={treatment?.description ?? ""} rows={5} minLength={20} maxLength={3000} required aria-invalid={Boolean(fieldError("description")) || undefined} aria-describedby={fieldError("description") ? `${formId}-description-error` : undefined} /><FieldError id={`${formId}-description-error`} messages={fieldError("description")} /></label>
          <div className="admin-form-grid">
            <label htmlFor={`${formId}-characteristics`}>Características de la ficha<small>Hasta tres, una por línea.</small><textarea id={`${formId}-characteristics`} name="characteristics" defaultValue={linesToAdminText(treatment?.characteristics ?? [])} rows={4} /><FieldError id={`${formId}-characteristics-error`} messages={fieldError("characteristics")} /></label>
            <label htmlFor={`${formId}-expectations`}>Qué puede esperar la persona<small>Una idea por línea.</small><textarea id={`${formId}-expectations`} name="expectations" defaultValue={linesToAdminText(treatment?.expectations ?? [])} rows={4} /><FieldError id={`${formId}-expectations-error`} messages={fieldError("expectations")} /></label>
          </div>
          <div className="admin-form-grid">
            <label htmlFor={`${formId}-preparation`}>Preparación opcional<textarea id={`${formId}-preparation`} name="preparation" defaultValue={treatment?.preparation ?? ""} rows={3} maxLength={1400} /></label>
            <label htmlFor={`${formId}-contraindications`}>Cuándo consultar antes<textarea id={`${formId}-contraindications`} name="contraindications" defaultValue={treatment?.contraindications ?? ""} rows={3} maxLength={1400} /></label>
          </div>
        </fieldset>

        <fieldset id="treatment-scheduling">
          <legend>Agenda y precio</legend>
          <div className="admin-selection-mode">
            <label htmlFor={`${formId}-selectionMode`}>Forma de reserva
              <select id={`${formId}-selectionMode`} name="selectionMode" value={selectionMode} onChange={(event) => setSelectionMode(event.target.value as "simple" | "closed_combo" | "combo_with_extras")} aria-invalid={Boolean(fieldError("selectionMode")) || undefined}>
                <option value="simple">Tratamiento simple</option>
                <option value="closed_combo">Usa combos cerrados</option>
                <option value="combo_with_extras">Combos con extras opcionales</option>
              </select>
              <small>{selectionMode !== "simple" ? "La persona deberá elegir un combo publicado antes de reservar." : "La duración y el precio de esta ficha se aplican directamente."}</small>
              <FieldError id={`${formId}-selectionMode-error`} messages={fieldError("selectionMode")} />
            </label>
            {!isNew && selectionMode !== "simple" && treatment?.selection_mode !== "simple" ? <Link className="button button--quiet" href={isLegacyDepilation ? `/admin/catalogo/${treatmentId}/combos` : `/admin/catalogo/${treatmentId}/configuracion-reserva`}>{isLegacyDepilation ? "Configurar zonas y combos" : "Configurar opciones y combos"}</Link> : null}
            {selectionMode !== "simple" && (isNew || treatment?.selection_mode === "simple") ? <p className="admin-field-note">Guardá primero el tratamiento con esta forma de reserva para poder configurar sus opciones y propuestas.</p> : null}
          </div>
          <div className={`admin-form-grid ${selectionMode === "simple" ? "admin-form-grid--3" : ""}`}>
            <label htmlFor={`${formId}-specialtyId`}>Especialidad<select id={`${formId}-specialtyId`} name="specialtyId" value={selectedSpecialty} onChange={(event) => {
              const nextSpecialty = event.target.value;
              setSelectedSpecialty(nextSpecialty);
              setSelectedProfessionals((current) => current.filter((id) => {
                const professional = professionals.find((item) => item.id === id);
                return professional ? (professional.specialty_ids ?? [professional.specialty_id]).includes(nextSpecialty) : false;
              }));
            }} required aria-invalid={Boolean(fieldError("specialtyId")) || undefined} aria-describedby={fieldError("specialtyId") ? `${formId}-specialtyId-error` : undefined}><option value="">Seleccionar</option>{activeSpecialties.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><FieldError id={`${formId}-specialtyId-error`} messages={fieldError("specialtyId")} /></label>
            {selectionMode === "simple" ? <label htmlFor={`${formId}-pricePesos`}>Precio en pesos<input id={`${formId}-pricePesos`} name="pricePesos" type="number" min="0" step="1" defaultValue={treatment ? treatment.price_cents / 100 : ""} aria-invalid={Boolean(fieldError("pricePesos")) || undefined} aria-describedby={fieldError("pricePesos") ? `${formId}-pricePesos-error` : undefined} /><FieldError id={`${formId}-pricePesos-error`} messages={fieldError("pricePesos")} /></label> : <input type="hidden" name="pricePesos" value="0" />}
          </div>
          <input type="hidden" name="requiresProfessionalAssignment" value="true" />
          <fieldset id={`${formId}-professionalIds`} tabIndex={-1} className="depilation-zone-picker" aria-describedby={`${formId}-professionalIds-error`}>
            <legend>Profesionales que pueden atenderlo</legend>
            {!selectedSpecialty ? <p className="admin-field-note">Elegí una especialidad para ver solamente los profesionales habilitados.</p> : availableProfessionals.length === 0 ? <p className="admin-field-note">No hay profesionales activos habilitados para esta especialidad. Configuralos en Profesionales antes de publicar.</p> : availableProfessionals.map((item) => {
              const compatible = supportsSelectedSpecialty(item);
              const selected = selectedProfessionals.includes(item.id);
              return <label className="admin-check" key={item.id}><input type="checkbox" name="professionalIds" value={item.id} checked={selected} disabled={(!item.is_active || !compatible) && !selected} onChange={(event) => setSelectedProfessionals((current) => event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} /><span><strong>{item.public_name || item.full_name}</strong><small>{!compatible ? "No está habilitado para esta especialidad; desmarcalo para continuar" : item.is_active ? "Activo" : "Inactivo; desmarcalo y elegí un reemplazo antes de publicar"}</small></span></label>;
            })}
            <FieldError id={`${formId}-professionalIds-error`} messages={fieldError("professionalIds")} />
          </fieldset>
          {selectionMode !== "simple" ? <div className="admin-field-note admin-field-note--prominent"><strong>Precio y duración se definen en cada propuesta.</strong><span>{isLegacyDepilation ? "La duración real será la suma de sus zonas más un único margen de preparación." : "Usá la configuración de reserva para definir opciones, combos y reglas de cálculo."} La frecuencia continúa siendo común a este tratamiento.</span><input type="hidden" name="durationMinutes" value={durationMinutes} /></div> : null}
          <div className={`admin-form-grid ${selectionMode === "simple" ? "admin-form-grid--3" : ""}`}>
            {selectionMode === "simple" ? <label htmlFor={`${formId}-durationMinutes`}>Duración<input id={`${formId}-durationMinutes`} name="durationMinutes" type="number" min="5" max="480" step="5" value={durationMinutes} onChange={(event) => setDurationMinutes(Number(event.target.value))} required /></label> : null}
            <label htmlFor={`${formId}-bufferMinutes`}>Preparación entre turnos<input id={`${formId}-bufferMinutes`} name="bufferMinutes" type="number" min="0" max="180" step="5" value={bufferMinutes} onChange={(event) => setBufferMinutes(Number(event.target.value))} required /></label>
            {intervals?.enabled ? <div>
              <input type="hidden" name="intervalVersion" value={intervals.version} />
              <input type="hidden" name="startIntervalMinutes" value={original} />
              <label htmlFor={`${formId}-startIntervalMinutes`}>Frecuencia de inicio
                <select id={`${formId}-startIntervalMinutes`} name="assignedMinutes" value={assignment ?? "original"}
                  onChange={e=>setAssignment(e.target.value === "original" ? null : Number(e.target.value))}>
                  {!isNew && <option value="original">Original · {original} min</option>}
                  {intervals.allowed.map(n => <option key={n} value={n}>Cada {n} min{isNew && n === intervals.suggested ? " · sugerido" : ""}</option>)}
                </select>
                <small aria-live="polite">Ejemplo desde las 09:00: {exampleStarts(startIntervalMinutes)}. Solo se ofrecen turnos que entran completos.</small>
              </label>
              {!isNew && intervals.override !== null && <p>Personalizado: {intervals.override} min. Original: {original} min.</p>}
              {!isNew && intervals.override !== null && assignment === null && <label className="admin-check">
                <input name="restoreInterval" type="checkbox" required />
                Volver al intervalo original de {original} minutos al guardar.
              </label>}
              <FieldError id={`${formId}-startIntervalMinutes-error`} messages={fieldError("startIntervalMinutes")} />
            </div> : intervals === null ? <div>
              <input type="hidden" name="startIntervalMinutes" value={original} />
              <p role="alert">No se pudo verificar el intervalo de inicio. Recargá la página antes de guardar.</p>
            </div> : <label htmlFor={`${formId}-startIntervalMinutes`}>Frecuencia de inicio
              <select id={`${formId}-startIntervalMinutes`} name="startIntervalMinutes" value={baseInterval} onChange={e => setBaseInterval(Number(e.target.value))} required>
                {[15,30,60].map(n=><option key={n} value={n}>{n} minutos</option>)}
              </select>
              <small>Define cada cuánto puede comenzar. No modifica su duración.</small>
              {intervals?.override != null && <small>El intervalo personalizado de {intervals.override} min está pausado.</small>}
            </label>}
          </div>
          <div className="admin-field-note admin-field-note--prominent">
            <label htmlFor={`${formId}-serviceFrequency`}>Cuándo se ofrece
              <select id={`${formId}-serviceFrequency`} name="serviceFrequency" value={serviceFrequency} onChange={(event) => setServiceFrequency(event.target.value as "weekly" | "monthly")}>
                <option value="weekly">Todas las semanas</option>
                <option value="monthly">Días específicos del mes</option>
              </select>
              <small>Esta regla pertenece al tratamiento. No cambia la agenda de otros servicios de la misma especialidad.</small>
            </label>
            {serviceFrequency === "monthly" ? <div className="admin-monthly-schedule">
              <label htmlFor={`${formId}-monthlyWeekday`}>Día de atención
                <select id={`${formId}-monthlyWeekday`} name="monthlyWeekday" value={monthlyWeekday} onChange={(event) => setMonthlyWeekday(Number(event.target.value))}>
                  {weekdays.map((weekday, index) => <option key={weekday} value={index}>{weekday}</option>)}
                </select>
              </label>
              <fieldset id={`${formId}-monthlyOccurrenceOrdinals`} aria-describedby={`${formId}-monthlyOccurrenceOrdinals-help ${formId}-monthlyOccurrenceOrdinals-error`}>
                <legend>Qué días del mes</legend>
                <small id={`${formId}-monthlyOccurrenceOrdinals-help`}>Elegí uno o más. La cantidad seleccionada define cuántas veces se ofrece por mes.</small>
                <div className="admin-check-grid">{monthlyOccurrences.map((occurrence) => {
                  const checked = monthlyOrdinals.includes(occurrence.value);
                  return <label className="admin-check" key={occurrence.value}><input type="checkbox" name="monthlyOccurrenceOrdinals" value={occurrence.value} checked={checked} onChange={(event) => setMonthlyOrdinals((current) => {
                    if (!event.target.checked) return current.filter((value) => value !== occurrence.value);
                    const withoutEquivalentLastDay = occurrence.value === -1
                      ? current.filter((value) => value !== 4)
                      : occurrence.value === 4 ? current.filter((value) => value !== -1) : current;
                    return [...withoutEquivalentLastDay, occurrence.value];
                  })} /><span>{occurrence.label} {(weekdays[monthlyWeekday] ?? "día").toLowerCase()}</span></label>;
                })}</div>
                <FieldError id={`${formId}-monthlyOccurrenceOrdinals-error`} messages={fieldError("monthlyOccurrenceOrdinals")} />
              </fieldset>
              <p><strong>{monthlyOrdinals.length || 0} {monthlyOrdinals.length === 1 ? "vez" : "veces"} por mes.</strong> Solo esas fechas aparecerán en el calendario público. La especialidad también debe tener una franja habitual abierta para ese día.</p>
            </div> : <input type="hidden" name="monthlyWeekday" value="" />}
          </div>
          <div className="admin-scheduling-explainer" aria-live="polite">{selectionMode === "simple" ? <div><span>Duración</span><strong>{durationMinutes} min</strong></div> : <div><span>Duración</span><strong>Según zonas</strong></div>}<div><span>Preparación</span><strong>{bufferMinutes} min</strong></div><div><span>Puede comenzar cada</span><strong>{startIntervalMinutes} min</strong></div><p>{selectionMode === "simple" ? <>Cada reserva ocupa <strong>{durationMinutes + bufferMinutes} minutos</strong>.</> : <>Cada reserva ocupa <strong>la suma de zonas + {bufferMinutes} minutos</strong>.</>}</p></div>
          {treatment && treatment.future_booking_count > 0 ? <label className="admin-impact-check" htmlFor={`${formId}-confirmImpact`}><input id={`${formId}-confirmImpact`} type="checkbox" name="confirmImpact" required={actionState.error === "impact"} /><span><strong>{treatment.future_booking_count} reservas futuras.</strong> Confirmo cambios que puedan afectar su agenda.</span><FieldError id={`${formId}-confirmImpact-error`} messages={fieldError("confirmImpact")} /></label> : null}
        </fieldset>

        <fieldset id="treatment-image">
          <legend>Imagen del tratamiento</legend>
          <p className="admin-fieldset-intro">Elegí una foto y ajustá el encuadre. Podés agregarla o cambiarla más adelante.</p>
          <div className="admin-treatment-image-control">
            <div className="admin-treatment-image-preview">{imagePreview ? <Image src={imagePreview} alt="Vista previa de la imagen seleccionada" fill sizes="260px" style={{ objectPosition: `${focalX}% ${focalY}%` }} /> : <span><ImageIcon aria-hidden="true" strokeWidth={1.75} />Todavía no hay una imagen</span>}</div>
            <div className="admin-treatment-image-fields">
              <label htmlFor={`${formId}-imageFile`}>Subir o reemplazar imagen <small>opcional</small><input id={`${formId}-imageFile`} type="file" accept="image/jpeg,image/png,image/webp,image/avif" disabled={mediaBusy} aria-invalid={Boolean(mediaIssue || fieldError("imagePath")) || undefined} aria-describedby={`${formId}-imageFile-help${mediaIssue || fieldError("imagePath") ? ` ${formId}-imagePath-error` : ""}`} onChange={(event) => void uploadImage(event.target.files?.[0], event.currentTarget)} /><small id={`${formId}-imageFile-help`}>Podés guardar o publicar el tratamiento sin imagen y agregarla después. JPG, PNG, WebP o AVIF; mínimo 640 × 640 px y máximo 4 MB.</small><FieldError id={`${formId}-imagePath-error`} messages={mediaIssue ? [mediaIssue] : fieldError("imagePath")} /></label>
              <div className={`admin-media-status admin-media-status--${mediaStage}`} role="status" aria-live="polite">{mediaBusy ? <LoaderCircle aria-hidden="true" className="admin-media-status__spinner" /> : mediaStage === "completed" ? <Check aria-hidden="true" /> : mediaStage === "failed" ? <AlertCircle aria-hidden="true" /> : <UploadCloud aria-hidden="true" />}<span>{mediaStageLabels[mediaStage]}{mediaMetadata ? <small>{mediaMetadata}</small> : null}</span></div>
              {mediaIssue ? <p role="status">El intento fallido se descartó. Podés guardar conservando la imagen anterior o continuar sin imagen. Para reintentar, seleccioná el archivo otra vez.</p> : null}
              <label htmlFor={`${formId}-imageAlt`}>Descripción accesible<input id={`${formId}-imageAlt`} name="imageAlt" defaultValue={treatment?.image_alt ?? ""} minLength={3} maxLength={240} aria-invalid={Boolean(fieldError("imageAlt")) || undefined} aria-describedby={fieldError("imageAlt") ? `${formId}-imageAlt-error` : undefined} /><small>Describí lo visible sin repetir el nombre.</small><FieldError id={`${formId}-imageAlt-error`} messages={fieldError("imageAlt")} /></label>
            </div>
          </div>
          <div className="admin-form-grid"><label htmlFor={`${formId}-focalX`}>Foco horizontal: <output>{focalX}%</output><input id={`${formId}-focalX`} name="focalX" type="range" min="0" max="100" value={focalX} onChange={(event) => setFocalX(Number(event.target.value))} /></label><label htmlFor={`${formId}-focalY`}>Foco vertical: <output>{focalY}%</output><input id={`${formId}-focalY`} name="focalY" type="range" min="0" max="100" value={focalY} onChange={(event) => setFocalY(Number(event.target.value))} /></label></div>
        </fieldset>

        <div id="treatment-publication" className="admin-form-footer admin-treatment-editor-footer"><p>La imagen es opcional y puede agregarse o reemplazarse después. Si cargás una, su descripción accesible sí es obligatoria.</p><EditorSubmitButtons isNew={isNew} isPublished={Boolean(treatment?.is_active)} mediaBusy={mediaBusy} requiresReload={treatmentSaveRequiresReload(actionState)} /></div>
      </form>

      <aside className="admin-treatment-editor-side" aria-label="Estado del tratamiento">
        <strong>{treatment?.is_active ? "Publicado" : "Borrador"}</strong>
        <p>La URL queda estable después del primer guardado.</p>
        <div className="admin-publication-readiness" aria-label="Requisitos operativos para publicar">
          <p className={hasReadyProfessional ? "is-ready" : "is-pending"}>{hasReadyProfessional ? <Check aria-hidden="true" /> : <AlertCircle aria-hidden="true" />}<span><strong>Profesional</strong><small>{hasReadyProfessional ? "Hay una persona activa asignada." : "Falta asignar una persona activa compatible."}</small></span></p>
          <p className={hasReadyAvailability ? "is-ready" : "is-pending"}>{hasReadyAvailability ? <Check aria-hidden="true" /> : <AlertCircle aria-hidden="true" />}<span><strong>Disponibilidad</strong><small>{hasReadyAvailability ? "La especialidad tiene horarios activos." : "Falta abrir al menos una franja para la especialidad."}</small></span></p>
        </div>
        {isDirty ? <p className="admin-unsaved-note" role="status">Tenés cambios sin guardar.</p> : null}
        {!isNew && treatment ? <Link className="button button--quiet" href={`/admin/catalogo/${treatment.id}/preview`}><Eye aria-hidden="true" strokeWidth={1.75} />Abrir vista previa</Link> : null}
        {!isNew && treatment ? <Link className="button button--quiet" href={`/admin/catalogo/${treatment.id}/configuracion-reserva`}><Settings2 aria-hidden="true" strokeWidth={1.75} />Configurar forma de reserva</Link> : null}
        <Link className="button button--quiet" href="/admin/catalogo">Volver al catálogo</Link>
        {!isNew && treatment ? <CatalogRemovalDialog entity="treatment" id={treatment.id} name={treatment.name}
          updatedAt={treatment.updated_at} usageAvailable={treatment.deletion_usage_available !== false}
          hasHistory={(treatment.total_booking_count ?? 0) > 0 || (treatment.treatment_combo_count ?? 0) > 0}
          specialVersions={treatment.special_versions ?? []}
          replacementTargets={specialReassignmentTargets.filter(target => target.id !== treatment.id && target.selection_mode === treatment.selection_mode)} /> : null}
      </aside>
    </div>
  );
}
