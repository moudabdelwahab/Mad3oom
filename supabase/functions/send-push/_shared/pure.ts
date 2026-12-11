// Pure logic for send-push: event normalization, FCM payload building,
// and dead-token classification. No I/O here so it is unit-testable
// (tests/pure.test.ts) without Firebase or Supabase.
//
// Payload contract with the Android client
// (lib/features/notifications/push_notification_service.dart):
//   notification { title, body }
//   data { kind: 'message' | 'notification', phone?, link?,
//          notification_id? }   (all values strings, per FCM)

export interface PushEvent {
  kind: "message" | "notification" | "direct";
  /** Owner user id from the source row (messages.user_id / notifications.user_id). */
  ownerUserId: string | null;
  /** Explicit extra recipients (direct calls). */
  userIds: string[];
  title: string;
  body: string;
  data: Record<string, string>;
  /** messages.waba_id, used to fan out to project members. */
  wabaId: string | null;
}

const PREVIEW_BY_TYPE: Record<string, string> = {
  image: "📷 صورة",
  video: "🎬 فيديو",
  audio: "🎙️ رسالة صوتية",
  document: "📎 ملف",
  sticker: "💟 ملصق",
  location: "📍 موقع",
  contacts: "👤 جهة اتصال",
  interactive: "💬 رد تفاعلي",
};

export function messagePreview(row: Record<string, unknown>): string {
  const text = String(row.message_text ?? "").trim();
  if (text) return text.length > 90 ? `${text.slice(0, 90)}…` : text;
  return PREVIEW_BY_TYPE[String(row.message_type ?? "")] ?? "رسالة جديدة";
}

export function normalizePhone(raw: unknown): string {
  const s = String(raw ?? "");
  const digits = s.replace(/\D/g, "");
  return digits || s;
}

// Same wallet-link rule as web notification-service.js and the Dart
// client: only WhatsApp-wallet notifications leave the platform bell,
// so only those are pushed.
const WA_WALLET_LINK_RE = /(^|\/)dashboard\.html\?[^#]*\bpage=wallet\b/i;
export function isWhatsAppWalletNotification(
  row: Record<string, unknown>,
): boolean {
  const link = String(row.link ?? "");
  return link !== "" && WA_WALLET_LINK_RE.test(link);
}

/**
 * Normalizes an incoming webhook/direct body into a PushEvent, or null
 * when the event must not push (outbound message, non-wallet platform
 * notification, malformed body).
 *
 * Accepted shapes:
 *  - Supabase Database Webhook: { type: 'INSERT', table, record }
 *  - Direct: { user_id | user_ids, title, body, data? }
 */
export function normalizeEvent(body: unknown): PushEvent | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;

  if (b.record && typeof b.record === "object") {
    const record = b.record as Record<string, unknown>;
    const table = String(b.table ?? "");

    if (table === "messages") {
      if (record.direction !== "inbound") return null;
      const phone = normalizePhone(record.from_number);
      if (!phone) return null;
      return {
        kind: "message",
        ownerUserId: (record.user_id as string) ?? null,
        userIds: [],
        title: `رسالة جديدة من ${phone}`,
        body: messagePreview(record),
        data: { kind: "message", phone },
        wabaId: (record.waba_id as string) ?? null,
      };
    }

    if (table === "notifications") {
      if (!isWhatsAppWalletNotification(record)) return null;
      if (record.is_read === true) return null;
      return {
        kind: "notification",
        ownerUserId: (record.user_id as string) ?? null,
        userIds: [],
        title: String(record.title ?? "مدعوم"),
        body: String(record.message ?? ""),
        data: {
          kind: "notification",
          notification_id: String(record.id ?? ""),
          ...(record.link ? { link: String(record.link) } : {}),
        },
        wabaId: null,
      };
    }

    return null;
  }

  const userIds: string[] = [];
  if (typeof b.user_id === "string" && b.user_id) userIds.push(b.user_id);
  if (Array.isArray(b.user_ids)) {
    for (const id of b.user_ids) {
      if (typeof id === "string" && id) userIds.push(id);
    }
  }
  const title = String(b.title ?? "").trim();
  const text = String(b.body ?? "").trim();
  if (userIds.length === 0 || !title) return null;

  const data: Record<string, string> = { kind: "notification" };
  if (b.data && typeof b.data === "object") {
    for (const [k, v] of Object.entries(b.data as Record<string, unknown>)) {
      if (v !== null && v !== undefined) data[k] = String(v);
    }
  }
  return {
    kind: "direct",
    ownerUserId: null,
    userIds,
    title,
    body: text,
    data,
    wabaId: null,
  };
}

/** FCM HTTP v1 message body for one device token. */
export function buildFcmMessage(token: string, event: PushEvent) {
  return {
    message: {
      token,
      notification: { title: event.title, body: event.body },
      data: event.data,
      android: {
        priority: "HIGH",
        notification: {
          channel_id: "mad3oom_messages",
          // Collapse repeated pushes per conversation/notification.
          tag: event.data.phone
            ? `message:${event.data.phone}`
            : event.data.notification_id
            ? `notification:${event.data.notification_id}`
            : undefined,
        },
      },
      apns: {
        payload: { aps: { sound: "default" } },
      },
    },
  };
}

/**
 * Whether an FCM v1 error means the token is dead and its row must be
 * deleted. UNREGISTERED = app uninstalled / token rotated away.
 * INVALID_ARGUMENT with a token complaint = malformed token. Anything
 * else (quota, unavailable, auth) is transient/config: keep the token.
 */
export function isDeadTokenError(
  httpStatus: number,
  fcmError: { status?: string; message?: string } | null,
): boolean {
  if (!fcmError) return false;
  if (fcmError.status === "UNREGISTERED") return true;
  if (httpStatus === 404) return true;
  if (
    fcmError.status === "INVALID_ARGUMENT" &&
    /token/i.test(fcmError.message ?? "")
  ) {
    return true;
  }
  return false;
}

/** Extracts the FCM error object from a v1 error response body. */
export function parseFcmError(
  body: unknown,
): { status?: string; message?: string } | null {
  if (!body || typeof body !== "object") return null;
  const error = (body as Record<string, unknown>).error;
  if (!error || typeof error !== "object") return null;
  const e = error as Record<string, unknown>;
  // v1 puts the canonical code in error.status and the FCM-specific
  // code in error.details[].errorCode (e.g. UNREGISTERED).
  let status = typeof e.status === "string" ? e.status : undefined;
  if (Array.isArray(e.details)) {
    for (const d of e.details) {
      if (d && typeof d === "object") {
        const code = (d as Record<string, unknown>).errorCode;
        if (typeof code === "string") status = code;
      }
    }
  }
  return {
    status,
    message: typeof e.message === "string" ? e.message : undefined,
  };
}
