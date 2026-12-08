// Mint a separate Supabase session for a signed-in Mizusuite user.
//
// The browser calls this function with its normal access token. We validate
// that token, generate a magic link for the same email with the service role,
// and exchange its token hash for a brand-new session. Returning that new
// refresh token lets Mizukanvas refresh independently; the browser's own
// session is never reused or invalidated.
//
// Deploy with:
//   supabase functions deploy device-session
//
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided
// by the Supabase Edge Function runtime. No extra secrets are needed.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2.120.0";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("device-session: missing Supabase environment variables");
    return json({ error: "The device-session function is not configured." }, 500);
  }

  const authorization = req.headers.get("Authorization") || "";
  const jwt = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!jwt) {
    return json({ error: "Not authenticated." }, 401);
  }

  try {
    // Validate the browser's token and derive the account from it. The client
    // never sends an email or user id, so it cannot mint a session for someone
    // else.
    const userClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser(jwt);
    const user = userData ? userData.user : null;
    if (userError || !user) {
      return json({ error: "Not authenticated." }, 401);
    }
    if (!user.email) {
      return json({ error: "This account has no email address to pair with." }, 422);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data: link, error: linkError } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email: user.email,
    });
    if (linkError) {
      console.error("device-session: generateLink failed:", linkError.message);
      return json({ error: "Could not create a device session." }, 500);
    }
    const tokenHash = link && link.properties ? link.properties.hashed_token : "";
    if (!tokenHash) {
      console.error("device-session: generateLink returned no hashed_token");
      return json({ error: "Could not create a device session." }, 500);
    }

    // Exchange the one-time hash with the anon key so the new session belongs
    // to the same user but has its own refresh token.
    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data: verified, error: verifyError } = await authClient.auth.verifyOtp({
      type: "magiclink",
      token_hash: tokenHash,
    });
    const session = verified ? verified.session : null;
    if (verifyError || !session || !session.refresh_token) {
      console.error("device-session: verifyOtp failed:", verifyError ? verifyError.message : "no session");
      return json({ error: "Could not create a device session." }, 500);
    }

    return json({ refresh_token: session.refresh_token });
  } catch (error) {
    console.error(
      "device-session: unexpected failure:",
      error instanceof Error ? error.message : String(error),
    );
    return json({ error: "Could not create a device session." }, 500);
  }
});
