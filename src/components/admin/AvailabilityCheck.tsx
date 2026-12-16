"use client";

import { useState } from "react";
import { diagnoseAvailability } from "@/app/admin/diagnose-availability";

export function AvailabilityCheck({ treatments }: { treatments: { id: string; name: string }[] }) {
  const [lines,setLines] = useState<string[]>([]);
  const [busy,setBusy] = useState(false);
  return (
    <section className="live-admin__section" aria-labelledby="check-day-title">
      <div className="admin-section-heading"><div>
        <h2 id="check-day-title">¿Por qué no aparece una fecha?</h2>
        <p>Consultá los espacios libres sin cambiar la agenda ni reservar turnos.</p>
      </div></div>
      <form className="admin-form" onChange={()=>setLines([])} onSubmit={async event=>{
        event.preventDefault();
        if (busy) return;
        const data = new FormData(event.currentTarget);
        setBusy(true);
        setLines([]);
        try {
          setLines(await diagnoseAvailability({
            treatmentId: data.get("treatment"),
            date: data.get("date"),
            minutes: data.get("minutes") ? Number(data.get("minutes")) : undefined,
          }));
        } catch {
          setLines(["No pudimos consultar la agenda. Revisá tu conexión y volvé a intentar."]);
        } finally {
          setBusy(false);
        }
      }}>
        <div className="admin-form-grid">
          <label>Tratamiento a consultar
            <select name="treatment" required disabled={busy} defaultValue="">
              <option value="">Elegí un tratamiento</option>
              {treatments.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label>Fecha a consultar<input type="date" name="date" required disabled={busy} /></label>
        </div>
        <label>Duración en minutos, solo para combos u opciones
          <small>Usá el total del simulador sin el margen. Para tratamientos simples se usa la duración guardada.</small>
          <input type="number" min={1} max={1440} name="minutes" disabled={busy} />
        </label>
        <div><button type="submit" className="button button--primary" disabled={busy || !treatments.length}>
          {busy ? "Consultando…" : "Consultar disponibilidad"}
        </button></div>
        <div role="status" aria-live="polite" aria-atomic="true">
          {!treatments.length ? <p>No hay tratamientos activos para consultar.</p> : null}
          {lines.map((line,i)=><p key={i}>{line}</p>)}
        </div>
      </form>
    </section>
  );
}
