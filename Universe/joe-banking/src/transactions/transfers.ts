import type { Env } from "../env";
import { ApiError, amountField, sha256, textField } from "../http";
import { calendar, seconds } from "../../../shared/economy/runtime";
import { dueItems, attemptJob } from "../economy/jobs";
import { getTransactionConfig, nextSequenceNumber } from "./config";
import { getAccountById, getAccountByNumber, type RegisteredAccountRow } from "./accounts";
import {
  canAccessAccount,
  requireAccountAccess,
  requireScope,
  type CoreAuthContext,
} from "./service-auth";

export interface TransferRow {
  id: string;
  transaction_number: string;
  source_account_id: string;
  destination_account_id: string;
  source_account_number?: string;
  destination_account_number?: string;
  amount_cents: number;
  fee_cents: number;
  currency: string;
  category: string;
  memo: string;
  external_reference: string;
  metadata_json: string;
  initiator_type: string;
  initiator_id: string;
  settlement_mode: "instant" | "standard" | "scheduled";
  settle_at: number;
  status: "pending" | "clearing" | "settled" | "failed" | "cancelled" | "partially_refunded" | "reversed";
  failure_reason: string | null;
  hold_id: string | null;
  ledger_transaction_id: string | null;
  parent_transfer_id: string | null;
  bill_id: string | null;
  created_at: number;
  clearing_at: number | null;
  settled_at: number | null;
  resolved_at: number | null;
}

export function formatTransfer(r: TransferRow) {
  return {
    id: r.id,
    transactionNumber: r.transaction_number,
    sourceAccountId: r.source_account_id,
    sourceAccountNumber: r.source_account_number ?? null,
    destinationAccountId: r.destination_account_id,
    destinationAccountNumber: r.destination_account_number ?? null,
    amountCents: r.amount_cents,
    feeCents: r.fee_cents,
    currency: r.currency,
    category: r.category,
    memo: r.memo,
    externalReference: r.external_reference,
    metadata: JSON.parse(r.metadata_json || "{}"),
    initiatorType: r.initiator_type,
    initiatorId: r.initiator_id,
    settlementMode: r.settlement_mode,
    settleAt: r.settle_at,
    status: r.status,
    failureReason: r.failure_reason,
    holdId: r.hold_id,
    ledgerTransactionId: r.ledger_transaction_id,
    parentTransferId: r.parent_transfer_id,
    billId: r.bill_id,
    createdAt: r.created_at,
    clearingAt: r.clearing_at,
    settledAt: r.settled_at,
    resolvedAt: r.resolved_at,
  };
}

async function outboxStmt(
  e: Env,
  sourceOpId: string,
  kind: string,
  payload: Record<string, unknown>,
  now: number,
) {
  const value = JSON.stringify(payload);
  const hash = await sha256(value);
  return e.DB.prepare(
    "INSERT OR IGNORE INTO economy_outbox (event_id, source_operation_id, kind, payload_json, payload_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(`${sourceOpId}:${kind}`, sourceOpId, kind, value, hash, now);
}

function normalizeMetadata(raw: unknown): string {
  if (raw === undefined || raw === null) return "{}";
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ApiError(400, "INVALID_FIELD", "metadata must be a JSON object.");
  }
  const encoded = JSON.stringify(raw);
  if (encoded.length > 4096) {
    throw new ApiError(400, "INVALID_FIELD", "metadata must be at most 4096 bytes.");
  }
  return encoded;
}

const TRANSFER_CATEGORIES = new Set([
  "transfer",
  "payment",
  "bill_payment",
  "payroll",
  "internal_transfer",
]);

function mapDbError(error: unknown): never {
  const msg = String(error);
  if (msg.includes("FINANCIAL_RESTRICTION")) {
    throw new ApiError(423, "ACTION_RESTRICTED", "A cash restriction blocks this transfer.");
  }
  if (msg.includes("ACCOUNT_CLOSED")) {
    throw new ApiError(409, "ACCOUNT_CLOSED", "One of the accounts is closed.");
  }
  if (msg.includes("ACCOUNT_FROZEN")) {
    throw new ApiError(409, "ACCOUNT_FROZEN", "The source account is frozen.");
  }
  if (msg.includes("CREDENTIAL_BUDGET_EXCEEDED")) {
    throw new ApiError(403, "CREDENTIAL_BUDGET_EXCEEDED", "Transfer exceeds this service credential's per-transaction or daily budget.");
  }
  if (msg.includes("REFUND_EXCEEDS_ORIGINAL")) {
    throw new ApiError(409, "REFUND_EXCEEDS_ORIGINAL", "Refund exceeds the remaining refundable amount.");
  }
  if (msg.includes("INSUFFICIENT_FUNDS") || msg.includes("INSUFFICIENT_ECONOMY_FUNDS") || msg.includes("INSUFFICIENT_UNCOMMITTED_FUNDS")) {
    throw new ApiError(409, "INSUFFICIENT_FUNDS", "Available balance does not cover this transfer and fees.");
  }
  throw error;
}

export async function loadTransferWithNumbers(
  e: Env,
  whereSql: string,
  ...params: (string | number | null)[]
): Promise<TransferRow | null> {
  return e.DB.prepare(
    `SELECT t.*, s.account_number AS source_account_number, d.account_number AS destination_account_number
     FROM bank_transfers t
     JOIN bank_account_registry s ON s.account_id = t.source_account_id
     JOIN bank_account_registry d ON d.account_id = t.destination_account_id
     WHERE ${whereSql}`,
  )
    .bind(...params)
    .first<TransferRow>();
}

export async function getTransferByNumber(
  e: Env,
  auth: CoreAuthContext,
  txNumber: string,
) {
  requireScope(auth, "core:transfers:read");
  const row = await loadTransferWithNumbers(e, "t.transaction_number = ?", txNumber.trim().toUpperCase());
  if (!row) {
    throw new ApiError(404, "TRANSFER_NOT_FOUND", "Transaction not found.");
  }
  const source = await getAccountById(e, row.source_account_id);
  const dest = await getAccountById(e, row.destination_account_id);
  const allowed =
    auth.isAdmin ||
    (source && (await canAccessAccount(e, auth, source))) ||
    (dest && (await canAccessAccount(e, auth, dest)));
  if (!allowed) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to this transaction.");
  }
  return formatTransfer(row);
}

export async function listTransfers(
  e: Env,
  auth: CoreAuthContext,
  query: {
    accountNumber?: string | null;
    status?: string | null;
    direction?: string | null;
    limit?: number;
  },
) {
  requireScope(auth, "core:transfers:read");
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const where: string[] = ["1 = 1"];
  const params: (string | number | null)[] = [];

  if (query.accountNumber) {
    const acct = await getAccountByNumber(e, query.accountNumber);
    if (!acct) throw new ApiError(404, "ACCOUNT_NOT_FOUND", "Account not found.");
    await requireAccountAccess(e, auth, acct);
    if (query.direction === "outbound") {
      where.push("t.source_account_id = ?");
      params.push(acct.account_id);
    } else if (query.direction === "inbound") {
      where.push("t.destination_account_id = ?");
      params.push(acct.account_id);
    } else {
      where.push("(t.source_account_id = ? OR t.destination_account_id = ?)");
      params.push(acct.account_id, acct.account_id);
    }
  } else if (auth.ownerScope) {
    where.push(
      `(s.owner_type = ? AND s.owner_id = ?) OR (d.owner_type = ? AND d.owner_id = ?)`,
    );
    params.push(
      auth.ownerScope.ownerType,
      auth.ownerScope.ownerId,
      auth.ownerScope.ownerType,
      auth.ownerScope.ownerId,
    );
  } else if (!auth.isAdmin && auth.actorCustomerId) {
    where.push(
      `((s.owner_type = 'member' AND s.owner_id = ?) OR (d.owner_type = 'member' AND d.owner_id = ?)
        OR (s.owner_type = 'company' AND s.owner_id IN (SELECT company_id FROM economy_company_roles WHERE customer_id = ?))
        OR (d.owner_type = 'company' AND d.owner_id IN (SELECT company_id FROM economy_company_roles WHERE customer_id = ?)))`,
    );
    params.push(auth.actorCustomerId, auth.actorCustomerId, auth.actorCustomerId, auth.actorCustomerId);
  }

  if (query.status) {
    where.push("t.status = ?");
    params.push(query.status);
  }

  params.push(limit);
  const res = await e.DB.prepare(
    `SELECT t.*, s.account_number AS source_account_number, d.account_number AS destination_account_number
     FROM bank_transfers t
     JOIN bank_account_registry s ON s.account_id = t.source_account_id
     JOIN bank_account_registry d ON d.account_id = t.destination_account_id
     WHERE ${where.join(" AND ")}
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT ?`,
  )
    .bind(...params)
    .all<TransferRow>();

  return res.results.map(formatTransfer);
}

export interface CreateTransferInput {
  sourceAccountNumber: string;
  destinationAccountNumber: string;
  amountCents: number;
  category?: string;
  memo?: string;
  externalReference?: string;
  metadata?: unknown;
  settlementMode?: "instant" | "standard" | "scheduled";
  settleAt?: number;
  billId?: string | null;
}

export async function createTransfer(
  e: Env,
  auth: CoreAuthContext,
  input: CreateTransferInput,
  idempotencyKey: string,
  now = seconds(),
) {
  requireScope(auth, "core:transfers:write");
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
    throw new ApiError(400, "IDEMPOTENCY_REQUIRED", "Provide a valid Idempotency-Key (8..128 alphanumeric, _ or -).");
  }

  // Idempotency replay check
  const existing = await loadTransferWithNumbers(
    e,
    "t.initiator_type = ? AND t.initiator_id = ? AND t.idempotency_key = ?",
    auth.initiatorType,
    auth.initiatorId,
    idempotencyKey,
  );
  if (existing) {
    return { transfer: formatTransfer(existing), replayed: true };
  }

  const source = await getAccountByNumber(e, textField(input.sourceAccountNumber, "sourceAccountNumber", 32));
  if (!source) throw new ApiError(404, "SOURCE_ACCOUNT_NOT_FOUND", "Source account not found.");
  await requireAccountAccess(e, auth, source);
  if (source.status !== "active") {
    throw new ApiError(409, source.status === "closed" ? "ACCOUNT_CLOSED" : "ACCOUNT_FROZEN", `Source account is ${source.status}.`);
  }

  const dest = await getAccountByNumber(e, textField(input.destinationAccountNumber, "destinationAccountNumber", 32));
  if (!dest) throw new ApiError(404, "DESTINATION_ACCOUNT_NOT_FOUND", "Destination account not found.");
  if (dest.status === "closed") {
    throw new ApiError(409, "ACCOUNT_CLOSED", "Destination account is closed.");
  }
  if (source.account_id === dest.account_id) {
    throw new ApiError(400, "SELF_TRANSFER", "Source and destination accounts must differ.");
  }

  const amountCents = amountField(input.amountCents);
  const memo = textField(input.memo ?? "", "memo", 500, false);
  const externalReference = textField(input.externalReference ?? "", "externalReference", 180, false);
  const metadataJson = normalizeMetadata(input.metadata);
  const isInternal = source.owner_type === dest.owner_type && source.owner_id === dest.owner_id;
  const category = input.category
    ? String(input.category)
    : isInternal
      ? "internal_transfer"
      : input.billId
        ? "bill_payment"
        : "transfer";
  if (!TRANSFER_CATEGORIES.has(category)) {
    throw new ApiError(400, "INVALID_FIELD", `Unsupported transfer category: ${category}.`);
  }

  const config = await getTransactionConfig(e);
  let settlementMode: "instant" | "standard" | "scheduled" = "standard";
  let settleAt = now + config.defaultSettlementDelaySeconds;

  if (input.settlementMode === "instant") {
    if (!config.allowInstantMode && !(isInternal && config.internalTransferInstant)) {
      throw new ApiError(403, "INSTANT_DISABLED", "Instant settlement is currently disabled by bank policy.");
    }
    settlementMode = "instant";
    settleAt = now;
  } else if (input.settlementMode === "scheduled") {
    if (typeof input.settleAt !== "number" || !Number.isSafeInteger(input.settleAt) || input.settleAt <= now) {
      throw new ApiError(400, "INVALID_FIELD", "scheduled transfers require a future settleAt timestamp.");
    }
    settlementMode = "scheduled";
    settleAt = input.settleAt;
  } else if (isInternal && config.internalTransferInstant) {
    settlementMode = "instant";
    settleAt = now;
  } else if (source.owner_type === "company") {
    if (config.companyWireAutoConfirmEnabled && config.companyWireAutoConfirmSeconds === 0) {
      settlementMode = "instant";
      settleAt = now;
    } else {
      settlementMode = "standard";
      settleAt = now + config.companyWireAutoConfirmSeconds;
    }
  } else if (config.defaultSettlementDelaySeconds === 0) {
    settlementMode = "instant";
    settleAt = now;
  }

  // Configurable fees (routed to economy-reserve if present)
  let feeCents = 0;
  if (!isInternal) {
    const pctFee = Math.floor((amountCents * config.transferFeeBps) / 10_000);
    feeCents = pctFee + config.transferFeeFlatCents + (settlementMode === "instant" ? config.instantFeeFlatCents : 0);
  }
  if (feeCents > 0) {
    const reserve = await e.DB.prepare("SELECT 1 FROM bank_accounts WHERE id = 'economy-reserve'").first();
    if (!reserve) {
      throw new ApiError(503, "RESERVE_REQUIRED", "Transfer fees require an initialized bank reserve account.");
    }
  }

  const totalDebit = amountCents + feeCents;
  if (source.available_cents + config.overdraftLimitCents < totalDebit) {
    throw new ApiError(409, "INSUFFICIENT_FUNDS", "Available balance does not cover this transfer and fees.");
  }

  const transferId = `tx_${crypto.randomUUID().replaceAll("-", "")}`;
  const txNumber = await nextSequenceNumber(e, "JBT");
  const stmts: D1PreparedStatement[] = [];

  if (settlementMode === "instant") {
    const ledgerId = `core:${transferId}`;
    const ledgerType = category === "bill_payment" ? "core_bill_payment" : "core_transfer";
    stmts.push(
      e.DB.prepare(
        "INSERT INTO ledger_transactions (id, transaction_type, business_reference, description, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(ledgerId, ledgerType, txNumber, memo || `${category} ${txNumber}`, auth.initiatorId, now),
      e.DB.prepare(
        "INSERT INTO ledger_lines (id, transaction_id, account_id, amount_cents) VALUES (?, ?, ?, ?)",
      ).bind(`${ledgerId}:debit`, ledgerId, source.account_id, -totalDebit),
      e.DB.prepare(
        "INSERT INTO ledger_lines (id, transaction_id, account_id, amount_cents) VALUES (?, ?, ?, ?)",
      ).bind(`${ledgerId}:credit`, ledgerId, dest.account_id, amountCents),
    );
    if (feeCents > 0) {
      stmts.push(
        e.DB.prepare(
          "INSERT INTO ledger_lines (id, transaction_id, account_id, amount_cents) VALUES (?, ?, 'economy-reserve', ?)",
        ).bind(`${ledgerId}:fee`, ledgerId, feeCents),
      );
    }
    stmts.push(
      e.DB.prepare("UPDATE ledger_transactions SET state = 'posted' WHERE id = ?").bind(ledgerId),
      e.DB.prepare(
        `INSERT INTO bank_transfers
          (id, transaction_number, source_account_id, destination_account_id, amount_cents, fee_cents, category, memo, external_reference, metadata_json, initiator_type, initiator_id, settlement_mode, settle_at, status, hold_id, ledger_transaction_id, bill_id, idempotency_key, created_at, clearing_at, settled_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'instant', ?, 'settled', NULL, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        transferId,
        txNumber,
        source.account_id,
        dest.account_id,
        amountCents,
        feeCents,
        category,
        memo,
        externalReference,
        metadataJson,
        auth.initiatorType,
        auth.initiatorId,
        now,
        ledgerId,
        input.billId ?? null,
        idempotencyKey,
        now,
        now,
        now,
        now,
      ),
    );
    if (input.billId) {
      stmts.push(
        e.DB.prepare(
          "UPDATE bank_bills SET status = 'paid', payment_transfer_id = ?, paid_at = ? WHERE id = ?",
        ).bind(transferId, now, input.billId),
      );
    }
    stmts.push(
      await outboxStmt(
        e,
        transferId,
        "transfer.settled",
        {
          transferId,
          transactionNumber: txNumber,
          sourceAccountNumber: source.account_number,
          destinationAccountNumber: dest.account_number,
          amountCents,
          feeCents,
          category,
          billId: input.billId ?? null,
        },
        now,
      ),
    );
  } else {
    const holdId = `hold_${crypto.randomUUID().replaceAll("-", "")}`;
    stmts.push(
      e.DB.prepare(
        "INSERT INTO transfer_holds (id, account_id, transfer_id, amount_cents, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)",
      ).bind(holdId, source.account_id, transferId, totalDebit, now),
      e.DB.prepare(
        `INSERT INTO bank_transfers
          (id, transaction_number, source_account_id, destination_account_id, amount_cents, fee_cents, category, memo, external_reference, metadata_json, initiator_type, initiator_id, settlement_mode, settle_at, status, hold_id, ledger_transaction_id, bill_id, idempotency_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, ?, ?, ?)`,
      ).bind(
        transferId,
        txNumber,
        source.account_id,
        dest.account_id,
        amountCents,
        feeCents,
        category,
        memo,
        externalReference,
        metadataJson,
        auth.initiatorType,
        auth.initiatorId,
        settlementMode,
        settleAt,
        holdId,
        input.billId ?? null,
        idempotencyKey,
        now,
      ),
    );
    if (input.billId) {
      stmts.push(
        e.DB.prepare(
          "UPDATE bank_bills SET status = 'payment_pending', payment_transfer_id = ? WHERE id = ?",
        ).bind(transferId, input.billId),
      );
    }
    stmts.push(
      await outboxStmt(
        e,
        transferId,
        "transfer.pending",
        {
          transferId,
          transactionNumber: txNumber,
          sourceAccountNumber: source.account_number,
          destinationAccountNumber: dest.account_number,
          amountCents,
          feeCents,
          settleAt,
          category,
          billId: input.billId ?? null,
        },
        now,
      ),
    );
  }

  if (auth.credentialId) {
    stmts.push(
      e.DB.prepare(
        "INSERT INTO bank_service_credential_spending (id, credential_id, amount_cents, day_key, occurred_at, transfer_id) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(
        `csp_${crypto.randomUUID().replaceAll("-", "")}`,
        auth.credentialId,
        totalDebit,
        calendar(now).dateKey,
        now,
        transferId,
      ),
    );
  }

  stmts.push(
    e.DB.prepare(
      "INSERT INTO audit_log (id, actor_id, action, target_id, details_json, created_at) VALUES (?, ?, 'core.transfer.created', ?, ?, ?)",
    ).bind(
      `${transferId}:created`,
      auth.initiatorId,
      txNumber,
      JSON.stringify({ amountCents, feeCents, settlementMode, settleAt }),
      now,
    ),
  );

  try {
    await e.DB.batch(stmts);
  } catch (error) {
    const concurrent = await loadTransferWithNumbers(
      e,
      "t.initiator_type = ? AND t.initiator_id = ? AND t.idempotency_key = ?",
      auth.initiatorType,
      auth.initiatorId,
      idempotencyKey,
    );
    if (concurrent) return { transfer: formatTransfer(concurrent), replayed: true };
    mapDbError(error);
  }

  const created = await loadTransferWithNumbers(e, "t.id = ?", transferId);
  return { transfer: formatTransfer(created!), replayed: false };
}

export async function cancelTransfer(
  e: Env,
  auth: CoreAuthContext,
  txNumber: string,
  reason = "",
  now = seconds(),
) {
  requireScope(auth, "core:transfers:write");
  const row = await loadTransferWithNumbers(e, "t.transaction_number = ?", txNumber.trim().toUpperCase());
  if (!row) throw new ApiError(404, "TRANSFER_NOT_FOUND", "Transaction not found.");
  if (row.status !== "pending") {
    throw new ApiError(409, "CANNOT_CANCEL", `Only pending transfers can be cancelled/voided (current status: ${row.status}).`);
  }

  const source = (await getAccountById(e, row.source_account_id))!;
  const dest = (await getAccountById(e, row.destination_account_id))!;
  const isSender = await canAccessAccount(e, auth, source);
  const isReceiver = await canAccessAccount(e, auth, dest);
  const config = await getTransactionConfig(e);

  if (!auth.isAdmin && !isReceiver) {
    if (!isSender) {
      throw new ApiError(403, "FORBIDDEN", "Only the sender, receiver, or admin can cancel this transfer.");
    }
    if (!config.allowSenderCancelBeforeClearing) {
      throw new ApiError(403, "SENDER_CANCEL_DISABLED", "Sender cancellation is disabled by bank policy.");
    }
    if (
      config.senderCancelWindowSeconds > 0 &&
      now > row.created_at + config.senderCancelWindowSeconds
    ) {
      throw new ApiError(409, "CANCEL_WINDOW_EXPIRED", "The sender cancellation window has passed.");
    }
  }

  const stmts: D1PreparedStatement[] = [];
  if (row.hold_id) {
    stmts.push(
      e.DB.prepare(
        "UPDATE transfer_holds SET status = 'released', resolved_at = ? WHERE id = ? AND status = 'active'",
      ).bind(now, row.hold_id),
    );
  }
  stmts.push(
    e.DB.prepare(
      "UPDATE bank_transfers SET status = 'cancelled', failure_reason = ?, resolved_at = ? WHERE id = ? AND status = 'pending'",
    ).bind(reason.slice(0, 300) || (isReceiver ? "Voided by receiver" : "Cancelled by sender"), now, row.id),
  );
  if (row.bill_id) {
    stmts.push(
      e.DB.prepare(
        "UPDATE bank_bills SET status = CASE WHEN due_at < ? THEN 'overdue' ELSE 'open' END, payment_transfer_id = NULL WHERE id = ? AND payment_transfer_id = ?",
      ).bind(now, row.bill_id, row.id),
    );
  }
  stmts.push(
    await outboxStmt(
      e,
      row.id,
      "transfer.cancelled",
      {
        transferId: row.id,
        transactionNumber: row.transaction_number,
        billId: row.bill_id,
        cancelledBy: auth.initiatorId,
        reason: reason.slice(0, 300),
      },
      now,
    ),
    e.DB.prepare(
      "INSERT INTO audit_log (id, actor_id, action, target_id, details_json, created_at) VALUES (?, ?, 'core.transfer.cancelled', ?, ?, ?)",
    ).bind(`${row.id}:cancelled`, auth.initiatorId, row.transaction_number, JSON.stringify({ reason }), now),
  );

  await e.DB.batch(stmts);
  const updated = await loadTransferWithNumbers(e, "t.id = ?", row.id);
  return formatTransfer(updated!);
}

async function failTransferInternal(
  e: Env,
  row: TransferRow,
  reason: string,
  now: number,
) {
  const stmts: D1PreparedStatement[] = [];
  if (row.hold_id) {
    stmts.push(
      e.DB.prepare(
        "UPDATE transfer_holds SET status = 'released', resolved_at = ? WHERE id = ? AND status = 'active'",
      ).bind(now, row.hold_id),
    );
  }
  stmts.push(
    e.DB.prepare(
      "UPDATE bank_transfers SET status = 'failed', failure_reason = ?, resolved_at = ? WHERE id = ? AND status IN ('pending', 'clearing')",
    ).bind(reason.slice(0, 300), now, row.id),
  );
  if (row.bill_id) {
    stmts.push(
      e.DB.prepare(
        "UPDATE bank_bills SET status = CASE WHEN due_at < ? THEN 'overdue' ELSE 'open' END, payment_transfer_id = NULL WHERE id = ? AND payment_transfer_id = ?",
      ).bind(now, row.bill_id, row.id),
    );
  }
  stmts.push(
    await outboxStmt(
      e,
      row.id,
      "transfer.failed",
      { transferId: row.id, transactionNumber: row.transaction_number, reason, billId: row.bill_id },
      now,
    ),
  );
  await e.DB.batch(stmts);
  if (await (await import("../gateway/config")).gatewayInstalled(e)) {
    await (await import("../gateway/checkout")).syncCheckoutOnTransferChange(e, row.id, "failed", now);
  }
}

export async function settleTransfer(
  e: Env,
  txId: string,
  now = seconds(),
) {
  const row = await loadTransferWithNumbers(e, "t.id = ?", txId);
  if (!row) throw new ApiError(404, "TRANSFER_NOT_FOUND", "Transaction not found.");
  if (row.status === "settled" || row.status === "partially_refunded" || row.status === "reversed") {
    return formatTransfer(row);
  }
  if (row.status !== "pending" && row.status !== "clearing") {
    throw new ApiError(409, "TRANSFER_NOT_SETTLEABLE", `Transfer cannot settle from status ${row.status}.`);
  }

  const dest = (await getAccountById(e, row.destination_account_id))!;
  const source = (await getAccountById(e, row.source_account_id))!;
  if (dest.status === "closed") {
    await failTransferInternal(e, row, "Destination account is closed.", now);
    return formatTransfer((await loadTransferWithNumbers(e, "t.id = ?", txId))!);
  }
  if (source.status === "closed") {
    await failTransferInternal(e, row, "Source account is closed.", now);
    return formatTransfer((await loadTransferWithNumbers(e, "t.id = ?", txId))!);
  }

  const totalDebit = row.amount_cents + row.fee_cents;
  const ledgerId = `core:${row.id}`;
  const ledgerType =
    row.category === "refund"
      ? "core_refund"
      : row.category === "bill_payment"
        ? "core_bill_payment"
        : "core_transfer";

  const stmts: D1PreparedStatement[] = [];
  if (row.hold_id) {
    stmts.push(
      e.DB.prepare(
        "UPDATE transfer_holds SET status = 'settled', resolved_at = ? WHERE id = ? AND status = 'active'",
      ).bind(now, row.hold_id),
    );
  }
  stmts.push(
    e.DB.prepare(
      "INSERT INTO ledger_transactions (id, transaction_type, business_reference, description, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(ledgerId, ledgerType, row.transaction_number, row.memo || `${row.category} ${row.transaction_number}`, row.initiator_id, now),
    e.DB.prepare(
      "INSERT INTO ledger_lines (id, transaction_id, account_id, amount_cents) VALUES (?, ?, ?, ?)",
    ).bind(`${ledgerId}:debit`, ledgerId, row.source_account_id, -totalDebit),
    e.DB.prepare(
      "INSERT INTO ledger_lines (id, transaction_id, account_id, amount_cents) VALUES (?, ?, ?, ?)",
    ).bind(`${ledgerId}:credit`, ledgerId, row.destination_account_id, row.amount_cents),
  );
  if (row.fee_cents > 0) {
    stmts.push(
      e.DB.prepare(
        "INSERT INTO ledger_lines (id, transaction_id, account_id, amount_cents) VALUES (?, ?, 'economy-reserve', ?)",
      ).bind(`${ledgerId}:fee`, ledgerId, row.fee_cents),
    );
  }
  stmts.push(
    e.DB.prepare("UPDATE ledger_transactions SET state = 'posted' WHERE id = ?").bind(ledgerId),
    e.DB.prepare(
      "UPDATE bank_transfers SET status = 'settled', ledger_transaction_id = ?, clearing_at = COALESCE(clearing_at, ?), settled_at = ?, resolved_at = ? WHERE id = ? AND status IN ('pending', 'clearing')",
    ).bind(ledgerId, now, now, now, row.id),
  );

  if (row.bill_id) {
    stmts.push(
      e.DB.prepare(
        "UPDATE bank_bills SET status = 'paid', paid_at = ? WHERE id = ? AND payment_transfer_id = ?",
      ).bind(now, row.bill_id, row.id),
    );
    stmts.push(
      await outboxStmt(e, row.id, "bill.paid", { billId: row.bill_id, transferId: row.id, transactionNumber: row.transaction_number }, now),
    );
  }

  if (row.parent_transfer_id) {
    const parent = await e.DB.prepare(
      "SELECT amount_cents FROM bank_transfers WHERE id = ?",
    )
      .bind(row.parent_transfer_id)
      .first<{ amount_cents: number }>();
    const settledBefore = await e.DB.prepare(
      "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM bank_transfers WHERE parent_transfer_id = ? AND status = 'settled' AND id != ?",
    )
      .bind(row.parent_transfer_id, row.id)
      .first<{ total: number }>();
    const nextParentStatus =
      (settledBefore?.total ?? 0) + row.amount_cents >= (parent?.amount_cents ?? 0)
        ? "reversed"
        : "partially_refunded";
    stmts.push(
      e.DB.prepare("UPDATE bank_transfers SET status = ? WHERE id = ?").bind(
        nextParentStatus,
        row.parent_transfer_id,
      ),
    );
  }

  stmts.push(
    await outboxStmt(
      e,
      row.id,
      "transfer.settled",
      {
        transferId: row.id,
        transactionNumber: row.transaction_number,
        sourceAccountNumber: source.account_number,
        destinationAccountNumber: dest.account_number,
        amountCents: row.amount_cents,
        feeCents: row.fee_cents,
        parentTransferId: row.parent_transfer_id,
      },
      now,
    ),
  );

  try {
    await e.DB.batch(stmts);
  } catch (error) {
    const msg = String(error);
    if (/INSUFFICIENT_FUNDS|ACCOUNT_FROZEN|ACCOUNT_CLOSED|FINANCIAL_RESTRICTION/.test(msg)) {
      await failTransferInternal(e, row, `Settlement rejected: ${msg.slice(0, 180)}`, now);
      return formatTransfer((await loadTransferWithNumbers(e, "t.id = ?", txId))!);
    }
    throw error;
  }

  if (await (await import("../gateway/config")).gatewayInstalled(e)) {
    await (await import("../gateway/checkout")).syncCheckoutOnTransferChange(e, row.id, "settled", now);
  }

  return formatTransfer((await loadTransferWithNumbers(e, "t.id = ?", txId))!);
}

export async function refundTransfer(
  e: Env,
  auth: CoreAuthContext,
  txNumber: string,
  input: { amountCents?: number; reason?: string },
  idempotencyKey: string,
  now = seconds(),
) {
  requireScope(auth, "core:refunds:write");
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
    throw new ApiError(400, "IDEMPOTENCY_REQUIRED", "Provide a valid Idempotency-Key (8..128 alphanumeric, _ or -).");
  }

  const existing = await loadTransferWithNumbers(
    e,
    "t.initiator_type = ? AND t.initiator_id = ? AND t.idempotency_key = ?",
    auth.initiatorType,
    auth.initiatorId,
    idempotencyKey,
  );
  if (existing) {
    return { transfer: formatTransfer(existing), replayed: true };
  }

  const original = await loadTransferWithNumbers(e, "t.transaction_number = ?", txNumber.trim().toUpperCase());
  if (!original) throw new ApiError(404, "TRANSFER_NOT_FOUND", "Original transaction not found.");
  if (original.parent_transfer_id) {
    throw new ApiError(400, "CANNOT_REFUND_REFUND", "Refunds cannot themselves be refunded.");
  }
  if (original.status !== "settled" && original.status !== "partially_refunded") {
    throw new ApiError(
      409,
      "NOT_REFUNDABLE",
      `Only settled or partially refunded transactions can be refunded (current status: ${original.status}). Use cancel/void for pending transfers.`,
    );
  }

  const receiverAccount = (await getAccountById(e, original.destination_account_id))!;
  const senderAccount = (await getAccountById(e, original.source_account_id))!;
  await requireAccountAccess(e, auth, receiverAccount);

  const config = await getTransactionConfig(e);
  if (receiverAccount.owner_type === "member" && !config.allowP2pRefunds && !auth.isAdmin) {
    throw new ApiError(403, "P2P_REFUNDS_DISABLED", "Refunds on personal accounts are disabled by bank policy.");
  }
  if (
    config.refundWindowSeconds > 0 &&
    original.settled_at !== null &&
    now > original.settled_at + config.refundWindowSeconds
  ) {
    throw new ApiError(409, "REFUND_WINDOW_EXPIRED", "This transaction is past the configured refund deadline.");
  }

  const refundedRow = await e.DB.prepare(
    "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM bank_transfers WHERE parent_transfer_id = ? AND status NOT IN ('failed', 'cancelled')",
  )
    .bind(original.id)
    .first<{ total: number }>();
  const remaining = original.amount_cents - (refundedRow?.total ?? 0);
  if (remaining <= 0) {
    throw new ApiError(409, "ALREADY_REFUNDED", "This transaction has already been fully refunded.");
  }

  const refundAmount = input.amountCents === undefined ? remaining : amountField(input.amountCents);
  if (refundAmount < remaining && !config.allowPartialRefunds) {
    throw new ApiError(400, "PARTIAL_REFUNDS_DISABLED", "Partial refunds are disabled; refund the full remaining amount.");
  }
  if (refundAmount > remaining) {
    throw new ApiError(409, "REFUND_EXCEEDS_ORIGINAL", `Refund amount exceeds remaining refundable balance (${remaining} cents).`);
  }

  if (receiverAccount.available_cents + config.overdraftLimitCents < refundAmount) {
    if (config.refundInsufficientFundsMode === "commitment" && receiverAccount.owner_type === "company") {
      const commitmentId = `refund:core:${crypto.randomUUID().replaceAll("-", "")}`;
      await e.DB.prepare(
        "INSERT INTO company_cash_commitments (id, company_id, kind, source_reference, amount_cents, state, created_at) VALUES (?, ?, 'refund', ?, ?, 'active', ?)",
      )
        .bind(commitmentId, receiverAccount.owner_id, original.transaction_number + ":" + idempotencyKey, refundAmount, now)
        .run();
      return {
        transfer: null,
        pendingCommitmentId: commitmentId,
        status: "pending_funding",
        amountCents: refundAmount,
        replayed: false,
      };
    }
    throw new ApiError(409, "INSUFFICIENT_FUNDS", "Receiver account lacks available funds to cover this refund.");
  }

  const reason = textField(input.reason ?? "Refund", "reason", 500, false);
  const refundId = `tx_${crypto.randomUUID().replaceAll("-", "")}`;
  const txNumberNew = await nextSequenceNumber(e, "JBT");
  const isInstant = config.refundSettlementDelaySeconds === 0;
  const settleAt = now + config.refundSettlementDelaySeconds;
  const stmts: D1PreparedStatement[] = [];

  if (isInstant) {
    const ledgerId = `core:${refundId}`;
    const settledAlready = await e.DB.prepare(
      "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM bank_transfers WHERE parent_transfer_id = ? AND status = 'settled'",
    )
      .bind(original.id)
      .first<{ total: number }>();
    const nextParentStatus =
      (settledAlready?.total ?? 0) + refundAmount >= original.amount_cents
        ? "reversed"
        : "partially_refunded";

    stmts.push(
      e.DB.prepare(
        "INSERT INTO ledger_transactions (id, transaction_type, business_reference, description, actor_id, created_at) VALUES (?, 'core_refund', ?, ?, ?, ?)",
      ).bind(ledgerId, txNumberNew, reason || `Refund of ${original.transaction_number}`, auth.initiatorId, now),
      e.DB.prepare(
        "INSERT INTO ledger_lines (id, transaction_id, account_id, amount_cents) VALUES (?, ?, ?, ?)",
      ).bind(`${ledgerId}:debit`, ledgerId, receiverAccount.account_id, -refundAmount),
      e.DB.prepare(
        "INSERT INTO ledger_lines (id, transaction_id, account_id, amount_cents) VALUES (?, ?, ?, ?)",
      ).bind(`${ledgerId}:credit`, ledgerId, senderAccount.account_id, refundAmount),
      e.DB.prepare("UPDATE ledger_transactions SET state = 'posted' WHERE id = ?").bind(ledgerId),
      e.DB.prepare(
        `INSERT INTO bank_transfers
          (id, transaction_number, source_account_id, destination_account_id, amount_cents, fee_cents, category, memo, external_reference, metadata_json, initiator_type, initiator_id, settlement_mode, settle_at, status, hold_id, ledger_transaction_id, parent_transfer_id, bill_id, idempotency_key, created_at, clearing_at, settled_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, 0, 'refund', ?, ?, ?, ?, ?, 'instant', ?, 'settled', NULL, ?, ?, NULL, ?, ?, ?, ?, ?)`,
      ).bind(
        refundId,
        txNumberNew,
        receiverAccount.account_id,
        senderAccount.account_id,
        refundAmount,
        reason,
        original.transaction_number,
        JSON.stringify({ refundOf: original.transaction_number }),
        auth.initiatorType,
        auth.initiatorId,
        now,
        ledgerId,
        original.id,
        idempotencyKey,
        now,
        now,
        now,
        now,
      ),
      e.DB.prepare("UPDATE bank_transfers SET status = ? WHERE id = ?").bind(nextParentStatus, original.id),
      await outboxStmt(
        e,
        refundId,
        "transfer.refunded",
        {
          refundTransferId: refundId,
          refundTransactionNumber: txNumberNew,
          originalTransactionNumber: original.transaction_number,
          amountCents: refundAmount,
          parentStatus: nextParentStatus,
        },
        now,
      ),
    );
  } else {
    const holdId = `hold_${crypto.randomUUID().replaceAll("-", "")}`;
    stmts.push(
      e.DB.prepare(
        "INSERT INTO transfer_holds (id, account_id, transfer_id, amount_cents, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)",
      ).bind(holdId, receiverAccount.account_id, refundId, refundAmount, now),
      e.DB.prepare(
        `INSERT INTO bank_transfers
          (id, transaction_number, source_account_id, destination_account_id, amount_cents, fee_cents, category, memo, external_reference, metadata_json, initiator_type, initiator_id, settlement_mode, settle_at, status, hold_id, ledger_transaction_id, parent_transfer_id, bill_id, idempotency_key, created_at)
         VALUES (?, ?, ?, ?, ?, 0, 'refund', ?, ?, ?, ?, ?, 'standard', ?, 'pending', ?, NULL, ?, NULL, ?, ?)`,
      ).bind(
        refundId,
        txNumberNew,
        receiverAccount.account_id,
        senderAccount.account_id,
        refundAmount,
        reason,
        original.transaction_number,
        JSON.stringify({ refundOf: original.transaction_number }),
        auth.initiatorType,
        auth.initiatorId,
        settleAt,
        holdId,
        original.id,
        idempotencyKey,
        now,
      ),
      await outboxStmt(
        e,
        refundId,
        "transfer.refund_pending",
        {
          refundTransferId: refundId,
          refundTransactionNumber: txNumberNew,
          originalTransactionNumber: original.transaction_number,
          amountCents: refundAmount,
          settleAt,
        },
        now,
      ),
    );
  }

  if (auth.credentialId) {
    stmts.push(
      e.DB.prepare(
        "INSERT INTO bank_service_credential_spending (id, credential_id, amount_cents, day_key, occurred_at, transfer_id) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(
        `csp_${crypto.randomUUID().replaceAll("-", "")}`,
        auth.credentialId,
        refundAmount,
        calendar(now).dateKey,
        now,
        refundId,
      ),
    );
  }

  try {
    await e.DB.batch(stmts);
  } catch (error) {
    mapDbError(error);
  }

  const created = await loadTransferWithNumbers(e, "t.id = ?", refundId);
  return { transfer: formatTransfer(created!), replayed: false };
}

export async function clearDueTransfers(e: Env, now = seconds()): Promise<number> {
  const config = await getTransactionConfig(e);
  const items = await dueItems(
    e,
    "transfer_clearing",
    `SELECT t.id AS item_id, t.id
     FROM bank_transfers t
     JOIN bank_account_registry s ON s.account_id = t.source_account_id
     WHERE t.status IN ('pending', 'clearing')
       AND t.settle_at <= ?
       AND (s.owner_type != 'company' OR (SELECT company_wire_auto_confirm_enabled FROM transaction_system_config WHERE singleton = 1) = 1)`,
    [now],
    config.clearingBatchSize,
  );
  let processed = 0;
  for (const item of items) {
    await attemptJob(e, "transfer_clearing", item, now, async () => {
      const settled = await settleTransfer(e, String(item.id), now);
      processed++;
      return { state: settled.status };
    });
  }
  return processed;
}

export async function coreReconciliation(e: Env) {
  const pendingWithoutHold = await e.DB.prepare(
    `SELECT COUNT(*) AS n FROM bank_transfers t
     WHERE t.status IN ('pending', 'clearing')
       AND NOT EXISTS (SELECT 1 FROM transfer_holds h WHERE h.id = t.hold_id AND h.status = 'active')`,
  ).first<{ n: number }>();
  const settledWithoutLedger = await e.DB.prepare(
    `SELECT COUNT(*) AS n FROM bank_transfers t
     WHERE t.status IN ('settled', 'partially_refunded', 'reversed')
       AND NOT EXISTS (SELECT 1 FROM ledger_transactions l WHERE l.id = t.ledger_transaction_id AND l.state = 'posted')`,
  ).first<{ n: number }>();
  return {
    transfers_pending_without_hold: pendingWithoutHold?.n ?? 0,
    transfers_settled_without_ledger: settledWithoutLedger?.n ?? 0,
  };
}
