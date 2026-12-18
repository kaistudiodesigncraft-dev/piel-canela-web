"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin/require-admin";
import { intervalChange, intervalSettings } from "@/lib/admin/interval-settings";

export async function saveIntervalSettings(input: unknown) {
  const { supabase } = await requireAdmin();
  const parsed = intervalChange.safeParse(input);
  if (!parsed.success) return { error: "Elegí intervalos de 5 a 120 minutos e incluí la sugerencia en la lista." };
  const { enabled, allowed, suggested, version } = parsed.data;
  const { data, error } = await supabase.rpc("save_admin_interval_settings", {
    enable_custom: enabled, permitted: allowed, suggestion: suggested, expected_version: version,
  });
  if (error?.code === "PT409") return { error: "La configuración cambió. Recargá la página y revisá los valores antes de guardar." };
  if (error?.message === "interval_in_use") return { error: "Ese intervalo ya está asignado. Revisá los tratamientos antes de quitarlo." };
  const settings = intervalSettings.safeParse(data);
  if (error || !settings.success) return { error: "No pudimos confirmar el guardado. Recargá la página para verificarlo." };
  revalidatePath("/admin/configuracion");
  revalidatePath("/admin/catalogo", "layout");
  revalidatePath("/reservar");
  return { settings: settings.data };
}
