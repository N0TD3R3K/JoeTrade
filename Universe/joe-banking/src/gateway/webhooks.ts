import type { Env } from "../env";
import { ApiError, sha256, textField } from "../http";
import { seconds } from "../../../shared/economy/runtime";
import { dueItems, attemptJob } from "../economy/jobs";
import { getGatewayConfig } from "./config";
import { isLocalEnv } from "./merchants";
import { requireOwnerAccess, requireScope, type CoreAuthContext } from "../transactions/service-auth";

function randomHex(bytes = 24): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]" || h.endsWith(".local")) {
    return true;
  }
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h)) {
    return true;
  }
  return false;
}

export function assertWebhookUrlSafe(rawUrl: string, allowLocal: boolean): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ApiError(400, "INVALID_WEBHOOK_URL", "Provide a valid webhook URL.");
  }
  if (url.protocol !== "https:" && !(allowLocal && url.protocol === "http:")) {
    throw new ApiError(400, "INVALID_WEBHOOK_URL", "Webhook URL must use HTTPS.");
  }
  if (!allowLocal && isPrivateOrLoopbackHost(url.hostname)) {
    throw new ApiError(400, "SSRF_REJECTED", "Webhook URL cannot point to private or loopback hosts.");
  }
  return url.href;
}

export async function signWebhookPayload(secret: string, timestamp: number, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${rawBody}`));
  const hex = Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${timestamp},v1=${hex}`;
}

export async function verifyWebhookSignature(
  secret: string,
  header: string,
  rawBody: string,
  maxAgeSeconds = 300,
  now = seconds(),
): Promise<boolean> {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const ts = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isSafeInteger(ts) || !v1 || Math.abs(now - ts) > maxAgeSeconds) return false;
  const expected = await signWebhookPayload(secret, ts, rawBody);
  const expectedV1 = expected.split(",v1=")[1];
  if (expectedV1.length !== v1.length) return false;
  let diff = 0;
  for (let i = 0; i < v1.length; i++) diff |= expectedV1.charCodeAt(i) ^ v1.charCodeAt(i);
  return diff === 0;
}

export async function createWebhookEndpoint(
  e: Env,
  auth: CoreAuthContext,
  companyId: string,
  input: Record<string, unknown>,
  now = seconds(),
) {
  requireScope(auth, "gateway:webhooks:manage");
  await requireOwnerAccess(e, auth, "company", companyId);
  const url = assertWebhookUrlSafe(textField(input.url, "webhook url", 500), isLocalEnv(e));
  const events = Array.isArray(input.events) && input.events.length > 0
    ? [...new Set(input.events.map((ev) => String(ev).trim()).filter(Boolean))]
    : ["*"];

  const id = `wh_${crypto.randomUUID().replaceAll("-", "")}`;
  const signingSecret = `whsec_${randomHex(24)}`;
  const secretPrefix = signingSecret.slice(0, 12);

  await e.DB.prepare(
    `INSERT INTO gateway_webhook_endpoints (id, company_id, url, signing_secret, secret_prefix, events_json, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
  )
    .bind(id, companyId, url, signingSecret, secretPrefix, JSON.stringify(events), now)
    .run();

  return {
    id,
    companyId,
    url,
    signingSecret,
    secretPrefix,
    events,
    status: "active",
    createdAt: now,
  };
}

export async function listWebhookEndpoints(e: Env, auth: CoreAuthContext, companyId: string) {
  requireScope(auth, "gateway:webhooks:manage");
  await requireOwnerAccess(e, auth, "company", companyId);
  const rows = await e.DB.prepare(
    "SELECT id, company_id, url, secret_prefix, events_json, status, created_at FROM gateway_webhook_endpoints WHERE company_id = ? ORDER BY created_at DESC",
  )
    .bind(companyId)
    .all<Record<string, unknown>>();
  return rows.results.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    url: r.url,
    secretPrefix: r.secret_prefix,
    events: JSON.parse(String(r.events_json)),
    status: r.status,
    createdAt: r.created_at,
  }));
}

export async function updateWebhookEndpoint(
  e: Env,
  auth: CoreAuthContext,
  endpointId: string,
  patch: Record<string, unknown>,
) {
  requireScope(auth, "gateway:webhooks:manage");
  const row = await e.DB.prepare("SELECT * FROM gateway_webhook_endpoints WHERE id = ?")
    .bind(endpointId)
    .first<{ id: string; company_id: string }>();
  if (!row) throw new ApiError(404, "NOT_FOUND", "Webhook endpoint not found.");
  await requireOwnerAccess(e, auth, "company", row.company_id);

  const sets: string[] = [];
  const params: (string | number | null)[] = [];
  if (patch.status !== undefined) {
    if (patch.status !== "active" && patch.status !== "disabled") {
      throw new ApiError(400, "INVALID_FIELD", "status must be 'active' or 'disabled'.");
    }
    sets.push("status = ?");
    params.push(patch.status);
  }
  if (patch.url !== undefined) {
    sets.push("url = ?");
    params.push(assertWebhookUrlSafe(textField(patch.url, "url", 500), isLocalEnv(e)));
  }
  if (Array.isArray(patch.events) && patch.events.length > 0) {
    sets.push("events_json = ?");
    params.push(JSON.stringify([...new Set(patch.events.map(String))]));
  }
  if (sets.length) {
    params.push(endpointId);
    await e.DB.prepare(`UPDATE gateway_webhook_endpoints SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...params)
      .run();
  }
  const updated = await e.DB.prepare(
    "SELECT id, company_id, url, secret_prefix, events_json, status, created_at FROM gateway_webhook_endpoints WHERE id = ?",
  )
    .bind(endpointId)
    .first<Record<string, unknown>>();
  return {
    id: updated!.id,
    companyId: updated!.company_id,
    url: updated!.url,
    secretPrefix: updated!.secret_prefix,
    events: JSON.parse(String(updated!.events_json)),
    status: updated!.status,
    createdAt: updated!.created_at,
  };
}

function matchesEvents(subscribed: string[], kind: string): boolean {
  return subscribed.includes("*") || subscribed.includes(kind);
}

export async function enqueueGatewayEvent(
  e: Env,
  companyId: string,
  sourceOpId: string,
  kind: string,
  payload: Record<string, unknown>,
  now = seconds(),
) {
  const eventId = `${sourceOpId}:${kind}`;
  const envelope = JSON.stringify({ eventId, kind, companyId, payload, createdAt: now });
  const hash = await sha256(envelope);
  const config = await getGatewayConfig(e);

  const endpoints = (
    await e.DB.prepare(
      "SELECT id, events_json FROM gateway_webhook_endpoints WHERE company_id = ? AND status = 'active'",
    )
      .bind(companyId)
      .all<{ id: string; events_json: string }>()
  ).results;

  const stmts: D1PreparedStatement[] = [
    e.DB.prepare(
      "INSERT OR IGNORE INTO economy_outbox (event_id, source_operation_id, kind, payload_json, payload_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(eventId, sourceOpId, kind, envelope, hash, now),
  ];

  for (const ep of endpoints) {
    const events = JSON.parse(ep.events_json) as string[];
    if (!matchesEvents(events, kind)) continue;
    stmts.push(
      e.DB.prepare(
        `INSERT OR IGNORE INTO gateway_webhook_deliveries
          (id, endpoint_id, company_id, event_id, event_kind, payload_json, status, attempts, max_attempts, next_attempt_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
      ).bind(
        `whd_${crypto.randomUUID().replaceAll("-", "")}`,
        ep.id,
        companyId,
        eventId,
        kind,
        envelope,
        config.webhookMaxAttempts,
        now,
        now,
      ),
    );
  }

  await e.DB.batch(stmts);
  return eventId;
}

export async function deliverDueWebhooks(
  e: Env,
  now = seconds(),
  fetchFn: typeof fetch = fetch,
): Promise<number> {
  const config = await getGatewayConfig(e);
  const items = await dueItems(
    e,
    "gateway_webhooks",
    "SELECT id AS item_id, id, endpoint_id, event_id, event_kind, payload_json, attempts, max_attempts FROM gateway_webhook_deliveries WHERE status IN ('pending', 'failed') AND next_attempt_at <= ?",
    [now],
    20,
  );

  let delivered = 0;
  for (const item of items) {
    await attemptJob(e, "gateway_webhooks", item, now, async () => {
      const ep = await e.DB.prepare(
        "SELECT url, signing_secret, status FROM gateway_webhook_endpoints WHERE id = ?",
      )
        .bind(String(item.endpoint_id))
        .first<{ url: string; signing_secret: string; status: string }>();
      if (!ep || ep.status !== "active") {
        await e.DB.prepare("UPDATE gateway_webhook_deliveries SET status = 'dead_letter', last_error = 'Endpoint disabled' WHERE id = ?")
          .bind(String(item.id))
          .run();
        return { state: "complete" };
      }

      const attempts = Number(item.attempts) + 1;
      const maxAttempts = Number(item.max_attempts);
      const rawBody = String(item.payload_json);
      const signature = await signWebhookPayload(ep.signing_secret, now, rawBody);

      let httpStatus: number | null = null;
      let errMsg: string | null = null;
      let ok = false;
      try {
        const resp = await fetchFn(ep.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-joebank-signature": signature,
            "x-joebank-event": String(item.event_kind),
            "x-joebank-delivery-id": String(item.id),
          },
          body: rawBody,
          signal: AbortSignal.timeout(config.webhookTimeoutMs),
        });
        httpStatus = resp.status;
        ok = resp.ok;
        if (!ok) errMsg = `HTTP ${resp.status}`;
      } catch (err) {
        errMsg = err instanceof Error ? err.message.slice(0, 200) : "Network error";
      }

      if (ok) {
        delivered++;
        await e.DB.prepare(
          "UPDATE gateway_webhook_deliveries SET status = 'delivered', attempts = ?, last_http_status = ?, last_error = NULL, delivered_at = ? WHERE id = ?",
        )
          .bind(attempts, httpStatus, now, String(item.id))
          .run();
        return { state: "complete" };
      }

      const exhausted = attempts >= maxAttempts;
      const backoffIdx = Math.min(attempts - 1, config.webhookBackoffSeconds.length - 1);
      const nextAttempt = now + (config.webhookBackoffSeconds[backoffIdx] ?? 3600);
      await e.DB.prepare(
        "UPDATE gateway_webhook_deliveries SET status = ?, attempts = ?, last_http_status = ?, last_error = ?, next_attempt_at = ? WHERE id = ?",
      )
        .bind(exhausted ? "dead_letter" : "failed", attempts, httpStatus, errMsg, nextAttempt, String(item.id))
        .run();
      return { state: exhausted ? "complete" : "pending" };
    });
  }
  return delivered;
}

export async function listWebhookDeliveries(e: Env, auth: CoreAuthContext, companyId: string, limit = 50) {
  requireScope(auth, "gateway:webhooks:manage");
  await requireOwnerAccess(e, auth, "company", companyId);
  const rows = await e.DB.prepare(
    "SELECT id, endpoint_id, event_id, event_kind, status, attempts, max_attempts, next_attempt_at, last_http_status, last_error, delivered_at, created_at FROM gateway_webhook_deliveries WHERE company_id = ? ORDER BY created_at DESC LIMIT ?",
  )
    .bind(companyId, Math.min(Math.max(limit, 1), 100))
    .all<Record<string, unknown>>();
  return rows.results.map((r) => ({
    id: r.id,
    endpointId: r.endpoint_id,
    eventId: r.event_id,
    eventKind: r.event_kind,
    status: r.status,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    nextAttemptAt: r.next_attempt_at,
    lastHttpStatus: r.last_http_status,
    lastError: r.last_error,
    deliveredAt: r.delivered_at,
    createdAt: r.created_at,
  }));
}

export async function replayWebhookDelivery(e: Env, auth: CoreAuthContext, deliveryId: string, now = seconds()) {
  requireScope(auth, "gateway:webhooks:manage");
  const row = await e.DB.prepare("SELECT id, company_id FROM gateway_webhook_deliveries WHERE id = ?")
    .bind(deliveryId)
    .first<{ id: string; company_id: string }>();
  if (!row) throw new ApiError(404, "NOT_FOUND", "Webhook delivery not found.");
  await requireOwnerAccess(e, auth, "company", row.company_id);
  await e.DB.prepare(
    "UPDATE gateway_webhook_deliveries SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL WHERE id = ?",
  )
    .bind(now, deliveryId)
    .run();
  return { id: deliveryId, status: "pending", nextAttemptAt: now };
}
