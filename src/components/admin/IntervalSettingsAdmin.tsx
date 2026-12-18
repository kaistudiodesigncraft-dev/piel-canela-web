"use client";

import { useState } from "react";
import Link from "next/link";
import { saveIntervalSettings } from "@/app/admin/configuracion/interval-actions";
import { exampleStarts, type IntervalSettings } from "@/lib/admin/interval-settings";
import { useUnsavedChangesGuard } from "@/lib/admin/use-unsaved-changes-guard";
import styles from "./IntervalSettingsAdmin.module.css";

const shortcuts = [5, 10, 15, 20, 30, 45, 60];

export function IntervalSettingsAdmin({ initial }: { initial: IntervalSettings }) {
  const [saved, setSaved] = useState(initial);
  const [allowed, setAllowed] = useState(initial.allowed);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [suggested, setSuggested] = useState(initial.suggested);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const changed = saved.enabled !== enabled || saved.suggested !== suggested || saved.allowed.join() !== allowed.join();
  const choices = [...new Set([...shortcuts, ...allowed])].sort((a,b) => a-b);
  const others = Array.from({ length: 24 }, (_,i) => (i+1)*5).filter(n => !choices.includes(n));
  const affectsAssigned = saved.enabled !== enabled && saved.used.length > 0;
  useUnsavedChangesGuard(changed, "Hay intervalos sin guardar. ¿Querés salir y descartarlos?");
  function toggle(n: number) {
    setAllowed(allowed.includes(n) ? allowed.filter(x => x !== n) : [...allowed,n].sort((a,b) => a-b));
  }
  async function save() {
    if (busy || !changed) return;
    setBusy(true);
    setError("");
    setSuccess(false);
    try {
      const result = await saveIntervalSettings({ enabled, allowed, suggested, version: saved.version });
      if (result.settings) {
        setSaved(result.settings);
        setSuccess(true);
      } else setError(result.error);
    } catch {
      setError("No pudimos confirmar el guardado. Verificá la conexión y recargá la página.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="live-admin__section admin-settings" id="intervalos" aria-labelledby="interval-title">
      <div className="admin-section-heading"><div>
        <h2 id="interval-title">Intervalos de inicio</h2>
        <p>Elegí cada cuántos minutos puede empezar un turno. No cambia cuánto dura ni mueve reservas.</p>
      </div></div>
      <form className="admin-form admin-form--settings" onSubmit={e=>{e.preventDefault(); void save();}}
        onChange={()=>{setError(""); setSuccess(false);}}>
        <fieldset disabled={busy}>
          <legend>Agenda</legend>
          <label className="admin-check">
            <input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)} />
            Permitir intervalos personalizados
          </label>
          <div className={styles.choices} role="group" aria-label="Intervalos permitidos">
            {choices.map(n => <label key={n} className="admin-check">
              <input type="checkbox" checked={allowed.includes(n)} onChange={()=>toggle(n)}
                disabled={suggested === n || saved.used.includes(n)} />
              <span>{n} min{saved.used.includes(n) ? " · en uso" : suggested===n ? " · sugerido" : ""}</span>
            </label>)}
          </div>
          <p>Para quitar un intervalo, primero cambiá la sugerencia o los tratamientos que lo usan.</p>
          {saved.assignments.length > 0 && <details>
            <summary>Ver tratamientos con intervalos personalizados</summary>
            <ul>{saved.assignments.map(item => <li key={item.id}>
              {item.name ? <Link href={`/admin/catalogo/${item.id}`}>{item.name}</Link> : "Ficha no disponible"} · {item.minutes} min
            </li>)}</ul>
          </details>}
          <div className="admin-form-grid">
            <label>Agregar otro intervalo
              <select value="" disabled={!others.length} onChange={e=>{if(e.target.value) toggle(Number(e.target.value));}}>
                <option value="">Elegí otro valor</option>
                {others.map(n=><option key={n} value={n}>{n} min</option>)}
              </select>
            </label>
            <label>Sugerencia para tratamientos nuevos
              <select value={suggested} onChange={e=>setSuggested(Number(e.target.value))}>
                {allowed.map(n=><option key={n} value={n}>{n} min</option>)}
              </select>
            </label>
          </div>
          <p aria-live="polite">Mínimo: {Math.min(...allowed)} min. Ejemplo desde las 09:00 con la sugerencia: {exampleStarts(suggested)}.</p>
          {!enabled && <p>Mientras esté desactivado se usan los intervalos originales. Se conservan las personalizaciones.</p>}
          {affectsAssigned && <label className="admin-check">
            <input type="checkbox" required />
            Entiendo que {enabled ? "se reactivarán" : "se pausarán"} los intervalos personalizados para futuras búsquedas.
          </label>}
        </fieldset>
        <div className="admin-form-footer">
          <p>La sugerencia no se aplica a tratamientos existentes.</p>
          <button className="button button--primary" type="submit" disabled={busy || !changed}>
            {busy ? "Guardando…" : "Guardar intervalos"}
          </button>
        </div>
        {error && <p className="form-message form-message--error" role="alert">{error}</p>}
        {success && <p className="form-message" role="status">Intervalos guardados.</p>}
      </form>
    </section>
  );
}
