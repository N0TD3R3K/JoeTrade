import type { Env } from "../env";
import { ApiError, textField } from "../http";
import { seconds } from "../../../shared/economy/runtime";
import { getAccountByNumber, getPrimaryAccount } from "../transactions/accounts";
import { requireOwnerAccess, type CoreAuthContext } from "../transactions/service-auth";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLocalEnv(e: Env): boolean {
  return e.ENVIRONMENT === "local";
}

export function normalizeOrigin(raw: string, allowHttpLocal: boolean): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiError(400, "INVALID_ORIGIN", `Invalid origin URL: ${raw}`);
  }
  if (url.protocol !== "https:" && !(allowHttpLocal && url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))) {
    throw new ApiError(400, "INVALID_ORIGIN", `Origin must use HTTPS: ${raw}`);
  }
  return url.origin;
}

export function assertAllowedOriginUrl(rawUrl: string, allowedOrigins: string[], allowHttpLocal: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ApiError(400, "INVALID_URL", `Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "https:" && !(allowHttpLocal && parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname))) {
    throw new ApiError(400, "INVALID_URL", `URL must use HTTPS: ${rawUrl}`);
  }
  if (!allowedOrigins.includes(parsed.origin)) {
    throw new ApiError(403, "ORIGIN_NOT_ALLOWED", `Origin ${parsed.origin} is not in the merchant's allowed origins.`);
  }
  return parsed.href;
}

export interface MerchantRow {
  company_id: string;
  default_settlement_account_id: string;
  display_name: string;
  support_url: string;
  allowed_redirect_origins_json: string;
  allowed_embed_origins_json: string;
  status: "active" | "suspended";
  created_at: number;
  updated_at: number;
}

export function formatMerchant(r: MerchantRow) {
  return {
    companyId: r.company_id,
    defaultSettlementAccountId: r.default_settlement_account_id,
    displayName: r.display_name,
    supportUrl: r.support_url,
    allowedRedirectOrigins: JSON.parse(r.allowed_redirect_origins_json) as string[],
    allowedEmbedOrigins: JSON.parse(r.allowed_embed_origins_json) as string[],
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function getMerchantRow(e: Env, companyId: string): Promise<MerchantRow | null> {
  return e.DB.prepare("SELECT * FROM gateway_merchants WHERE company_id = ?")
    .bind(companyId)
    .first<MerchantRow>();
}

export async function getMerchantProfile(e: Env, auth: CoreAuthContext, companyId: string) {
  await requireOwnerAccess(e, auth, "company", companyId);
  const row = await getMerchantRow(e, companyId);
  if (!row) {
    throw new ApiError(404, "MERCHANT_NOT_CONFIGURED", "Gateway merchant profile has not been set up for this company.");
  }
  return formatMerchant(row);
}

export async function upsertMerchantProfile(
  e: Env,
  auth: CoreAuthContext,
  companyId: string,
  input: Record<string, unknown>,
  now = seconds(),
) {
  await requireOwnerAccess(e, auth, "company", companyId);
  const company = await e.DB.prepare(
    "SELECT id, display_name FROM economy_companies WHERE id = ? AND state = 'active'",
  )
    .bind(companyId)
    .first<{ id: string; display_name: string }>();
  if (!company) {
    throw new ApiError(404, "COMPANY_NOT_FOUND", "Active company not found.");
  }

  let accountId: string;
  if (input.defaultSettlementAccountNumber) {
    const acct = await getAccountByNumber(e, textField(input.defaultSettlementAccountNumber, "defaultSettlementAccountNumber", 32));
    if (!acct || acct.owner_type !== "company" || acct.owner_id !== companyId || acct.status === "closed") {
      throw new ApiError(400, "INVALID_ACCOUNT", "Settlement account must be an open account owned by this company.");
    }
    accountId = acct.account_id;
  } else {
    const primary = await getPrimaryAccount(e, "company", companyId);
    if (!primary) {
      throw new ApiError(409, "ACCOUNT_NOT_READY", "Company has no primary operating account.");
    }
    accountId = primary.account_id;
  }

  const displayName = textField(input.displayName ?? company.display_name, "displayName", 120);
  const supportUrl = typeof input.supportUrl === "string" && input.supportUrl.trim() ? input.supportUrl.trim().slice(0, 300) : "";
  const local = isLocalEnv(e);

  const redirectOrigins = Array.isArray(input.allowedRedirectOrigins)
    ? [...new Set(input.allowedRedirectOrigins.map((o) => normalizeOrigin(String(o), local)))]
    : [];
  const embedOrigins = Array.isArray(input.allowedEmbedOrigins)
    ? [...new Set(input.allowedEmbedOrigins.map((o) => normalizeOrigin(String(o), local)))]
    : [];

  await e.DB.prepare(
    `INSERT INTO gateway_merchants
      (company_id, default_settlement_account_id, display_name, support_url, allowed_redirect_origins_json, allowed_embed_origins_json, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
     ON CONFLICT (company_id) DO UPDATE SET
       default_settlement_account_id = excluded.default_settlement_account_id,
       display_name = excluded.display_name,
       support_url = excluded.support_url,
       allowed_redirect_origins_json = excluded.allowed_redirect_origins_json,
       allowed_embed_origins_json = excluded.allowed_embed_origins_json,
       updated_at = excluded.updated_at`,
  )
    .bind(
      companyId,
      accountId,
      displayName,
      supportUrl,
      JSON.stringify(redirectOrigins),
      JSON.stringify(embedOrigins),
      now,
      now,
    )
    .run();

  return formatMerchant((await getMerchantRow(e, companyId))!);
}
