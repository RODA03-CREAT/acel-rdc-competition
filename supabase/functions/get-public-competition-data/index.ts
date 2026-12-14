import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

function respond(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function hashClientAddress(address: string, salt: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(salt),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(address));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return respond({ code: "method_not_allowed" }, 405);

  const clientAddress = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const rateLimitSalt = Deno.env.get("RATE_LIMIT_SALT");
  if (!clientAddress || !supabaseUrl || !serviceRoleKey || !rateLimitSalt) {
    console.error("Public data endpoint is missing trusted gateway metadata or server configuration.");
    return respond({ code: "server_configuration_error" }, 503);
  }

  try {
    const body = await request.json().catch(() => null) as { refreshKey?: string } | null;
    if (!body?.refreshKey || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.refreshKey)) {
      return respond({ code: "invalid_refresh_key" }, 400);
    }
    const refreshKey = await hashClientAddress(`${clientAddress}:${body.refreshKey}`, rateLimitSalt);
    const client = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await client.rpc("get_public_competition_data", {
      p_refresh_key: refreshKey,
    });
    if (error?.message.includes("refresh_rate_limited")) {
      return respond({ code: "refresh_rate_limited", message: "Actualisation limitée à une demande par minute." }, 429);
    }
    if (error) {
      console.error("Public competition data query failed:", error.message);
      return respond({ code: "data_unavailable", message: "Les données officielles sont temporairement indisponibles." }, 503);
    }
    return respond(data as Record<string, unknown>);
  } catch (error) {
    console.error("Public competition data request failed:", error instanceof Error ? error.message : "unknown error");
    return respond({ code: "request_failed", message: "La requête n’a pas pu être traitée." }, 500);
  }
});
