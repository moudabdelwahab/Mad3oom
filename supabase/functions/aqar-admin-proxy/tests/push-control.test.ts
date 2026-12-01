// tests/push-control.test.ts — اختبارات طبقة أفعال لوحة تحكم الإشعارات
// ----------------------------------------------------------------------
// بعميل supabase مزيّف (سلاسل PostgREST نفسها: select/eq/order/limit /
// maybeSingle/single/upsert/update) وfetch محقون للتمرير إلى الـ dispatch
// وإعدادات dispatch محقونة — بلا شبكة وبلا أسرار. الأشكال المُزيَّفة
// مرآة أشكال العقد الحية (انظر INVENTORY): صفّا مالكين، توكن واحد،
// 8 قواعد (4 لكل مالك)، وسجلّ الدفع الحيّ بأحداثه الأربعة.
// ============================================================
import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { ProxyActionError } from '../_shared/actions.ts';
import {
  resolveSessionOwnerId,
  runPushControlAction,
  type PushControlDeps,
} from '../_shared/push-control.ts';

type Row = Record<string, unknown>;

const MAHMOUD_PLATFORM = 'dcd13822-d424-460d-9ad7-9bb5b8ab270f';
const MAHMOUD_OWNER = '577a8785-3eed-48b4-b996-c6fa43736293';
const OTHER_OWNER = 'd40350b5-518c-4413-bc0c-aa1aff64bc51';

/** سلسلة PostgREST مزيّفة: تُنفَّذ على مصفوفة صفوف قابلة للتعديل. */
class FakeQuery {
  private rows: Row[];
  private filters: Array<(r: Row) => boolean> = [];
  private orderKey: string | null = null;
  private orderAsc = true;
  private limitN: number | null = null;
  private mode: 'select' | 'maybeSingle' | 'single' = 'select';
  private upsertRow: Row | null = null;
  private resultRows: Row[] | null = null;
  private updatePatch: Row | null = null;

  constructor(rows: Row[]) {
    this.rows = rows;
  }

  select(_cols?: string): this {
    return this;
  }

  eq(col: string, val: unknown): this {
    this.filters.push((r) => r[col] === val);
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }): this {
    this.orderKey = col;
    this.orderAsc = opts?.ascending !== false;
    return this;
  }

  limit(n: number): this {
    this.limitN = n;
    return this;
  }

  maybeSingle(): this {
    this.mode = 'maybeSingle';
    return this;
  }

  single(): this {
    this.mode = 'single';
    return this;
  }

  upsert(row: Row, opts?: { onConflict?: string }): this {
    this.upsertRow = row;
    const keys = (opts?.onConflict ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    let existing: Row | undefined;
    if (keys.length > 0) {
      existing = this.rows.find((r) => keys.every((k) => r[k] === row[k]));
    }
    if (existing) {
      Object.assign(existing, row);
    } else {
      const copy = { ...row };
      this.rows.push(copy);
      existing = copy;
    }
    this.resultRows = [existing];
    return this;
  }

  update(patch: Row): this {
    this.updatePatch = patch;
    return this;
  }

  private filtered(): Row[] {
    let out = this.rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.orderKey) {
      const k = this.orderKey;
      out = [...out].sort((a, b) => {
        const av = a[k];
        const bv = b[k];
        if (av == null && bv == null) return 0;
        if (av == null) return 1;
        if (bv == null) return -1;
        const s = String(av) < String(bv) ? -1 : String(av) > String(bv) ? 1 : 0;
        return this.orderAsc ? s : -s;
      });
    }
    if (this.limitN !== null) out = out.slice(0, this.limitN);
    return out;
  }

  private execute(): { data: unknown; error: null } {
    if (this.updatePatch) {
      const targets = this.rows.filter((r) => this.filters.every((f) => f(r)));
      for (const t of targets) Object.assign(t, this.updatePatch);
      return { data: targets, error: null };
    }
    if (this.upsertRow) {
      if (this.mode === 'single') return { data: this.resultRows![0] ?? null, error: null };
      return { data: this.resultRows, error: null };
    }
    const out = this.filtered();
    if (this.mode === 'maybeSingle' || this.mode === 'single') {
      return { data: out[0] ?? null, error: null };
    }
    return { data: out, error: null };
  }

  then(
    onFulfilled: (v: { data: unknown; error: null }) => unknown,
    onRejected?: (e: unknown) => unknown,
  ): Promise<unknown> {
    return Promise.resolve(this.execute()).then(onFulfilled, onRejected);
  }
}

function seedStore(): Record<string, Row[]> {
  const longTemplate =
    'تم استلام إيجار شقة {{apartment}} بمبلغ {{amount}} جنيه من المستأجر {{tenant}} — شكرًا لالتزامك بالسداد في موعده المحدد من كل شهر.';
  const rule = (
    id: string,
    owner: string,
    name: string,
    event: string,
    enabled: boolean,
  ): Row => ({ id, owner_id: owner, name, event, enabled, message_template: longTemplate });
  return {
    platform_identities: [
      { platform_user_id: MAHMOUD_PLATFORM, app_user_id: MAHMOUD_OWNER },
      { platform_user_id: 'eb272395-b648-4541-af73-1e828ac1acdd', app_user_id: OTHER_OWNER },
    ],
    push_tokens: [
      {
        owner_id: MAHMOUD_OWNER,
        expo_push_token: 'ExponentPushToken[PfeIxxx]',
        device_label: 'أندرويد — CPH2699',
        is_active: true,
        last_seen_at: '2026-11-30T19:59:00Z',
      },
    ],
    automation_settings: [
      {
        owner_id: MAHMOUD_OWNER,
        reminder_time: '08:00:00',
        timezone: 'Africa/Cairo',
        quiet_hours_start: null,
        quiet_hours_end: null,
        monthly_reminder_cap: null,
      },
      {
        owner_id: OTHER_OWNER,
        reminder_time: '09:00:00',
        timezone: 'Africa/Cairo',
        quiet_hours_start: null,
        quiet_hours_end: null,
        monthly_reminder_cap: null,
      },
    ],
    app_access: [
      { user_id: MAHMOUD_OWNER, is_enabled: true },
      { user_id: OTHER_OWNER, is_enabled: true },
    ],
    owner_profiles: [{ owner_id: MAHMOUD_OWNER, display_name: 'محمود' }],
    notification_preferences: [],
    push_notifications_log: [
      {
        id: 'log-1',
        owner_id: MAHMOUD_OWNER,
        event: 'morning_digest',
        title: 'ملخص الصباح',
        body: '3 شقق مستحقة اليوم',
        status: 'sent',
        error: null,
        created_at: '2026-12-01T07:00:00Z',
      },
      {
        id: 'log-2',
        owner_id: MAHMOUD_OWNER,
        event: 'template_binding_missing',
        title: 'قالب غير مربوط',
        body: 'قالب rent_due_today بلا ربط',
        status: 'sent',
        error: null,
        created_at: '2026-11-30T22:00:00Z',
      },
      {
        id: 'log-3',
        owner_id: MAHMOUD_OWNER,
        event: 'test_push',
        title: 'اختبار',
        body: 'رسالة تجريبية',
        status: 'sent',
        error: null,
        created_at: '2026-11-30T09:28:00Z',
      },
    ],
    automation_rules: [
      rule('rule-1', MAHMOUD_OWNER, 'rent_marked_paid', 'rent_marked_paid', true),
      rule('rule-2', MAHMOUD_OWNER, 'rent_due_today', 'rent_due_today', true),
      rule('rule-3', MAHMOUD_OWNER, 'tenant_created', 'tenant_created', true),
      rule('rule-4', MAHMOUD_OWNER, 'rent_marked_overdue', 'rent_marked_overdue', false),
      rule('rule-5', OTHER_OWNER, 'rent_marked_paid', 'rent_marked_paid', true),
      rule('rule-6', OTHER_OWNER, 'rent_due_today', 'rent_due_today', true),
      rule('rule-7', OTHER_OWNER, 'tenant_created', 'tenant_created', false),
      rule('rule-8', OTHER_OWNER, 'rent_marked_overdue', 'rent_marked_overdue', true),
    ],
    automation_outbox: [
      {
        id: 'ob-1',
        owner_id: MAHMOUD_OWNER,
        event: 'rent_due_today',
        status: 'sent',
        attempts: 1,
        last_error: null,
        created_at: '2026-11-30T08:00:00Z',
        processed_at: '2026-11-30T08:00:05Z',
        payload: { tenant_phone: '201001234567' },
      },
    ],
  };
}

function fakeAqar(store: Record<string, Row[]>, emails: Record<string, string>) {
  return {
    from: (table: string) => new FakeQuery(store[table] ?? (store[table] = [])),
    auth: {
      admin: {
        getUserById: async (id: string) => ({
          data: { user: { id, email: emails[id] ?? null } },
          error: null,
        }),
      },
    },
  };
}

const CTX = {
  email: 'mahmoud@mad3oom.com',
  userId: MAHMOUD_PLATFORM,
  token: 'test-token',
  ip: '',
  userAgent: '',
};

function deps(
  store: Record<string, Row[]>,
  body: Row,
  extra: Partial<PushControlDeps> = {},
): PushControlDeps {
  return {
    aqar: fakeAqar(store, {
      [MAHMOUD_OWNER]: 'mahmoud@mad3oom.com',
      [OTHER_OWNER]: 'other@example.com',
    }) as never,
    ctx: CTX,
    ownerId: MAHMOUD_OWNER,
    body,
    dispatchConfig: { url: 'https://aqar.test/functions/v1/whatsapp-dispatch', secret: 's3cr3t', anonKey: 'anon' },
    ...extra,
  };
}

Deno.test('resolveSessionOwnerId: يحلّ مالك عقار الجلسة، ويرفض 400 بلا هوية', async () => {
  const store = seedStore();
  const owner = await resolveSessionOwnerId(
    fakeAqar(store, {}) as never,
    CTX,
  );
  assertEquals(owner, MAHMOUD_OWNER);
  const empty = seedStore();
  empty.platform_identities = [];
  await assertRejects(
    () => resolveSessionOwnerId(fakeAqar(empty, {}) as never, CTX),
    ProxyActionError,
    'غير مربوط',
  );
});

Deno.test('get_notification_overview: 13 حدثًا مفعَّلة — ومنها custom_push بلا تفضيل ولا سجلّ — وملخص 07:00 UTC، وجمهور مالكين، و8 قواعد مميزة', async () => {
  const store = seedStore();
  const res = await runPushControlAction('get_notification_overview', deps(store, {}));
  assertEquals(res.status, 200);
  const b = res.body as Record<string, unknown>;
  const pushEvents = b.push_events as Array<Record<string, unknown>>;
  assertEquals(pushEvents.length, 13);
  assertEquals(pushEvents.every((e) => e.enabled === true), true);
  assertEquals(pushEvents.every((e) => e.channel === 'push'), true);
  const custom = pushEvents.find((e) => e.event === 'custom_push')!;
  assertEquals(custom.label_ar, 'إشعار مخصص');
  assertEquals(custom.enabled, true);
  assertEquals(custom.last_sent_at, null);
  assertEquals(custom.last_status, null);
  assertEquals(pushEvents[pushEvents.length - 1].event, 'custom_push');
  const digest = b.digest as Record<string, unknown>;
  assertEquals(digest.schedule, '0 7 * * *');
  assertEquals(digest.timezone, 'UTC');
  assertEquals(digest.enabled, true);
  assertEquals(digest.last_sent_at, '2026-12-01T07:00:00Z');
  const settings = b.settings as Record<string, unknown>;
  assertEquals(settings.reminder_time, '08:00:00');
  assertEquals(settings.timezone, 'Africa/Cairo');
  assertEquals(settings.quiet_hours_start, null);
  assertEquals(settings.monthly_reminder_cap, null);
  const audience = b.audience as Array<Record<string, unknown>>;
  assertEquals(audience.length, 2);
  const me = audience.find((a) => a.owner_id === MAHMOUD_OWNER)!;
  assertEquals(me.display_name, 'محمود');
  assertEquals(me.email, 'mahmoud@mad3oom.com');
  assertEquals(me.token_count, 1);
  assertEquals(me.has_tokens, true);
  assertEquals((me.devices as Array<Record<string, unknown>>)[0].device_label, 'أندرويد — CPH2699');
  const other = audience.find((a) => a.owner_id === OTHER_OWNER)!;
  assertEquals(other.display_name, null);
  assertEquals(other.email, 'other@example.com');
  assertEquals(other.token_count, 0);
  assertEquals(other.has_tokens, false);
  const rules = b.whatsapp_rules as Array<Record<string, unknown>>;
  assertEquals(rules.length, 8);
  assertEquals(new Set(rules.map((r) => r.rule_id)).size, 8);
  assertEquals(rules.filter((r) => r.owner_id === MAHMOUD_OWNER).length, 4);
  assertEquals(rules.filter((r) => r.owner_id === OTHER_OWNER).length, 4);
  assertEquals(
    (rules[0].template_snippet as string).length <= 81,
    true,
  );
  const recentPush = b.recent_push as Array<Record<string, unknown>>;
  assertEquals(recentPush.length, 3);
  assertEquals(recentPush[0].event, 'morning_digest');
  const recentOutbox = b.recent_outbox as Array<Record<string, unknown>>;
  assertEquals(recentOutbox.length, 1);
  assertEquals(recentOutbox[0].recipient_masked, '••••4567');
});

Deno.test('get_notification_overview: تفضيل معطَّل يوقف حدثه والملخص معًا', async () => {
  const store = seedStore();
  store.notification_preferences = [
    { owner_id: MAHMOUD_OWNER, event: 'rent_due_today', enabled: false },
    { owner_id: MAHMOUD_OWNER, event: 'morning_digest', enabled: false },
  ];
  const res = await runPushControlAction('get_notification_overview', deps(store, {}));
  const b = res.body as Record<string, unknown>;
  const pushEvents = b.push_events as Array<Record<string, unknown>>;
  assertEquals(pushEvents.find((e) => e.event === 'rent_due_today')!.enabled, false);
  assertEquals(pushEvents.find((e) => e.event === 'morning_digest')!.enabled, false);
  assertEquals((b.digest as Record<string, unknown>).enabled, false);
});

Deno.test('get_notification_overview + set_push_preference: custom_push يظهر بلا تفضيل ولا سجلّ ثم يُقبَل تفضيلًا', async () => {
  const store = seedStore();
  const before = await runPushControlAction('get_notification_overview', deps(store, {}));
  const events = (before.body as Record<string, unknown>).push_events as Array<Record<string, unknown>>;
  const custom = events.find((e) => e.event === 'custom_push')!;
  assertEquals(custom.label_ar, 'إشعار مخصص');
  assertEquals(custom.enabled, true);
  assertEquals(custom.last_sent_at, null);
  assertEquals(custom.last_status, null);
  const res = await runPushControlAction(
    'set_push_preference',
    deps(store, { event: 'custom_push', enabled: false }),
  );
  assertEquals(res.status, 200);
  assertEquals(res.body, { event: 'custom_push', enabled: false });
  const after = await runPushControlAction('get_notification_overview', deps(store, {}));
  const eventsAfter = (after.body as Record<string, unknown>).push_events as Array<Record<string, unknown>>;
  assertEquals(eventsAfter.find((e) => e.event === 'custom_push')!.enabled, false);
});

Deno.test('send_custom_push: يمرّر الجسم والسرّ والترويسات، ويعيد ردّ الـ dispatch كما هو — ومنه 429', async () => {
  const store = seedStore();
  let captured: { url: string; init: RequestInit } | null = null;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    captured = { url, init };
    return new Response(
      JSON.stringify({ ok: true, sent: 1, failed: 0, recipients: [MAHMOUD_OWNER], log_ids: ['l1'] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;
  const res = await runPushControlAction(
    'send_custom_push',
    deps(store, { owner_id: null, title: 'تنبيه', body: 'نص الرسالة' }, { fetchImpl }),
  );
  assertEquals(res.status, 200);
  assertEquals(res.body, { ok: true, sent: 1, failed: 0, recipients: [MAHMOUD_OWNER], log_ids: ['l1'] });
  assertEquals(captured!.url, 'https://aqar.test/functions/v1/whatsapp-dispatch');
  const sentBody = JSON.parse(captured!.init.body as string) as Record<string, unknown>;
  assertEquals(sentBody.action, 'send_custom_push');
  assertEquals(sentBody.sender_owner_id, MAHMOUD_OWNER);
  assertEquals(sentBody.owner_id, null);
  assertEquals(sentBody.title, 'تنبيه');
  const headers = captured!.init.headers as Record<string, string>;
  assertEquals(headers['x-dispatch-secret'], 's3cr3t');
  assertEquals(headers.Authorization, 'Bearer anon');

  const fetch429 = (async () =>
    new Response(
      JSON.stringify({ ok: false, error: 'rate_limited', retry_after_seconds: 1800 }),
      { status: 429, headers: { 'Content-Type': 'application/json' } },
    )) as typeof fetch;
  const limited = await runPushControlAction(
    'send_custom_push',
    deps(store, { title: 't', body: 'b' }, { fetchImpl: fetch429 }),
  );
  assertEquals(limited.status, 429);
  assertEquals(limited.body, { ok: false, error: 'rate_limited', retry_after_seconds: 1800 });
});

Deno.test('send_custom_push: تحقق قبل النداء — عنوان طويل لا يصل للـ dispatch', async () => {
  const store = seedStore();
  let called = false;
  const fetchImpl = (async () => {
    called = true;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  await assertRejects(
    () => runPushControlAction('send_custom_push', deps(store, { title: 'x'.repeat(81), body: 'b' }, { fetchImpl })),
    ProxyActionError,
  );
  assertEquals(called, false);
});

Deno.test('set_push_preference: upsert لمالك الجلسة — ومنه custom_push — ويرفض حدثًا مجهولًا', async () => {
  const store = seedStore();
  const res = await runPushControlAction(
    'set_push_preference',
    deps(store, { event: 'rent_due_today', enabled: false }),
  );
  assertEquals(res.status, 200);
  assertEquals(res.body, { event: 'rent_due_today', enabled: false });
  assertEquals(store.notification_preferences, [
    { owner_id: MAHMOUD_OWNER, event: 'rent_due_today', enabled: false },
  ]);
  const custom = await runPushControlAction(
    'set_push_preference',
    deps(store, { event: 'custom_push', enabled: true }),
  );
  assertEquals(custom.status, 200);
  assertEquals(custom.body, { event: 'custom_push', enabled: true });
  assertEquals(store.notification_preferences, [
    { owner_id: MAHMOUD_OWNER, event: 'rent_due_today', enabled: false },
    { owner_id: MAHMOUD_OWNER, event: 'custom_push', enabled: true },
  ]);
  await assertRejects(
    () => runPushControlAction('set_push_preference', deps(store, { event: 'no_such_event', enabled: true })),
    ProxyActionError,
  );
});

Deno.test('set_rule_enabled: يبدّل قاعدة مالك الجلسة، ويرفض 403 قاعدة مالك آخر، و404 للمفقودة', async () => {
  const store = seedStore();
  const res = await runPushControlAction(
    'set_rule_enabled',
    deps(store, { rule_id: 'rule-4', enabled: true }),
  );
  assertEquals(res.body, {
    rule_id: 'rule-4',
    name: 'rent_marked_overdue',
    event: 'rent_marked_overdue',
    enabled: true,
  });
  assertEquals(store.automation_rules.find((r) => r.id === 'rule-4')!.enabled, true);
  const err = await runPushControlAction(
    'set_rule_enabled',
    deps(store, { rule_id: 'rule-5', enabled: false }),
  ).catch((e: unknown) => e);
  assertEquals(err instanceof ProxyActionError, true);
  assertEquals((err as ProxyActionError).status, 403);
  assertEquals(store.automation_rules.find((r) => r.id === 'rule-5')!.enabled, true);
  const missing = await runPushControlAction(
    'set_rule_enabled',
    deps(store, { rule_id: 'rule-404', enabled: true }),
  ).catch((e: unknown) => e);
  assertEquals((missing as ProxyActionError).status, 404);
});

Deno.test('set_automation_settings: يطبّع الأوقات ويحفظ، ويرفض زوج الهدوء الناقص والسقف 1001', async () => {
  const store = seedStore();
  const res = await runPushControlAction(
    'set_automation_settings',
    deps(store, { quiet_hours_start: '22:00', quiet_hours_end: '07:00', monthly_reminder_cap: 10, reminder_time: '08:30' }),
  );
  assertEquals(res.status, 200);
  assertEquals(res.body, {
    quiet_hours_start: '22:00:00',
    quiet_hours_end: '07:00:00',
    monthly_reminder_cap: 10,
    reminder_time: '08:30:00',
    timezone: 'Africa/Cairo',
  });
  const row = store.automation_settings.find((r) => r.owner_id === MAHMOUD_OWNER)!;
  assertEquals(row.quiet_hours_start, '22:00:00');
  assertEquals(row.monthly_reminder_cap, 10);

  const store2 = seedStore();
  const badPair = await runPushControlAction(
    'set_automation_settings',
    deps(store2, { quiet_hours_start: '22:00' }),
  ).catch((e: unknown) => e);
  assertEquals((badPair as ProxyActionError).status, 400);
  const badCap = await runPushControlAction(
    'set_automation_settings',
    deps(store2, { monthly_reminder_cap: 1001 }),
  ).catch((e: unknown) => e);
  assertEquals((badCap as ProxyActionError).status, 400);
  const empty = await runPushControlAction(
    'set_automation_settings',
    deps(store2, {}),
  ).catch((e: unknown) => e);
  assertEquals((empty as ProxyActionError).status, 400);
});
