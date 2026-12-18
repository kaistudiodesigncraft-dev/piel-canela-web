import type { createSupabaseServerClient } from "@/lib/supabase/server";
import { intervalSettings } from "./interval-settings";

export async function loadIntervalSettings(
  db: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  targetId: string | null = null,
) {
  const { data, error } = await db.rpc("admin_interval_settings", { target_id: targetId });
  if (error?.code === "PGRST202" && error.message.includes("admin_interval_settings")) return undefined;
  const result = intervalSettings.safeParse(data);
  return !error && result.success ? result.data : null;
}
