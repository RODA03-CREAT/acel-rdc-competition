import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

export const backendConfigured = Boolean(supabaseUrl && supabaseAnonKey);

export const supabase = backendConfigured
  ? createClient(supabaseUrl!, supabaseAnonKey!, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

let ephemeralRefreshKey: string | null = null;

export function publicRefreshKey() {
  const storageKey = "acel-public-refresh-key";
  try {
    const existing = window.localStorage.getItem(storageKey);
    if (existing && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(existing)) return existing;
    const key = crypto.randomUUID();
    window.localStorage.setItem(storageKey, key);
    return key;
  } catch {
    ephemeralRefreshKey ??= crypto.randomUUID();
    return ephemeralRefreshKey;
  }
}
