import type { Env } from "../env";
import { ApiError } from "../http";
import { seconds } from "../../../shared/economy/runtime";

export interface GatewayConfig {
  defaultSessionTtlSeconds: number;
  minSessionTtlSeconds: number;
  maxSessionTtlSeconds: number;
  manualCaptureMaxSeconds: number;
  dunningScheduleSeconds: number[];
  dunningExhaustedAction: "paused" | "cancelled";
  webhookMaxAttempts: number;
  webhookTimeoutMs: number;
  webhookBackoffSeconds: number[];
  allowManualCapture: boolean;
  allowEmbeddedCheckout: boolean;
  allowUsageMandates: boolean;
  updatedAt: number;
  updatedBy: string | null;
}

type ConfigRow = {
  default_session_ttl_seconds: number;
  min_session_ttl_seconds: number;
  max_session_ttl_seconds: number;
  manual_capture_max_seconds: number;
  dunning_schedule_json: string;
  dunning_exhausted_action: "paused" | "cancelled";
  webhook_max_attempts: number;
  webhook_timeout_ms: number;
  webhook_backoff_json: string;
  allow_manual_capture: number;
  allow_embedded_checkout: number;
  allow_usage_mandates: number;
  updated_at: number;
  updated_by: string | null;
};

export async function gatewayInstalled(e: Env): Promise<boolean> {
  return Boolean(
    await e.DB.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gateway_config'",
    ).first(),
  );
}

function mapConfig(r: ConfigRow): GatewayConfig {
  return {
    defaultSessionTtlSeconds: r.default_session_ttl_seconds,
    minSessionTtlSeconds: r.min_session_ttl_seconds,
    maxSessionTtlSeconds: r.max_session_ttl_seconds,
    manualCaptureMaxSeconds: r.manual_capture_max_seconds,
    dunningScheduleSeconds: JSON.parse(r.dunning_schedule_json) as number[],
    dunningExhaustedAction: r.dunning_exhausted_action,
    webhookMaxAttempts: r.webhook_max_attempts,
    webhookTimeoutMs: r.webhook_timeout_ms,
    webhookBackoffSeconds: JSON.parse(r.webhook_backoff_json) as number[],
    allowManualCapture: r.allow_manual_capture === 1,
    allowEmbeddedCheckout: r.allow_embedded_checkout === 1,
    allowUsageMandates: r.allow_usage_mandates === 1,
    updatedAt: r.updated_at,
    updatedBy: r.updated_by,
  };
}

export async function getGatewayConfig(e: Env): Promise<GatewayConfig> {
  const row = await e.DB.prepare(
    "SELECT * FROM gateway_config WHERE singleton = 1",
  ).first<ConfigRow>();
  if (!row) {
    throw new ApiError(503, "GATEWAY_MIGRATION_REQUIRED", "Payment gateway configuration is unavailable.");
  }
  return mapConfig(row);
}

export async function updateGatewayConfig(
  e: Env,
  actorId: string,
  patch: Record<string, unknown>,
  now = seconds(),
): Promise<GatewayConfig> {
  const sets: string[] = [];
  const params: (string | number | null)[] = [];

  const intFields: Record<string, [string, number, number]> = {
    defaultSessionTtlSeconds: ["default_session_ttl_seconds", 300, 86400],
    minSessionTtlSeconds: ["min_session_ttl_seconds", 60, 86400],
    maxSessionTtlSeconds: ["max_session_ttl_seconds", 300, 604800],
    manualCaptureMaxSeconds: ["manual_capture_max_seconds", 3600, 2592000],
    webhookMaxAttempts: ["webhook_max_attempts", 1, 20],
    webhookTimeoutMs: ["webhook_timeout_ms", 1000, 15000],
  };
  const boolFields: Record<string, string> = {
    allowManualCapture: "allow_manual_capture",
    allowEmbeddedCheckout: "allow_embedded_checkout",
    allowUsageMandates: "allow_usage_mandates",
  };

  for (const [key, value] of Object.entries(patch)) {
    if (key in intFields) {
      const [col, min, max] = intFields[key];
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
        throw new ApiError(400, "INVALID_CONFIG", `Invalid ${key} (expected integer ${min}..${max}).`);
      }
      sets.push(`${col} = ?`);
      params.push(value);
    } else if (key in boolFields) {
      if (typeof value !== "boolean") {
        throw new ApiError(400, "INVALID_CONFIG", `Invalid ${key} (expected boolean).`);
      }
      sets.push(`${boolFields[key]} = ?`);
      params.push(value ? 1 : 0);
    } else if (key === "dunningExhaustedAction") {
      if (value !== "paused" && value !== "cancelled") {
        throw new ApiError(400, "INVALID_CONFIG", "dunningExhaustedAction must be 'paused' or 'cancelled'.");
      }
      sets.push("dunning_exhausted_action = ?");
      params.push(value);
    } else if (key === "dunningScheduleSeconds" || key === "webhookBackoffSeconds") {
      if (!Array.isArray(value) || value.length === 0 || value.some((v) => typeof v !== "number" || !Number.isSafeInteger(v) || v < 1)) {
        throw new ApiError(400, "INVALID_CONFIG", `${key} must be a non-empty array of positive integers.`);
      }
      sets.push(key === "dunningScheduleSeconds" ? "dunning_schedule_json = ?" : "webhook_backoff_json = ?");
      params.push(JSON.stringify(value));
    } else {
      throw new ApiError(400, "INVALID_CONFIG", `Unknown gateway config field: ${key}.`);
    }
  }

  if (!sets.length) return getGatewayConfig(e);
  sets.push("updated_at = ?", "updated_by = ?");
  params.push(now, actorId);

  await e.DB.batch([
    e.DB.prepare(`UPDATE gateway_config SET ${sets.join(", ")} WHERE singleton = 1`).bind(...params),
    e.DB.prepare(
      "INSERT INTO audit_log (id, actor_id, action, target_id, details_json, created_at) VALUES (?, ?, 'gateway.config.updated', 'gateway_config', ?, ?)",
    ).bind(`gw:cfg:${crypto.randomUUID()}`, actorId, JSON.stringify(patch), now),
  ]);

  return getGatewayConfig(e);
}

export async function nextGatewayNumber(e: Env, prefix: "JBM" | "JBS"): Promise<string> {
  const row = await e.DB.prepare(
    "UPDATE gateway_number_sequences SET next_value = next_value + 1 WHERE prefix = ? RETURNING next_value - 1 AS seq",
  )
    .bind(prefix)
    .first<{ seq: number }>();
  if (!row) {
    throw new ApiError(500, "SEQUENCE_UNAVAILABLE", `Gateway sequence ${prefix} is unavailable.`);
  }
  return `${prefix}-${String(row.seq).padStart(10, "0")}`;
}
