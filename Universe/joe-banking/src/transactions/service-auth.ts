import type { Customer, Env } from "../env";
import { ApiError, sha256, textField } from "../http";
import { calendar, seconds } from "../../../shared/economy/runtime";

export const CORE_SCOPES = [
  "core:config:read",
  "core:config:write",
  "core:accounts:read",
  "core:accounts:write",
  "core:transfers:read",
  "core:transfers:write",
  "core:refunds:write",
  "core:bills:read",
  "core:bills:write",
  "core:credentials:manage",
  "core:events:read",
  "gateway:checkout:read",
  "gateway:checkout:write",
  "gateway:mandates:read",
  "gateway:mandates:charge",
  "gateway:subscriptions:manage",
  "gateway:webhooks:manage",
  "bank:company:profile:read",
  "bank:company:profile:write",
  "bank:company:accounts:read",
  "bank:company:transactions:read",
  "bank:company:pay",
  "bank:company:products:manage",
  "bank:company:subscriptions:manage",
  "bank:company:events:read",
] as const;

export type CoreScope = (typeof CORE_SCOPES)[number];

export interface CoreAuthContext {
  principalType: "session" | "delegated" | "service_credential";
  initiatorType: "member" | "company_manager" | "service_app" | "system";
  initiatorId: string;
  actorCustomerId: string | null;
  isAdmin: boolean;
  ownerScope: { ownerType: "member" | "company"; ownerId: string } | null;
  allowedAccountIds: string[] | null;
  scopes: Set<string> | null;
  credentialId: string | null;
  createdByCustomerId?: string | null;
  maxTransferCents: number | null;
  dailyBudgetCents: number | null;
}

export function sessionAuthContext(customer: Customer): CoreAuthContext {
  return {
    principalType: "session",
    initiatorType: customer.role === "administrator" ? "member" : "member",
    initiatorId: customer.id,
    actorCustomerId: customer.id,
    isAdmin: customer.role === "administrator",
    ownerScope: null,
    allowedAccountIds: null,
    scopes: null,
    credentialId: null,
    maxTransferCents: null,
    dailyBudgetCents: null,
  };
}

export function requireScope(auth: CoreAuthContext, scope: CoreScope) {
  if (auth.scopes === null) return;
  if (!auth.scopes.has(scope)) {
    throw new ApiError(403, "INSUFFICIENT_SCOPE", `This credential requires the ${scope} scope.`);
  }
}

export function requireAdmin(auth: CoreAuthContext) {
  if (!auth.isAdmin) {
    throw new ApiError(403, "ADMIN_REQUIRED", "A banking administrator role is required.");
  }
}

export async function canAccessOwner(
  e: Env,
  auth: CoreAuthContext,
  ownerType: "member" | "company" | "bank",
  ownerId: string,
): Promise<boolean> {
  if (auth.isAdmin) return true;
  if (ownerType === "bank") return false;
  if (auth.ownerScope) {
    return auth.ownerScope.ownerType === ownerType && auth.ownerScope.ownerId === ownerId;
  }
  if (!auth.actorCustomerId) return false;
  if (ownerType === "member") {
    return auth.actorCustomerId === ownerId;
  }
  const role = await e.DB.prepare(
    "SELECT 1 FROM economy_company_roles WHERE company_id = ? AND customer_id = ?",
  )
    .bind(ownerId, auth.actorCustomerId)
    .first();
  return Boolean(role);
}

export async function requireOwnerAccess(
  e: Env,
  auth: CoreAuthContext,
  ownerType: "member" | "company" | "bank",
  ownerId: string,
) {
  if (!(await canAccessOwner(e, auth, ownerType, ownerId))) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to act for this owner.");
  }
}

export async function canAccessAccount(
  e: Env,
  auth: CoreAuthContext,
  account: { account_id: string; owner_type: "member" | "company" | "bank"; owner_id: string },
): Promise<boolean> {
  if (auth.isAdmin) return true;
  if (!(await canAccessOwner(e, auth, account.owner_type, account.owner_id))) {
    return false;
  }
  if (auth.allowedAccountIds !== null && !auth.allowedAccountIds.includes(account.account_id)) {
    return false;
  }
  return true;
}

export async function requireAccountAccess(
  e: Env,
  auth: CoreAuthContext,
  account: { account_id: string; owner_type: "member" | "company" | "bank"; owner_id: string },
) {
  if (!(await canAccessAccount(e, auth, account))) {
    throw new ApiError(403, "ACCOUNT_FORBIDDEN", "You do not have permission to access this account.");
  }
}

const PERMANENT_GRANT_EXPIRES_AT = 4102444800; // 2100-01-01T00:00:00Z (sentinel for non-expiring mirrored grant)

function randomSecret(bytes = 24): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function authenticateServiceCredential(
  r: Request,
  e: Env,
  now = seconds(),
): Promise<CoreAuthContext | null> {
  const header = r.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer jbk_")) return null;
  const token = header.slice("Bearer ".length).trim();
  if (token.length < 24 || token.length > 160) {
    throw new ApiError(401, "INVALID_CREDENTIAL", "Invalid service API key.");
  }
  const keyHash = await sha256(token);
  const row = await e.DB.prepare(
    "SELECT * FROM bank_service_credentials WHERE key_hash = ?",
  )
    .bind(keyHash)
    .first<{
      id: string;
      owner_type: "member" | "company";
      owner_id: string;
      allowed_account_ids_json: string | null;
      scopes_json: string;
      max_transfer_cents: number;
      daily_budget_cents: number;
      state: "active" | "revoked";
      expires_at: number | null;
      created_by: string;
    }>();

  if (!row || row.state !== "active" || (row.expires_at !== null && row.expires_at <= now)) {
    throw new ApiError(401, "INVALID_CREDENTIAL", "This service API key is invalid, revoked, or expired.");
  }

  if (row.owner_type === "company") {
    const company = await e.DB.prepare(
      "SELECT state FROM economy_companies WHERE id = ?",
    )
      .bind(row.owner_id)
      .first<{ state: string }>();
    if (!company || company.state !== "active") {
      throw new ApiError(403, "COMPANY_INACTIVE", "This company is not active.");
    }
    const mgr = await e.DB.prepare(
      "SELECT 1 FROM economy_company_roles WHERE company_id = ? AND customer_id = ?",
    )
      .bind(row.owner_id, row.created_by)
      .first();
    if (!mgr) {
      throw new ApiError(403, "MANAGER_AUTHORITY_LOST", "The manager who issued this token no longer has company access.");
    }
  }

  await e.DB.prepare("UPDATE bank_service_credentials SET last_used_at = ?, usage_count = usage_count + 1 WHERE id = ?")
    .bind(now, row.id)
    .run();

  const scopes = new Set<string>(JSON.parse(row.scopes_json) as string[]);
  const allowedAccountIds = row.allowed_account_ids_json
    ? (JSON.parse(row.allowed_account_ids_json) as string[])
    : null;

  return {
    principalType: "service_credential",
    initiatorType: "service_app",
    initiatorId: row.id,
    actorCustomerId: null,
    isAdmin: false,
    ownerScope: { ownerType: row.owner_type, ownerId: row.owner_id },
    allowedAccountIds,
    scopes,
    credentialId: row.id,
    createdByCustomerId: row.created_by,
    maxTransferCents: row.max_transfer_cents,
    dailyBudgetCents: row.daily_budget_cents,
  };
}

export async function createServiceCredential(
  e: Env,
  auth: CoreAuthContext,
  input: Record<string, unknown>,
  now = seconds(),
) {
  requireScope(auth, "core:credentials:manage");
  if (!auth.actorCustomerId) {
    throw new ApiError(403, "SESSION_REQUIRED", "Create API credentials from an authenticated member or manager session.");
  }
  const ownerType = input.ownerType === "company" ? "company" : input.ownerType === "member" ? "member" : null;
  if (!ownerType) {
    throw new ApiError(400, "INVALID_FIELD", "ownerType must be 'member' or 'company'.");
  }
  const ownerId =
    ownerType === "member" && !input.ownerId
      ? auth.actorCustomerId
      : textField(input.ownerId, "ownerId", 128);
  await requireOwnerAccess(e, auth, ownerType, ownerId);

  const name = textField(input.name, "credential name", 120);
  if (!Array.isArray(input.scopes) || input.scopes.length === 0) {
    throw new ApiError(400, "INVALID_FIELD", "Provide at least one supported core scope.");
  }
  const scopes = [...new Set(input.scopes.map((s) => String(s)))].sort();
  for (const s of scopes) {
    if (!CORE_SCOPES.includes(s as CoreScope)) {
      throw new ApiError(400, "INVALID_SCOPE", `Unsupported scope: ${s}.`);
    }
    if ((s === "core:config:write" || s === "core:credentials:manage") && !auth.isAdmin) {
      throw new ApiError(403, "SCOPE_NOT_GRANTABLE", `Scope ${s} cannot be delegated to a service key.`);
    }
  }

  let allowedAccountIds: string[] | null = null;
  if (input.allowedAccountNumbers !== undefined && input.allowedAccountNumbers !== null) {
    if (!Array.isArray(input.allowedAccountNumbers) || input.allowedAccountNumbers.length === 0) {
      throw new ApiError(400, "INVALID_FIELD", "allowedAccountNumbers must be a non-empty array or null.");
    }
    const resolved: string[] = [];
    for (const rawNum of input.allowedAccountNumbers) {
      const num = textField(rawNum, "account number", 32).trim().toUpperCase();
      const row = await e.DB.prepare(
        "SELECT account_id FROM bank_account_registry WHERE account_number = ? AND owner_type = ? AND owner_id = ?",
      )
        .bind(num, ownerType, ownerId)
        .first<{ account_id: string }>();
      if (!row) {
        throw new ApiError(400, "INVALID_ACCOUNT", `Account ${num} does not belong to this owner.`);
      }
      resolved.push(row.account_id);
    }
    allowedAccountIds = [...new Set(resolved)];
  }

  const maxTransferCents = input.maxTransferCents === undefined ? 0 : Number(input.maxTransferCents);
  const dailyBudgetCents = input.dailyBudgetCents === undefined ? maxTransferCents : Number(input.dailyBudgetCents);
  if (
    !Number.isSafeInteger(maxTransferCents) ||
    maxTransferCents < 0 ||
    !Number.isSafeInteger(dailyBudgetCents) ||
    dailyBudgetCents < maxTransferCents
  ) {
    throw new ApiError(400, "INVALID_FIELD", "dailyBudgetCents must be an integer >= maxTransferCents >= 0.");
  }

  let expiresAt: number | null = null;
  if (input.expiresAt !== undefined && input.expiresAt !== null) {
    if (typeof input.expiresAt !== "number" || !Number.isSafeInteger(input.expiresAt) || input.expiresAt <= now) {
      throw new ApiError(400, "INVALID_FIELD", "expiresAt must be a future Unix timestamp.");
    }
    expiresAt = input.expiresAt;
  }

  const id = `cred_${crypto.randomUUID().replaceAll("-", "")}`;
  const secret = `jbk_live_${randomSecret(24)}`;
  const keyPrefix = secret.slice(0, 16);
  const keyHash = await sha256(secret);
  const description = typeof input.description === "string" ? input.description.trim().slice(0, 300) : "";

  const stmts: D1PreparedStatement[] = [
    e.DB.prepare(
      `INSERT INTO bank_service_credentials
        (id, name, description, key_prefix, key_hash, owner_type, owner_id, allowed_account_ids_json, scopes_json, max_transfer_cents, daily_budget_cents, state, expires_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    ).bind(
      id,
      name,
      description,
      keyPrefix,
      keyHash,
      ownerType,
      ownerId,
      allowedAccountIds ? JSON.stringify(allowedAccountIds) : null,
      JSON.stringify(scopes),
      maxTransferCents,
      dailyBudgetCents,
      expiresAt,
      auth.actorCustomerId,
      now,
    ),
    e.DB.prepare(
      "INSERT INTO audit_log (id, actor_id, action, target_id, details_json, created_at) VALUES (?, ?, 'core.credential.created', ?, ?, ?)",
    ).bind(
      `${id}:created`,
      auth.actorCustomerId,
      id,
      JSON.stringify({ ownerType, ownerId, scopes, maxTransferCents, dailyBudgetCents }),
      now,
    ),
  ];

  // Mirror company tokens with bank:company:* scopes into bank_company_app_grants
  // so legacy company transfer/refund spending tables and triggers enforce budgets without JoeAuth.
  const companyScopes = scopes.filter((s) => s.startsWith("bank:company:"));
  if (ownerType === "company" && companyScopes.length > 0) {
    const grantExpiry = expiresAt ?? PERMANENT_GRANT_EXPIRES_AT;
    const grantHash = await sha256(JSON.stringify({ id, ownerId, companyScopes, maxTransferCents, dailyBudgetCents, grantExpiry }));
    stmts.push(
      e.DB.prepare(
        `INSERT INTO bank_company_app_grants
          (id, company_id, source_client_id, granted_by, scopes_json, maximum_transfer_cents, daily_budget_cents, expires_at, created_at, state, terms_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      ).bind(
        id,
        ownerId,
        id,
        auth.actorCustomerId,
        JSON.stringify(companyScopes),
        maxTransferCents,
        dailyBudgetCents,
        grantExpiry,
        now,
        grantHash,
      ),
    );
  }

  await e.DB.batch(stmts);

  return {
    id,
    name,
    apiKey: secret,
    keyPrefix,
    ownerType,
    ownerId,
    scopes,
    allowedAccountIds,
    maxTransferCents,
    dailyBudgetCents,
    state: "active",
    expiresAt,
    createdAt: now,
  };
}

export async function listServiceCredentials(
  e: Env,
  auth: CoreAuthContext,
  filter?: { ownerType?: string | null; ownerId?: string | null },
) {
  requireScope(auth, "core:credentials:manage");
  let rows;
  if (filter?.ownerType && filter?.ownerId) {
    if (filter.ownerType !== "member" && filter.ownerType !== "company") {
      throw new ApiError(400, "INVALID_FIELD", "Invalid ownerType.");
    }
    await requireOwnerAccess(e, auth, filter.ownerType, filter.ownerId);
    rows = await e.DB.prepare(
      "SELECT id, name, key_prefix, owner_type, owner_id, allowed_account_ids_json, scopes_json, max_transfer_cents, daily_budget_cents, state, expires_at, created_at, last_used_at FROM bank_service_credentials WHERE owner_type = ? AND owner_id = ? ORDER BY created_at DESC LIMIT 100",
    )
      .bind(filter.ownerType, filter.ownerId)
      .all();
  } else if (auth.isAdmin) {
    rows = await e.DB.prepare(
      "SELECT id, name, key_prefix, owner_type, owner_id, allowed_account_ids_json, scopes_json, max_transfer_cents, daily_budget_cents, state, expires_at, created_at, last_used_at FROM bank_service_credentials ORDER BY created_at DESC LIMIT 100",
    ).all();
  } else if (auth.actorCustomerId) {
    rows = await e.DB.prepare(
      `SELECT id, name, key_prefix, owner_type, owner_id, allowed_account_ids_json, scopes_json, max_transfer_cents, daily_budget_cents, state, expires_at, created_at, last_used_at
       FROM bank_service_credentials
       WHERE (owner_type = 'member' AND owner_id = ?)
          OR (owner_type = 'company' AND owner_id IN (SELECT company_id FROM economy_company_roles WHERE customer_id = ?))
       ORDER BY created_at DESC LIMIT 100`,
    )
      .bind(auth.actorCustomerId, auth.actorCustomerId)
      .all();
  } else {
    throw new ApiError(403, "FORBIDDEN", "Provide ownerType and ownerId.");
  }

  return rows.results.map((r: Record<string, unknown>) => ({
    id: r.id,
    name: r.name,
    keyPrefix: r.key_prefix,
    ownerType: r.owner_type,
    ownerId: r.owner_id,
    allowedAccountIds: r.allowed_account_ids_json ? JSON.parse(String(r.allowed_account_ids_json)) : null,
    scopes: JSON.parse(String(r.scopes_json)),
    maxTransferCents: r.max_transfer_cents,
    dailyBudgetCents: r.daily_budget_cents,
    state: r.state,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
  }));
}

export async function revokeServiceCredential(
  e: Env,
  auth: CoreAuthContext,
  id: string,
  now = seconds(),
) {
  requireScope(auth, "core:credentials:manage");
  const row = await e.DB.prepare(
    "SELECT id, owner_type, owner_id, state FROM bank_service_credentials WHERE id = ?",
  )
    .bind(id)
    .first<{ id: string; owner_type: "member" | "company"; owner_id: string; state: string }>();
  if (!row) {
    throw new ApiError(404, "NOT_FOUND", "Service credential not found.");
  }
  await requireOwnerAccess(e, auth, row.owner_type, row.owner_id);
  if (row.state === "revoked") {
    return { id: row.id, state: "revoked" };
  }
  await e.DB.batch([
    e.DB.prepare("UPDATE bank_service_credentials SET state = 'revoked', revoked_at = ?, revoked_by = ? WHERE id = ?").bind(now, auth.initiatorId, id),
    e.DB.prepare("UPDATE bank_company_app_grants SET state = 'revoked' WHERE id = ? AND state = 'active'").bind(id),
    e.DB.prepare(
      "INSERT INTO audit_log (id, actor_id, action, target_id, details_json, created_at) VALUES (?, ?, 'core.credential.revoked', ?, '{}', ?)",
    ).bind(`${id}:revoked:${now}`, auth.initiatorId, id, now),
  ]);
  return { id: row.id, state: "revoked" };
}

export async function rotateServiceCredential(
  e: Env,
  auth: CoreAuthContext,
  id: string,
  now = seconds(),
) {
  requireScope(auth, "core:credentials:manage");
  if (!auth.actorCustomerId) {
    throw new ApiError(403, "SESSION_REQUIRED", "Rotate API credentials from an authenticated session.");
  }
  const old = await e.DB.prepare("SELECT * FROM bank_service_credentials WHERE id = ?")
    .bind(id)
    .first<{
      id: string;
      name: string;
      description: string;
      owner_type: "member" | "company";
      owner_id: string;
      allowed_account_ids_json: string | null;
      scopes_json: string;
      max_transfer_cents: number;
      daily_budget_cents: number;
      state: string;
      expires_at: number | null;
    }>();
  if (!old) throw new ApiError(404, "NOT_FOUND", "Service credential not found.");
  await requireOwnerAccess(e, auth, old.owner_type, old.owner_id);
  if (old.state !== "active") {
    throw new ApiError(409, "INVALID_STATE", "Only active credentials can be rotated.");
  }

  const newId = `cred_${crypto.randomUUID().replaceAll("-", "")}`;
  const secret = `jbk_live_${randomSecret(24)}`;
  const keyPrefix = secret.slice(0, 16);
  const keyHash = await sha256(secret);
  const scopes = JSON.parse(old.scopes_json) as string[];
  const companyScopes = scopes.filter((s) => s.startsWith("bank:company:"));

  const stmts: D1PreparedStatement[] = [
    e.DB.prepare("UPDATE bank_service_credentials SET state = 'revoked', revoked_at = ?, revoked_by = ? WHERE id = ?")
      .bind(now, auth.initiatorId, old.id),
    e.DB.prepare("UPDATE bank_company_app_grants SET state = 'revoked' WHERE id = ? AND state = 'active'")
      .bind(old.id),
    e.DB.prepare(
      `INSERT INTO bank_service_credentials
        (id, name, description, key_prefix, key_hash, owner_type, owner_id, allowed_account_ids_json, scopes_json, max_transfer_cents, daily_budget_cents, state, expires_at, created_by, created_at, rotated_from_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
    ).bind(
      newId,
      old.name,
      old.description ?? "",
      keyPrefix,
      keyHash,
      old.owner_type,
      old.owner_id,
      old.allowed_account_ids_json,
      old.scopes_json,
      old.max_transfer_cents,
      old.daily_budget_cents,
      old.expires_at,
      auth.actorCustomerId,
      now,
      old.id,
    ),
    e.DB.prepare(
      "INSERT INTO audit_log (id, actor_id, action, target_id, details_json, created_at) VALUES (?, ?, 'core.credential.rotated', ?, ?, ?)",
    ).bind(`${newId}:rotated`, auth.initiatorId, newId, JSON.stringify({ rotatedFromId: old.id }), now),
  ];

  if (old.owner_type === "company" && companyScopes.length > 0) {
    const grantExpiry = old.expires_at ?? PERMANENT_GRANT_EXPIRES_AT;
    const grantHash = await sha256(JSON.stringify({ id: newId, ownerId: old.owner_id, companyScopes, maxTransferCents: old.max_transfer_cents, dailyBudgetCents: old.daily_budget_cents, grantExpiry }));
    stmts.push(
      e.DB.prepare(
        `INSERT INTO bank_company_app_grants
          (id, company_id, source_client_id, granted_by, scopes_json, maximum_transfer_cents, daily_budget_cents, expires_at, created_at, state, terms_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      ).bind(newId, old.owner_id, newId, auth.actorCustomerId, JSON.stringify(companyScopes), old.max_transfer_cents, old.daily_budget_cents, grantExpiry, now, grantHash),
    );
  }

  await e.DB.batch(stmts);
  return {
    id: newId,
    rotatedFromId: old.id,
    name: old.name,
    apiKey: secret,
    keyPrefix,
    ownerType: old.owner_type,
    ownerId: old.owner_id,
    scopes,
    maxTransferCents: old.max_transfer_cents,
    dailyBudgetCents: old.daily_budget_cents,
    state: "active",
    expiresAt: old.expires_at,
    createdAt: now,
  };
}

export async function getTokenInfo(e: Env, auth: CoreAuthContext, now = seconds()) {
  if (!auth.credentialId) {
    throw new ApiError(401, "CREDENTIAL_REQUIRED", "Present a self-maintained Bearer jbk_... token.");
  }
  const row = await e.DB.prepare(
    "SELECT id, name, key_prefix, owner_type, owner_id, allowed_account_ids_json, scopes_json, max_transfer_cents, daily_budget_cents, state, expires_at, created_at, last_used_at, usage_count FROM bank_service_credentials WHERE id = ?",
  )
    .bind(auth.credentialId)
    .first<{
      id: string;
      name: string;
      key_prefix: string;
      owner_type: string;
      owner_id: string;
      allowed_account_ids_json: string | null;
      scopes_json: string;
      max_transfer_cents: number;
      daily_budget_cents: number;
      state: string;
      expires_at: number | null;
      created_at: number;
      last_used_at: number | null;
      usage_count: number;
    }>();
  if (!row) throw new ApiError(404, "NOT_FOUND", "Token not found.");
  const dayKey = calendar(now).dateKey;
  const coreSpent = await e.DB.prepare(
    "SELECT COALESCE(SUM(amount_cents), 0) AS n FROM bank_service_credential_spending WHERE credential_id = ? AND day_key = ?",
  )
    .bind(row.id, dayKey)
    .first<{ n: number }>();
  const appSpent = await e.DB.prepare(
    "SELECT COALESCE(SUM(amount_cents), 0) AS n FROM bank_company_app_spending WHERE grant_id = ? AND day_key = ?",
  )
    .bind(row.id, dayKey)
    .first<{ n: number }>();
  const dailySpentCents = Number(coreSpent?.n ?? 0) + Number(appSpent?.n ?? 0);
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.key_prefix,
    ownerType: row.owner_type,
    ownerId: row.owner_id,
    allowedAccountIds: row.allowed_account_ids_json ? JSON.parse(row.allowed_account_ids_json) : null,
    scopes: JSON.parse(row.scopes_json),
    maxTransferCents: row.max_transfer_cents,
    dailyBudgetCents: row.daily_budget_cents,
    dailySpentCents,
    dailyRemainingCents: Math.max(0, row.daily_budget_cents - dailySpentCents),
    state: row.state,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    usageCount: row.usage_count,
  };
}
