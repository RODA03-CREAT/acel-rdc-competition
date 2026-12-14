import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { Image } from "https://esm.sh/imagescript@4.3.0?target=deno";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const MAX_EDGE = 1600;
const ALLOWED_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];

function respond(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function matchesDeclaredFormat(bytes: Uint8Array, mimeType: string) {
  if (mimeType === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 &&
      bytes[2] === 0xff;
  }
  if (mimeType === "image/png") {
    return bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a &&
      bytes[7] === 0x0a;
  }
  return mimeType === "image/webp" &&
    bytes.length >= 12 &&
    new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF" &&
    new TextDecoder().decode(bytes.subarray(8, 12)) === "WEBP";
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return respond({ code: "method_not_allowed" }, 405);
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (
    Number.isFinite(contentLength) &&
    contentLength > MAX_SOURCE_BYTES + 64 * 1024
  ) {
    return respond({ code: "photo_too_large" }, 413);
  }

  const authorization = request.headers.get("authorization");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!authorization) {
    return respond({ code: "authentication_required" }, 401);
  }
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error(
      "Candidate photo endpoint is missing server configuration.",
    );
    return respond({ code: "server_configuration_error" }, 503);
  }

  try {
    const userClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: authorization } },
    });
    const { data: userResult, error: authError } = await userClient.auth
      .getUser();
    if (authError || !userResult.user) {
      return respond({ code: "authentication_required" }, 401);
    }

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return respond({ code: "invalid_multipart_body" }, 400);
    }

    const photo = form.get("photo");
    if (!(photo instanceof File)) {
      return respond({ code: "photo_required" }, 400);
    }
    const mimeType = photo.type.toLowerCase();
    if (!ALLOWED_MIME_TYPES.includes(mimeType)) {
      return respond({ code: "unsupported_photo_type" }, 415);
    }
    if (photo.size === 0 || photo.size > MAX_SOURCE_BYTES) {
      return respond({ code: "photo_too_large" }, 413);
    }

    const source = new Uint8Array(await photo.arrayBuffer());
    if (!matchesDeclaredFormat(source, mimeType)) {
      return respond({ code: "invalid_photo_format" }, 415);
    }

    let image: Image;
    try {
      image = await Image.decode(source, {
        maxPixels: MAX_IMAGE_PIXELS,
        threads: 1,
      });
    } catch {
      return respond({ code: "invalid_or_oversized_image" }, 400);
    }

    const { data: candidate, error: candidateError } = await userClient.rpc(
      "candidate_portal_status",
    );
    if (candidateError) {
      console.error(
        "Candidate photo profile check failed:",
        candidateError.message,
      );
      return respond({ code: "candidate_profile_unavailable" }, 503);
    }
    if (!candidate) return respond({ code: "candidate_profile_required" }, 409);

    const scale = Math.min(1, MAX_EDGE / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    if (scale < 1) image.resize({ width, height });

    let optimized: Uint8Array | undefined;
    for (const quality of [84, 76, 68, 60]) {
      const encoded = await image.encodeJPEG({
        quality,
        background: 0xffffffff,
        progressive: true,
      });
      if (encoded.byteLength <= MAX_OUTPUT_BYTES) {
        optimized = encoded;
        break;
      }
    }
    if (!optimized) return respond({ code: "optimized_photo_too_large" }, 413);

    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const path = `${userResult.user.id}/profile.jpg`;
    const optimizedBuffer = new ArrayBuffer(optimized.byteLength);
    new Uint8Array(optimizedBuffer).set(optimized);
    const { error: uploadError } = await serviceClient.storage.from(
      "candidate-photos",
    ).upload(
      path,
      new Blob([optimizedBuffer], { type: "image/jpeg" }),
      { contentType: "image/jpeg", upsert: true },
    );
    if (uploadError) {
      console.error(
        "Processed candidate photo upload failed:",
        uploadError.message,
      );
      return respond({ code: "photo_storage_failed" }, 502);
    }

    const { error: updateError } = await userClient.rpc(
      "update_candidate_photo",
      { p_photo_path: path },
    );
    if (updateError) {
      console.error(
        "Candidate photo profile update failed:",
        updateError.message,
      );
      return respond({ code: "photo_profile_update_failed" }, 502);
    }

    return respond({
      success: true,
      width,
      height,
      size: optimized.byteLength,
    });
  } catch (error) {
    console.error(
      "Candidate photo processing failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    return respond({ code: "photo_processing_failed" }, 500);
  }
});
