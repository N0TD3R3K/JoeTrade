import type { Env } from "../env";
import { ApiError } from "../http";
import { seconds } from "../../../shared/economy/runtime";

export interface TransactionConfig {
  defaultSettlementDelaySeconds: number;
  internalTransferInstant: boolean;
  refundSettlementDelaySeconds: number;
  allowInstantMode: boolean;
  allowSenderCancelBeforeClearing: boolean;
  senderCancelWindowSeconds: number;
  allowP2pRefunds: boolean;
  allowPartialRefunds: boolean;
  refundWindowSeconds: number;
  refundInsufficientFundsMode: "reject" | "commitment";
  overdraftLimitCents: number;
  transferFeeBps: number;
  transferFeeFlatCents: number;
  instantFeeFlatCents: number;
  maxAccountsPerMember: number;
  maxAccountsPerCompany: number;
  restrictionsApplyOwnerWide: boolean;
  clearingBatchSize: number;
  companyWireAutoConfirmEnabled: boolean;
  companyWireAutoConfirmSeconds: number;
  updatedAt: number;
  updatedBy: string | null;
}

type ConfigRow = {
  default_settlement_delay_seconds: number;
  internal_transfer_instant: number;
  refund_settlement_delay_seconds: number;
  allow_instant_mode: number;
  allow_sender_cancel_before_clearing: number;
  sender_cancel_window_seconds: number;
  allow_p2p_refunds: number;
  allow_partial_refunds: number;
  refund_window_seconds: number;
  refund_insufficient_funds_mode: "reject" | "commitment";
  overdraft_limit_cents: number;
  transfer_fee_bps: number;
  transfer_fee_flat_cents: number;
  instant_fee_flat_cents: number;
  max_accounts_per_member: number;
  max_accounts_per_company: number;
  restrictions_apply_owner_wide: number;
  clearing_batch_size: number;
  company_wire_auto_confirm_enabled: number;
  company_wire_auto_confirm_seconds: number;
  updated_at: number;
  updated_by: string | null;
};

export async function transactionCoreInstalled(e: Env): Promise<boolean> {
  return Boolean(
    await e.DB.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bank_account_registry'",
    ).first(),
  );
}

function mapConfig(r: ConfigRow): TransactionConfig {
  return {
    defaultSettlementDelaySeconds: r.default_settlement_delay_seconds,
    internalTransferInstant: r.internal_transfer_instant === 1,
    refundSettlementDelaySeconds: r.refund_settlement_delay_seconds,
    allowInstantMode: r.allow_instant_mode === 1,
    allowSenderCancelBeforeClearing: r.allow_sender_cancel_before_clearing === 1,
    senderCancelWindowSeconds: r.sender_cancel_window_seconds,
    allowP2pRefunds: r.allow_p2p_refunds === 1,
    allowPartialRefunds: r.allow_partial_refunds === 1,
    refundWindowSeconds: r.refund_window_seconds,
    refundInsufficientFundsMode: r.refund_insufficient_funds_mode,
    overdraftLimitCents: r.overdraft_limit_cents,
    transferFeeBps: r.transfer_fee_bps,
    transferFeeFlatCents: r.transfer_fee_flat_cents,
    instantFeeFlatCents: r.instant_fee_flat_cents,
    maxAccountsPerMember: r.max_accounts_per_member,
    maxAccountsPerCompany: r.max_accounts_per_company,
    restrictionsApplyOwnerWide: r.restrictions_apply_owner_wide === 1,
    clearingBatchSize: r.clearing_batch_size,
    companyWireAutoConfirmEnabled: r.company_wire_auto_confirm_enabled === 1,
    companyWireAutoConfirmSeconds: r.company_wire_auto_confirm_seconds,
    updatedAt: r.updated_at,
    updatedBy: r.updated_by,
  };
}

export async function getTransactionConfig(e: Env): Promise<TransactionConfig> {
  const row = await e.DB.prepare(
    "SELECT * FROM transaction_system_config WHERE singleton = 1",
  ).first<ConfigRow>();
  if (!row) {
    throw new ApiError(
      503,
      "CORE_MIGRATION_REQUIRED",
      "Transaction system configuration is unavailable.",
    );
  }
  return mapConfig(row);
}

function assertInt(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) {
    throw new ApiError(400, "INVALID_CONFIG", `Provide a valid integer for ${name} (${min}..${max}).`);
  }
  return v;
}

function assertBool(v: unknown, name: string): number {
  if (typeof v !== "boolean") {
    throw new ApiError(400, "INVALID_CONFIG", `Provide a boolean for ${name}.`);
  }
  return v ? 1 : 0;
}

export async function updateTransactionConfig(
  e: Env,
  actorId: string,
  patch: Record<string, unknown>,
  now = seconds(),
): Promise<TransactionConfig> {
  const sets: string[] = [];
  const params: (string | number | null)[] = [];

  const intFields: Record<string, [string, number, number]> = {
    defaultSettlementDelaySeconds: ["default_settlement_delay_seconds", 0, 2592000],
    refundSettlementDelaySeconds: ["refund_settlement_delay_seconds", 0, 2592000],
    senderCancelWindowSeconds: ["sender_cancel_window_seconds", 0, 2592000],
    refundWindowSeconds: ["refund_window_seconds", 0, 315360000],
    overdraftLimitCents: ["overdraft_limit_cents", 0, 1_000_000_000],
    transferFeeBps: ["transfer_fee_bps", 0, 1000],
    transferFeeFlatCents: ["transfer_fee_flat_cents", 0, 1_000_000],
    instantFeeFlatCents: ["instant_fee_flat_cents", 0, 1_000_000],
    maxAccountsPerMember: ["max_accounts_per_member", 1, 100],
    maxAccountsPerCompany: ["max_accounts_per_company", 1, 200],
    clearingBatchSize: ["clearing_batch_size", 1, 200],
    companyWireAutoConfirmSeconds: ["company_wire_auto_confirm_seconds", 0, 2592000],
  };

  const boolFields: Record<string, string> = {
    internalTransferInstant: "internal_transfer_instant",
    allowInstantMode: "allow_instant_mode",
    allowSenderCancelBeforeClearing: "allow_sender_cancel_before_clearing",
    allowP2pRefunds: "allow_p2p_refunds",
    allowPartialRefunds: "allow_partial_refunds",
    restrictionsApplyOwnerWide: "restrictions_apply_owner_wide",
    companyWireAutoConfirmEnabled: "company_wire_auto_confirm_enabled",
  };

  for (const [key, value] of Object.entries(patch)) {
    if (key in intFields) {
      const [col, min, max] = intFields[key];
      sets.push(`${col} = ?`);
      params.push(assertInt(value, key, min, max));
    } else if (key in boolFields) {
      sets.push(`${boolFields[key]} = ?`);
      params.push(assertBool(value, key));
    } else if (key === "refundInsufficientFundsMode") {
      if (value !== "reject" && value !== "commitment") {
        throw new ApiError(400, "INVALID_CONFIG", "refundInsufficientFundsMode must be 'reject' or 'commitment'.");
      }
      sets.push("refund_insufficient_funds_mode = ?");
      params.push(value);
    } else {
      throw new ApiError(400, "INVALID_CONFIG", `Unknown configuration field: ${key}.`);
    }
  }

  if (!sets.length) {
    return getTransactionConfig(e);
  }

  sets.push("updated_at = ?", "updated_by = ?");
  params.push(now, actorId);

  const auditId = `core:config:${crypto.randomUUID()}`;
  await e.DB.batch([
    e.DB.prepare(
      `UPDATE transaction_system_config SET ${sets.join(", ")} WHERE singleton = 1`,
    ).bind(...params),
    e.DB.prepare(
      "INSERT INTO audit_log (id, actor_id, action, target_id, details_json, created_at) VALUES (?, ?, 'core.config.updated', 'transaction_system_config', ?, ?)",
    ).bind(auditId, actorId, JSON.stringify(patch), now),
  ]);

  return getTransactionConfig(e);
}

export async function nextSequenceNumber(
  e: Env,
  prefix: "JBP" | "JBC" | "JBB" | "JBT" | "JBI",
): Promise<string> {
  const row = await e.DB.prepare(
    "UPDATE bank_number_sequences SET next_value = next_value + 1 WHERE prefix = ? RETURNING next_value - 1 AS seq",
  )
    .bind(prefix)
    .first<{ seq: number }>();
  if (!row) {
    throw new ApiError(500, "SEQUENCE_UNAVAILABLE", `Sequence ${prefix} is unavailable.`);
  }
  return `${prefix}-${String(row.seq).padStart(10, "0")}`;
}
