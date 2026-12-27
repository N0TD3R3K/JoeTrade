import type { Env } from "../env";
import { ApiError, textField } from "../http";
import { seconds } from "../../../shared/economy/runtime";
import { getTransactionConfig, nextSequenceNumber } from "./config";
import {
  canAccessAccount,
  requireAccountAccess,
  requireOwnerAccess,
  requireScope,
  type CoreAuthContext,
} from "./service-auth";

export interface RegisteredAccountRow {
  account_id: string;
  account_number: string;
  owner_type: "member" | "company" | "bank";
  owner_id: string;
  account_type: "checking" | "operating" | "savings" | "reserve" | "payroll" | "escrow";
  label: string;
  status: "active" | "frozen" | "closed";
  is_primary: number;
  created_at: number;
  closed_at: number | null;
  posted_cents: number;
  held_cents: number;
  available_cents: number;
  pending_in_cents: number;
}

export function formatAccount(r: RegisteredAccountRow) {
  return {
    accountId: r.account_id,
    accountNumber: r.account_number,
    ownerType: r.owner_type,
    ownerId: r.owner_id,
    accountType: r.account_type,
    label: r.label,
    status: r.status,
    isPrimary: r.is_primary === 1,
    currency: "J$",
    postedCents: r.posted_cents,
    heldCents: r.held_cents,
    pendingInCents: r.pending_in_cents,
    availableCents: r.available_cents,
    createdAt: r.created_at,
    closedAt: r.closed_at,
  };
}

export async function getAccountByNumber(
  e: Env,
  rawNumber: string,
): Promise<RegisteredAccountRow | null> {
  const normalized = rawNumber.trim().toUpperCase();
  return e.DB.prepare(
    `SELECT r.*, b.posted_cents, b.held_cents, b.available_cents, b.pending_in_cents
     FROM bank_account_registry r
     JOIN account_balances b ON b.id = r.account_id
     WHERE r.account_number = ?`,
  )
    .bind(normalized)
    .first<RegisteredAccountRow>();
}

export async function getAccountById(
  e: Env,
  accountId: string,
): Promise<RegisteredAccountRow | null> {
  return e.DB.prepare(
    `SELECT r.*, b.posted_cents, b.held_cents, b.available_cents, b.pending_in_cents
     FROM bank_account_registry r
     JOIN account_balances b ON b.id = r.account_id
     WHERE r.account_id = ?`,
  )
    .bind(accountId)
    .first<RegisteredAccountRow>();
}

export async function getPrimaryAccount(
  e: Env,
  ownerType: "member" | "company" | "bank",
  ownerId: string,
): Promise<RegisteredAccountRow | null> {
  return e.DB.prepare(
    `SELECT r.*, b.posted_cents, b.held_cents, b.available_cents, b.pending_in_cents
     FROM bank_account_registry r
     JOIN account_balances b ON b.id = r.account_id
     WHERE r.owner_type = ? AND r.owner_id = ? AND r.is_primary = 1`,
  )
    .bind(ownerType, ownerId)
    .first<RegisteredAccountRow>();
}

export async function listAccounts(
  e: Env,
  auth: CoreAuthContext,
  filter?: { ownerType?: string | null; ownerId?: string | null },
) {
  requireScope(auth, "core:accounts:read");
  let rows: RegisteredAccountRow[];

  if (filter?.ownerType && filter?.ownerId) {
    if (!["member", "company", "bank"].includes(filter.ownerType)) {
      throw new ApiError(400, "INVALID_FIELD", "Invalid ownerType.");
    }
    const ot = filter.ownerType as "member" | "company" | "bank";
    await requireOwnerAccess(e, auth, ot, filter.ownerId);
    rows = (
      await e.DB.prepare(
        `SELECT r.*, b.posted_cents, b.held_cents, b.available_cents, b.pending_in_cents
         FROM bank_account_registry r
         JOIN account_balances b ON b.id = r.account_id
         WHERE r.owner_type = ? AND r.owner_id = ?
         ORDER BY r.is_primary DESC, r.created_at, r.account_number`,
      )
        .bind(ot, filter.ownerId)
        .all<RegisteredAccountRow>()
    ).results;
  } else if (auth.ownerScope) {
    rows = (
      await e.DB.prepare(
        `SELECT r.*, b.posted_cents, b.held_cents, b.available_cents, b.pending_in_cents
         FROM bank_account_registry r
         JOIN account_balances b ON b.id = r.account_id
         WHERE r.owner_type = ? AND r.owner_id = ?
         ORDER BY r.is_primary DESC, r.created_at, r.account_number`,
      )
        .bind(auth.ownerScope.ownerType, auth.ownerScope.ownerId)
        .all<RegisteredAccountRow>()
    ).results;
  } else if (auth.isAdmin && !filter?.ownerType) {
    rows = (
      await e.DB.prepare(
        `SELECT r.*, b.posted_cents, b.held_cents, b.available_cents, b.pending_in_cents
         FROM bank_account_registry r
         JOIN account_balances b ON b.id = r.account_id
         ORDER BY r.owner_type, r.owner_id, r.is_primary DESC, r.account_number
         LIMIT 200`,
      ).all<RegisteredAccountRow>()
    ).results;
  } else if (auth.actorCustomerId) {
    rows = (
      await e.DB.prepare(
        `SELECT r.*, b.posted_cents, b.held_cents, b.available_cents, b.pending_in_cents
         FROM bank_account_registry r
         JOIN account_balances b ON b.id = r.account_id
         WHERE (r.owner_type = 'member' AND r.owner_id = ?)
            OR (r.owner_type = 'company' AND r.owner_id IN (SELECT company_id FROM economy_company_roles WHERE customer_id = ?))
         ORDER BY r.owner_type, r.owner_id, r.is_primary DESC, r.account_number`,
      )
        .bind(auth.actorCustomerId, auth.actorCustomerId)
        .all<RegisteredAccountRow>()
    ).results;
  } else {
    rows = [];
  }

  const visible: ReturnType<typeof formatAccount>[] = [];
  for (const r of rows) {
    if (await canAccessAccount(e, auth, r)) {
      visible.push(formatAccount(r));
    }
  }
  return visible;
}

const VALID_ACCOUNT_TYPES = new Set([
  "checking",
  "operating",
  "savings",
  "reserve",
  "payroll",
  "escrow",
]);

export async function createAccount(
  e: Env,
  auth: CoreAuthContext,
  input: Record<string, unknown>,
  now = seconds(),
) {
  requireScope(auth, "core:accounts:write");
  const ownerType =
    input.ownerType === "company"
      ? "company"
      : input.ownerType === "member"
        ? "member"
        : auth.ownerScope
          ? auth.ownerScope.ownerType
          : "member";
  const ownerId = input.ownerId
    ? textField(input.ownerId, "ownerId", 128)
    : auth.ownerScope
      ? auth.ownerScope.ownerId
      : auth.actorCustomerId ?? "";
  if (!ownerId) {
    throw new ApiError(400, "INVALID_FIELD", "ownerId is required.");
  }
  await requireOwnerAccess(e, auth, ownerType, ownerId);

  if (ownerType === "member") {
    const member = await e.DB.prepare(
      "SELECT id FROM bank_customers WHERE id = ? AND status = 'active'",
    )
      .bind(ownerId)
      .first();
    if (!member) {
      throw new ApiError(404, "OWNER_NOT_FOUND", "Active member not found.");
    }
  } else {
    const company = await e.DB.prepare(
      "SELECT id FROM economy_companies WHERE id = ? AND state = 'active'",
    )
      .bind(ownerId)
      .first();
    if (!company) {
      throw new ApiError(404, "OWNER_NOT_FOUND", "Active company not found.");
    }
  }

  const accountType = textField(input.accountType ?? (ownerType === "company" ? "reserve" : "checking"), "accountType", 32);
  if (!VALID_ACCOUNT_TYPES.has(accountType)) {
    throw new ApiError(400, "INVALID_FIELD", `Unsupported accountType: ${accountType}.`);
  }
  const label = textField(input.label, "label", 100);

  const config = await getTransactionConfig(e);
  const limit = ownerType === "member" ? config.maxAccountsPerMember : config.maxAccountsPerCompany;
  const countRow = await e.DB.prepare(
    "SELECT COUNT(*) AS n FROM bank_account_registry WHERE owner_type = ? AND owner_id = ? AND status != 'closed'",
  )
    .bind(ownerType, ownerId)
    .first<{ n: number }>();
  if ((countRow?.n ?? 0) >= limit) {
    throw new ApiError(409, "ACCOUNT_LIMIT_REACHED", `Maximum of ${limit} active/frozen accounts reached for this ${ownerType}.`);
  }

  const prefix = ownerType === "company" ? "JBC" : "JBP";
  const accountNumber = await nextSequenceNumber(e, prefix);
  const accountId = `acct_${ownerType}_${crypto.randomUUID().replaceAll("-", "")}`;

  await e.DB.batch([
    e.DB.prepare(
      "INSERT INTO bank_accounts (id, customer_id, account_kind, currency, posted_cents) VALUES (?, NULL, 'internal_clearing', 'J$', 0)",
    ).bind(accountId),
    e.DB.prepare(
      `INSERT INTO bank_account_registry
        (account_id, account_number, owner_type, owner_id, account_type, label, status, is_primary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', 0, ?)`,
    ).bind(accountId, accountNumber, ownerType, ownerId, accountType, label, now),
    e.DB.prepare(
      "INSERT INTO audit_log (id, actor_id, action, target_id, details_json, created_at) VALUES (?, ?, 'core.account.created', ?, ?, ?)",
    ).bind(
      `${accountId}:created`,
      auth.initiatorId,
      accountNumber,
      JSON.stringify({ ownerType, ownerId, accountType, label }),
      now,
    ),
  ]);

  const created = await getAccountById(e, accountId);
  return formatAccount(created!);
}

export async function resolveAccountNumber(e: Env, rawNumber: string) {
  const row = await getAccountByNumber(e, rawNumber);
  if (!row) {
    throw new ApiError(404, "ACCOUNT_NOT_FOUND", "Account number not found.");
  }
  let ownerName = "Joe Banking";
  if (row.owner_type === "member") {
    const member = await e.DB.prepare("SELECT display_name FROM bank_customers WHERE id = ?")
      .bind(row.owner_id)
      .first<{ display_name: string }>();
    ownerName = member?.display_name ?? "Member";
  } else if (row.owner_type === "company") {
    const company = await e.DB.prepare("SELECT display_name FROM economy_companies WHERE id = ?")
      .bind(row.owner_id)
      .first<{ display_name: string }>();
    ownerName = company?.display_name ?? row.owner_id;
  }
  return {
    accountNumber: row.account_number,
    ownerType: row.owner_type,
    ownerName,
    accountType: row.account_type,
    label: row.label,
    status: row.status,
  };
}

export async function updateAccount(
  e: Env,
  auth: CoreAuthContext,
  accountNumber: string,
  patch: Record<string, unknown>,
  now = seconds(),
) {
  requireScope(auth, "core:accounts:write");
  const account = await getAccountByNumber(e, accountNumber);
  if (!account) {
    throw new ApiError(404, "ACCOUNT_NOT_FOUND", "Account number not found.");
  }
  await requireAccountAccess(e, auth, account);

  const sets: string[] = [];
  const params: (string | number | null)[] = [];

  if (patch.label !== undefined) {
    sets.push("label = ?");
    params.push(textField(patch.label, "label", 100));
  }

  if (patch.status !== undefined) {
    const nextStatus = String(patch.status);
    if (!["active", "frozen", "closed"].includes(nextStatus)) {
      throw new ApiError(400, "INVALID_FIELD", "status must be 'active', 'frozen', or 'closed'.");
    }
    if (account.status === "closed" && nextStatus !== "closed") {
      throw new ApiError(409, "ACCOUNT_CLOSED", "A closed account cannot be reopened.");
    }
    if (nextStatus === "closed" && account.is_primary === 1) {
      throw new ApiError(409, "PRIMARY_ACCOUNT", "Primary accounts cannot be closed.");
    }
    sets.push("status = ?");
    params.push(nextStatus);
    if (nextStatus === "closed" && account.status !== "closed") {
      sets.push("closed_at = ?");
      params.push(now);
    }
  }

  if (!sets.length) {
    return formatAccount(account);
  }

  params.push(account.account_id);
  try {
    await e.DB.batch([
      e.DB.prepare(
        `UPDATE bank_account_registry SET ${sets.join(", ")} WHERE account_id = ?`,
      ).bind(...params),
      e.DB.prepare(
        "INSERT INTO audit_log (id, actor_id, action, target_id, details_json, created_at) VALUES (?, ?, 'core.account.updated', ?, ?, ?)",
      ).bind(
        `${account.account_id}:upd:${crypto.randomUUID()}`,
        auth.initiatorId,
        account.account_number,
        JSON.stringify(patch),
        now,
      ),
    ]);
  } catch (error) {
    const msg = String(error);
    if (msg.includes("ACCOUNT_NOT_EMPTY")) {
      throw new ApiError(
        409,
        "ACCOUNT_NOT_EMPTY",
        "Account must have zero balance and no active holds or pending transfers before closing.",
      );
    }
    throw error;
  }

  const updated = await getAccountById(e, account.account_id);
  return formatAccount(updated!);
}
