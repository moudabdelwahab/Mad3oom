// send-push — FCM HTTP v1 push for the Mad3oom Android app.
// STATUS: DEPLOYED LIVE 2026-12-11 as send-push v1 (verify_jwt=false).
// Deployed as a single file with _shared/pure.ts inlined verbatim;
// this modular copy is the repo source of truth for that deploy.
//
// Triggers (either):
//  - Supabase Database Webhook on INSERT into public.messages and
//    public.notifications (body: { type, table, record }), or
//  - Direct POST { user_id | user_ids, title, body, data? }.
//
// Auth: header `x-push-secret` must equal the PUSH_WEBHOOK_SECRET
// function secret. Deploy with verify_jwt = false (webhooks carry no
// user JWT); the shared secret is the gate. Fail closed when unset.
//
// Secrets (names only — values live in function secrets, never code):
//  - FCM_SERVICE_ACCOUNT_JSON: Firebase service-account JSON (string)
//  - PUSH_WEBHOOK_SECRET: shared secret for webhook/direct callers
//  - SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY: provided by the platform
//
// Recipients: the row owner; for inbound messages also WhatsApp
// project members (whatsapp_project_members via integrations.waba_id),
// mirroring messages RLS (owner OR project member). Member fan-out is
// best-effort: if the lookup fails, the owner still gets the push.
// Dead tokens (UNREGISTERED etc.) are deleted from push_device_tokens.

import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  buildFcmMessage,
  isDeadTokenError,
  normalizeEvent,
  parseFcmError,
  type PushEvent,
} from "./_shared/pure.ts";

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// ── Google OAuth2 (service account → access token, RS256 via WebCrypto) ──

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToPkcs8(pem: string): ArrayBuffer {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s/g, "");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

let cachedToken: { value: string; expiresAt: number } | null = null;

async function googleAccessToken(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.expiresAt > now + 60) return cachedToken.value;

  const header = base64Url(
    new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })),
  );
  const claims = base64Url(
    new TextEncoder().encode(
      JSON.stringify({
        iss: sa.client_email,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3600,
      }),
    ),
  );
  const signingInput = `${header}.${claims}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );
  const jwt = `${signingInput}.${base64Url(new Uint8Array(signature))}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  if (!res.ok) {
    throw new Error(`Google token exchange failed: HTTP ${res.status}`);
  }
  const data = await res.json();
  cachedToken = {
    value: data.access_token,
    expiresAt: now + (data.expires_in ?? 3600),
  };
  return cachedToken.value;
}

// ── Recipients ────────────────────────────────────────────────────────────

// deno-lint-ignore no-explicit-any
async function resolveRecipients(supabase: any, event: PushEvent): Promise<string[]> {
  const ids = new Set<string>(event.userIds);
  if (event.ownerUserId) ids.add(event.ownerUserId);

  if (event.kind === "message" && event.wabaId) {
    try {
      const { data: integrations } = await supabase
        .from("integrations")
        .select("id")
        .eq("waba_id", event.wabaId);
      const integrationIds = (integrations ?? []).map(
        (row: { id: string }) => row.id,
      );
      if (integrationIds.length > 0) {
        const { data: members } = await supabase
          .from("whatsapp_project_members")
          .select("user_id")
          .in("integration_id", integrationIds);
        for (const member of members ?? []) {
          if (member.user_id) ids.add(member.user_id);
        }
      }
    } catch {
      // Best-effort fan-out; owner push must not depend on it.
    }
  }
  return [...ids];
}

// ── Handler ───────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const expectedSecret = Deno.env.get("PUSH_WEBHOOK_SECRET");
  if (!expectedSecret) return json({ error: "not_configured" }, 503);
  if (req.headers.get("x-push-secret") !== expectedSecret) {
    return json({ error: "unauthorized" }, 401);
  }

  const saJson = Deno.env.get("FCM_SERVICE_ACCOUNT_JSON");
  if (!saJson) return json({ error: "not_configured" }, 503);
  let serviceAccount: ServiceAccount;
  try {
    serviceAccount = JSON.parse(saJson);
  } catch {
    return json({ error: "not_configured" }, 503);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const event = normalizeEvent(body);
  if (!event) return json({ ok: true, skipped: true, sent: 0 });

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const recipients = await resolveRecipients(supabase, event);
  if (recipients.length === 0) return json({ ok: true, sent: 0, reason: "no_recipients" });

  const { data: tokenRows, error: tokenError } = await supabase
    .from("push_device_tokens")
    .select("token")
    .in("user_id", recipients);
  if (tokenError) return json({ error: "token_lookup_failed" }, 500);
  const tokens: string[] = (tokenRows ?? []).map(
    (row: { token: string }) => row.token,
  );
  if (tokens.length === 0) return json({ ok: true, sent: 0, reason: "no_tokens" });

  let accessToken: string;
  try {
    accessToken = await googleAccessToken(serviceAccount);
  } catch {
    return json({ error: "fcm_auth_failed" }, 502);
  }

  const endpoint =
    `https://fcm.googleapis.com/v1/projects/${serviceAccount.project_id}/messages:send`;
  let sent = 0;
  const deadTokens: string[] = [];

  for (const token of tokens) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(buildFcmMessage(token, event)),
      });
      if (res.ok) {
        sent++;
      } else {
        const errorBody = await res.json().catch(() => null);
        if (isDeadTokenError(res.status, parseFcmError(errorBody))) {
          deadTokens.push(token);
        }
      }
    } catch {
      // Network blip for one token must not stop the rest.
    }
  }

  if (deadTokens.length > 0) {
    await supabase.from("push_device_tokens").delete().in("token", deadTokens);
  }

  return json({ ok: true, sent, dead_removed: deadTokens.length });
});
