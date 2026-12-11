// Unit tests for send-push pure logic.
// Run: deno test supabase/functions/send-push/tests/
import {
  buildFcmMessage,
  isDeadTokenError,
  normalizeEvent,
  parseFcmError,
} from "../_shared/pure.ts";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}
function assertEquals(actual: unknown, expected: unknown, msg: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

Deno.test("inbound message webhook → push event with phone deep link", () => {
  const event = normalizeEvent({
    type: "INSERT",
    table: "messages",
    record: {
      direction: "inbound",
      from_number: "+20 101 234 5678",
      message_text: "مرحبًا",
      message_type: "text",
      user_id: "owner-1",
      waba_id: "waba-1",
    },
  });
  assert(event !== null, "event expected");
  assertEquals(event!.data, { kind: "message", phone: "201012345678" }, "data");
  assertEquals(event!.ownerUserId, "owner-1", "owner");
  assertEquals(event!.wabaId, "waba-1", "waba");
  assertEquals(event!.body, "مرحبًا", "body");
});

Deno.test("outbound message and media preview", () => {
  assertEquals(
    normalizeEvent({
      table: "messages",
      record: { direction: "outbound", from_number: "2010" },
    }),
    null,
    "outbound skipped",
  );
  const media = normalizeEvent({
    table: "messages",
    record: {
      direction: "inbound",
      from_number: "2010",
      message_text: "",
      message_type: "image",
      user_id: "o",
    },
  });
  assertEquals(media!.body, "📷 صورة", "media preview");
});

Deno.test("only wallet notifications push; platform ones are skipped", () => {
  const wallet = normalizeEvent({
    table: "notifications",
    record: {
      id: "n1",
      user_id: "u1",
      title: "تم تأكيد الشحن",
      message: "أُضيف الرصيد",
      is_read: false,
      link: "/dashboard.html?page=wallet&tab=history",
    },
  });
  assert(wallet !== null, "wallet notification pushes");
  assertEquals(wallet!.data.notification_id, "n1", "id in data");

  assertEquals(
    normalizeEvent({
      table: "notifications",
      record: {
        id: "n2",
        user_id: "u1",
        title: "تذكرة جديدة",
        message: "…",
        link: "/customer-dashboard.html?page=wallet",
      },
    }),
    null,
    "customer-dashboard link must not match",
  );
});

Deno.test("direct event requires recipients and title", () => {
  assertEquals(normalizeEvent({ title: "x" }), null, "no recipients");
  const direct = normalizeEvent({
    user_ids: ["a", "b"],
    title: "تنبيه",
    body: "نص",
    data: { phone: "2010", count: 3 },
  });
  assertEquals(direct!.userIds, ["a", "b"], "recipients");
  assertEquals(direct!.data.count, "3", "data values stringified");
});

Deno.test("FCM payload: channel, collapse tag, string data", () => {
  const event = normalizeEvent({
    table: "messages",
    record: {
      direction: "inbound",
      from_number: "201012345678",
      message_text: "hi",
      user_id: "o",
    },
  })!;
  const msg = buildFcmMessage("tok-1", event).message;
  assertEquals(msg.token, "tok-1", "token");
  assertEquals(msg.android.notification.channel_id, "mad3oom_messages", "channel");
  assertEquals(
    msg.android.notification.tag,
    "message:201012345678",
    "collapse tag per conversation",
  );
  assertEquals(msg.data.kind, "message", "kind");
});

Deno.test("dead-token classification", () => {
  assert(isDeadTokenError(404, { status: "UNREGISTERED" }), "unregistered");
  assert(
    isDeadTokenError(400, {
      status: "INVALID_ARGUMENT",
      message: "The registration token is not a valid FCM registration token",
    }),
    "malformed token",
  );
  assert(
    !isDeadTokenError(400, {
      status: "INVALID_ARGUMENT",
      message: "Invalid JSON payload received",
    }),
    "payload errors keep the token",
  );
  assert(!isDeadTokenError(503, { status: "UNAVAILABLE" }), "transient");
  assert(!isDeadTokenError(429, { status: "RESOURCE_EXHAUSTED" }), "quota");
  assert(!isDeadTokenError(500, null), "unknown keeps token");
});

Deno.test("parseFcmError reads details errorCode", () => {
  const parsed = parseFcmError({
    error: {
      code: 404,
      message: "Requested entity was not found.",
      status: "NOT_FOUND",
      details: [
        {
          "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
          errorCode: "UNREGISTERED",
        },
      ],
    },
  });
  assertEquals(parsed!.status, "UNREGISTERED", "fcm error code wins");
  assertEquals(parseFcmError(null), null, "null body");
  assertEquals(parseFcmError({}), null, "no error object");
});
