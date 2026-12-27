import type { Env } from "../env";
import { ApiError, amountField, sha256, textField } from "../http";
import { seconds } from "../../../shared/economy/runtime";
import { dueItems, attemptJob } from "../economy/jobs";
import { nextSequenceNumber } from "./config";
import { getAccountById, getAccountByNumber, getPrimaryAccount } from "./accounts";
import { createTransfer } from "./transfers";
import {
  canAccessOwner,
  requireAccountAccess,
  requireOwnerAccess,
  requireScope,
  type CoreAuthContext,
} from "./service-auth";

export interface BillLineRow {
  id: string;
  bill_id: string;
  position: number;
  description: string;
  quantity: number;
  unit_amount_cents: number;
  line_total_cents: number;
}

export interface BillRow {
  id: string;
  bill_number: string;
  issuer_type: "member" | "company" | "bank";
  issuer_id: string;
  issuer_account_id: string;
  issuer_account_number?: string;
  recipient_type: "member" | "company";
  recipient_id: string;
  title: string;
  description: string;
  external_reference: string;
  metadata_json: string;
  amount_cents: number;
  due_at: number;
  status: "draft" | "open" | "payment_pending" | "paid" | "overdue" | "cancelled";
  payment_transfer_id: string | null;
  created_at: number;
  issued_at: number | null;
  paid_at: number | null;
  cancelled_at: number | null;
}

function formatBill(r: BillRow, lines: BillLineRow[]) {
  return {
    id: r.id,
    billNumber: r.bill_number,
    issuerType: r.issuer_type,
    issuerId: r.issuer_id,
    issuerAccountNumber: r.issuer_account_number ?? null,
    recipientType: r.recipient_type,
    recipientId: r.recipient_id,
    title: r.title,
    description: r.description,
    externalReference: r.external_reference,
    metadata: JSON.parse(r.metadata_json || "{}"),
    amountCents: r.amount_cents,
    dueAt: r.due_at,
    status: r.status,
    paymentTransferId: r.payment_transfer_id,
    lines: lines.map((l) => ({
      id: l.id,
      position: l.position,
      description: l.description,
      quantity: l.quantity,
      unitAmountCents: l.unit_amount_cents,
      lineTotalCents: l.line_total_cents,
    })),
    createdAt: r.created_at,
    issuedAt: r.issued_at,
    paidAt: r.paid_at,
    cancelledAt: r.cancelled_at,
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

async function loadBill(e: Env, billNumber: string): Promise<BillRow | null> {
  return e.DB.prepare(
    `SELECT b.*, a.account_number AS issuer_account_number
     FROM bank_bills b
     JOIN bank_account_registry a ON a.account_id = b.issuer_account_id
     WHERE b.bill_number = ?`,
  )
    .bind(billNumber.trim().toUpperCase())
    .first<BillRow>();
}

async function loadLines(e: Env, billId: string): Promise<BillLineRow[]> {
  return (
    await e.DB.prepare(
      "SELECT * FROM bank_bill_lines WHERE bill_id = ? ORDER BY position",
    )
      .bind(billId)
      .all<BillLineRow>()
  ).results;
}

export async function createBill(
  e: Env,
  auth: CoreAuthContext,
  input: Record<string, unknown>,
  now = seconds(),
) {
  requireScope(auth, "core:bills:write");

  let issuerAccount;
  if (input.issuerAccountNumber) {
    issuerAccount = await getAccountByNumber(e, textField(input.issuerAccountNumber, "issuerAccountNumber", 32));
  } else if (auth.ownerScope) {
    issuerAccount = await getPrimaryAccount(e, auth.ownerScope.ownerType, auth.ownerScope.ownerId);
  } else if (auth.actorCustomerId) {
    issuerAccount = await getPrimaryAccount(e, "member", auth.actorCustomerId);
  }
  if (!issuerAccount) {
    throw new ApiError(404, "ISSUER_ACCOUNT_NOT_FOUND", "Issuer receiving account not found.");
  }
  await requireAccountAccess(e, auth, issuerAccount);
  if (issuerAccount.status === "closed") {
    throw new ApiError(409, "ACCOUNT_CLOSED", "Issuer account is closed.");
  }

  let recipientType: "member" | "company";
  let recipientId: string;
  if (input.recipientAccountNumber) {
    const dest = await getAccountByNumber(e, textField(input.recipientAccountNumber, "recipientAccountNumber", 32));
    if (!dest || dest.owner_type === "bank") {
      throw new ApiError(404, "RECIPIENT_NOT_FOUND", "Recipient account not found.");
    }
    recipientType = dest.owner_type;
    recipientId = dest.owner_id;
  } else {
    recipientType = input.recipientType === "company" ? "company" : input.recipientType === "member" ? "member" : (() => {
      throw new ApiError(400, "INVALID_FIELD", "recipientType ('member'|'company') or recipientAccountNumber is required.");
    })();
    recipientId = textField(input.recipientId, "recipientId", 128);
  }

  if (issuerAccount.owner_type === recipientType && issuerAccount.owner_id === recipientId) {
    throw new ApiError(400, "SELF_BILL", "Issuer and recipient must be different parties.");
  }

  const title = textField(input.title, "title", 180);
  const description = textField(input.description ?? "", "description", 1000, false);
  const externalReference = textField(input.externalReference ?? "", "externalReference", 180, false);
  const dueAt = typeof input.dueAt === "number" && Number.isSafeInteger(input.dueAt) && input.dueAt > 0
    ? input.dueAt
    : now + 7 * 86400;

  let metadataJson = "{}";
  if (input.metadata !== undefined && input.metadata !== null) {
    if (typeof input.metadata !== "object" || Array.isArray(input.metadata)) {
      throw new ApiError(400, "INVALID_FIELD", "metadata must be a JSON object.");
    }
    metadataJson = JSON.stringify(input.metadata);
  }

  const lineItems: Array<{ description: string; quantity: number; unitAmountCents: number; lineTotalCents: number }> = [];
  if (Array.isArray(input.lines) && input.lines.length > 0) {
    if (input.lines.length > 50) {
      throw new ApiError(400, "INVALID_FIELD", "Maximum 50 line items per bill.");
    }
    for (const raw of input.lines as Array<Record<string, unknown>>) {
      const desc = textField(raw.description, "line description", 240);
      const qty = typeof raw.quantity === "number" && Number.isSafeInteger(raw.quantity) && raw.quantity > 0 ? raw.quantity : (() => {
        throw new ApiError(400, "INVALID_FIELD", "Line quantity must be a positive integer.");
      })();
      const unit = amountField(raw.unitAmountCents);
      lineItems.push({ description: desc, quantity: qty, unitAmountCents: unit, lineTotalCents: qty * unit });
    }
  }

  const computedTotal = lineItems.reduce((sum, l) => sum + l.lineTotalCents, 0);
  const amountCents = lineItems.length > 0 ? computedTotal : amountField(input.amountCents);
  if (lineItems.length > 0 && input.amountCents !== undefined && input.amountCents !== computedTotal) {
    throw new ApiError(400, "AMOUNT_MISMATCH", "amountCents must match the sum of line items.");
  }

  const issueNow = input.issue === true;
  const status = issueNow ? "open" : "draft";
  const billId = `bill_${crypto.randomUUID().replaceAll("-", "")}`;
  const billNumber = await nextSequenceNumber(e, "JBI");

  const stmts: D1PreparedStatement[] = [
    e.DB.prepare(
      `INSERT INTO bank_bills
        (id, bill_number, issuer_type, issuer_id, issuer_account_id, recipient_type, recipient_id, title, description, external_reference, metadata_json, amount_cents, due_at, status, created_at, issued_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, NULL)`,
    ).bind(
      billId,
      billNumber,
      issuerAccount.owner_type,
      issuerAccount.owner_id,
      issuerAccount.account_id,
      recipientType,
      recipientId,
      title,
      description,
      externalReference,
      metadataJson,
      amountCents,
      dueAt,
      now,
    ),
  ];

  lineItems.forEach((line, idx) => {
    stmts.push(
      e.DB.prepare(
        "INSERT INTO bank_bill_lines (id, bill_id, position, description, quantity, unit_amount_cents, line_total_cents) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).bind(`${billId}:l:${idx}`, billId, idx, line.description, line.quantity, line.unitAmountCents, line.lineTotalCents),
    );
  });

  if (issueNow) {
    stmts.push(
      e.DB.prepare("UPDATE bank_bills SET status = 'open', issued_at = ? WHERE id = ?").bind(now, billId),
      await outboxStmt(e, billId, "bill.issued", { billId, billNumber, issuerId: issuerAccount.owner_id, recipientType, recipientId, amountCents, dueAt }, now),
    );
  }

  stmts.push(
    e.DB.prepare(
      "INSERT INTO audit_log (id, actor_id, action, target_id, details_json, created_at) VALUES (?, ?, 'core.bill.created', ?, ?, ?)",
    ).bind(`${billId}:created`, auth.initiatorId, billNumber, JSON.stringify({ amountCents, status }), now),
  );

  await e.DB.batch(stmts);
  const created = await loadBill(e, billNumber);
  return formatBill(created!, await loadLines(e, billId));
}

export async function getBillByNumber(
  e: Env,
  auth: CoreAuthContext,
  billNumber: string,
) {
  requireScope(auth, "core:bills:read");
  const bill = await loadBill(e, billNumber);
  if (!bill) throw new ApiError(404, "BILL_NOT_FOUND", "Bill not found.");
  const canIssue = await canAccessOwner(e, auth, bill.issuer_type, bill.issuer_id);
  const canReceive = await canAccessOwner(e, auth, bill.recipient_type, bill.recipient_id);
  if (!canIssue && !canReceive) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to this bill.");
  }
  return formatBill(bill, await loadLines(e, bill.id));
}

export async function listBills(
  e: Env,
  auth: CoreAuthContext,
  query: { role?: string | null; status?: string | null; limit?: number },
) {
  requireScope(auth, "core:bills:read");
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const where: string[] = ["1 = 1"];
  const params: (string | number | null)[] = [];

  if (auth.ownerScope) {
    if (query.role === "issued") {
      where.push("(b.issuer_type = ? AND b.issuer_id = ?)");
      params.push(auth.ownerScope.ownerType, auth.ownerScope.ownerId);
    } else if (query.role === "received") {
      where.push("(b.recipient_type = ? AND b.recipient_id = ?)");
      params.push(auth.ownerScope.ownerType, auth.ownerScope.ownerId);
    } else {
      where.push("((b.issuer_type = ? AND b.issuer_id = ?) OR (b.recipient_type = ? AND b.recipient_id = ?))");
      params.push(auth.ownerScope.ownerType, auth.ownerScope.ownerId, auth.ownerScope.ownerType, auth.ownerScope.ownerId);
    }
  } else if (!auth.isAdmin && auth.actorCustomerId) {
    const cid = auth.actorCustomerId;
    if (query.role === "issued") {
      where.push("((b.issuer_type = 'member' AND b.issuer_id = ?) OR (b.issuer_type = 'company' AND b.issuer_id IN (SELECT company_id FROM economy_company_roles WHERE customer_id = ?)))");
      params.push(cid, cid);
    } else if (query.role === "received") {
      where.push("((b.recipient_type = 'member' AND b.recipient_id = ?) OR (b.recipient_type = 'company' AND b.recipient_id IN (SELECT company_id FROM economy_company_roles WHERE customer_id = ?)))");
      params.push(cid, cid);
    } else {
      where.push(`((b.issuer_type = 'member' AND b.issuer_id = ?)
        OR (b.recipient_type = 'member' AND b.recipient_id = ?)
        OR (b.issuer_type = 'company' AND b.issuer_id IN (SELECT company_id FROM economy_company_roles WHERE customer_id = ?))
        OR (b.recipient_type = 'company' AND b.recipient_id IN (SELECT company_id FROM economy_company_roles WHERE customer_id = ?)))`);
      params.push(cid, cid, cid, cid);
    }
  }

  if (query.status) {
    where.push("b.status = ?");
    params.push(query.status);
  }
  params.push(limit);

  const res = await e.DB.prepare(
    `SELECT b.*, a.account_number AS issuer_account_number
     FROM bank_bills b
     JOIN bank_account_registry a ON a.account_id = b.issuer_account_id
     WHERE ${where.join(" AND ")}
     ORDER BY b.created_at DESC, b.id DESC
     LIMIT ?`,
  )
    .bind(...params)
    .all<BillRow>();

  const out = [];
  for (const row of res.results) {
    out.push(formatBill(row, await loadLines(e, row.id)));
  }
  return out;
}

export async function issueBill(
  e: Env,
  auth: CoreAuthContext,
  billNumber: string,
  now = seconds(),
) {
  requireScope(auth, "core:bills:write");
  const bill = await loadBill(e, billNumber);
  if (!bill) throw new ApiError(404, "BILL_NOT_FOUND", "Bill not found.");
  await requireOwnerAccess(e, auth, bill.issuer_type, bill.issuer_id);
  if (bill.status !== "draft") {
    throw new ApiError(409, "INVALID_STATE", `Only draft bills can be issued (current status: ${bill.status}).`);
  }
  await e.DB.batch([
    e.DB.prepare("UPDATE bank_bills SET status = 'open', issued_at = ? WHERE id = ? AND status = 'draft'").bind(now, bill.id),
    await outboxStmt(e, bill.id, "bill.issued", { billId: bill.id, billNumber: bill.bill_number, amountCents: bill.amount_cents, dueAt: bill.due_at }, now),
  ]);
  const updated = await loadBill(e, bill.bill_number);
  return formatBill(updated!, await loadLines(e, bill.id));
}

export async function cancelBill(
  e: Env,
  auth: CoreAuthContext,
  billNumber: string,
  reason = "",
  now = seconds(),
) {
  requireScope(auth, "core:bills:write");
  const bill = await loadBill(e, billNumber);
  if (!bill) throw new ApiError(404, "BILL_NOT_FOUND", "Bill not found.");
  await requireOwnerAccess(e, auth, bill.issuer_type, bill.issuer_id);
  if (!["draft", "open", "overdue"].includes(bill.status)) {
    throw new ApiError(409, "CANNOT_CANCEL_BILL", `Bill cannot be cancelled in status ${bill.status}.`);
  }
  await e.DB.batch([
    e.DB.prepare("UPDATE bank_bills SET status = 'cancelled', cancelled_at = ? WHERE id = ?").bind(now, bill.id),
    await outboxStmt(e, bill.id, "bill.cancelled", { billId: bill.id, billNumber: bill.bill_number, reason: reason.slice(0, 300) }, now),
  ]);
  const updated = await loadBill(e, bill.bill_number);
  return formatBill(updated!, await loadLines(e, bill.id));
}

export async function payBill(
  e: Env,
  auth: CoreAuthContext,
  billNumber: string,
  input: { sourceAccountNumber?: string; settlementMode?: "instant" | "standard" | "scheduled"; settleAt?: number },
  idempotencyKey: string,
  now = seconds(),
) {
  requireScope(auth, "core:bills:write");
  const bill = await loadBill(e, billNumber);
  if (!bill) throw new ApiError(404, "BILL_NOT_FOUND", "Bill not found.");
  await requireOwnerAccess(e, auth, bill.recipient_type, bill.recipient_id);

  if (bill.status !== "open" && bill.status !== "overdue") {
    throw new ApiError(409, "BILL_NOT_PAYABLE", `Bill cannot be paid in status ${bill.status}.`);
  }

  let sourceAccount;
  if (input.sourceAccountNumber) {
    sourceAccount = await getAccountByNumber(e, input.sourceAccountNumber);
  } else {
    sourceAccount = await getPrimaryAccount(e, bill.recipient_type, bill.recipient_id);
  }
  if (!sourceAccount) {
    throw new ApiError(404, "SOURCE_ACCOUNT_NOT_FOUND", "Payer account not found.");
  }
  await requireAccountAccess(e, auth, sourceAccount);

  const issuerAccount = await getAccountById(e, bill.issuer_account_id);
  if (!issuerAccount) {
    throw new ApiError(404, "ISSUER_ACCOUNT_NOT_FOUND", "Issuer account not found.");
  }

  const { transfer, replayed } = await createTransfer(
    e,
    auth,
    {
      sourceAccountNumber: sourceAccount.account_number,
      destinationAccountNumber: issuerAccount.account_number,
      amountCents: bill.amount_cents,
      category: "bill_payment",
      memo: `Payment for bill ${bill.bill_number}: ${bill.title}`,
      externalReference: bill.bill_number,
      metadata: { billNumber: bill.bill_number, billId: bill.id },
      settlementMode: input.settlementMode,
      settleAt: input.settleAt,
      billId: bill.id,
    },
    idempotencyKey,
    now,
  );

  const updated = await loadBill(e, bill.bill_number);
  return { bill: formatBill(updated!, await loadLines(e, bill.id)), transfer, replayed };
}

export async function markOverdueBills(e: Env, now = seconds()): Promise<number> {
  const items = await dueItems(
    e,
    "bill_overdue",
    "SELECT id AS item_id, id, bill_number FROM bank_bills WHERE status = 'open' AND due_at < ?",
    [now],
    50,
  );
  let count = 0;
  for (const item of items) {
    await attemptJob(e, "bill_overdue", item, now, async () => {
      await e.DB.batch([
        e.DB.prepare("UPDATE bank_bills SET status = 'overdue' WHERE id = ? AND status = 'open'").bind(String(item.id)),
        await outboxStmt(e, String(item.id), "bill.overdue", { billId: item.id, billNumber: item.bill_number }, now),
      ]);
      count++;
      return { state: "complete" };
    });
  }
  return count;
}
