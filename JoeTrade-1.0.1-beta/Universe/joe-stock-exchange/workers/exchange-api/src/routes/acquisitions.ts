import type { Env } from "../env";
import { requireUser, isTradingMember, type SessionUser } from "../lib/auth";
import { bank } from "../lib/banking-client";
import { execute, digest, s, type Statement } from "../lib/financial-operations";
import { acquisition, saleBasis } from "../lib/cost-basis";
import { HttpError, json, readJson } from "../lib/http";
import { allocate } from "../../../../../shared/economy/runtime";
import { acquisitionPreview } from "../../../../../shared/economy/blueprint-v2";
type Row = Record<string, any>;
const query = async (e: Env, sql: string, ...args: (string | number)[]) => (await e.DB.prepare(sql).bind(...args).all<Row>()).results;
const first = async (e: Env, sql: string, ...args: (string | number)[]) => e.DB.prepare(sql).bind(...args).first<Row>();
function fail(message: string, code = "ACQUISITION_NOT_ALLOWED"): never { throw new HttpError(409, code, message); }
async function snapshot(e: Env, user: SessionUser, assetId: string) {
  const asset = await first(e, "SELECT id,ticker,name,developer_user_id FROM assets WHERE id=? AND asset_type='stock' AND active=1", assetId);
  if (!asset) fail("Choose an active company.");
  const holdings = await query(e, "SELECT h.user_id,h.holding_kind,h.quantity,h.reserved_quantity,h.frozen_quantity,u.bank_customer_id,u.username FROM holdings h JOIN users u ON u.id=h.user_id WHERE h.asset_id=? AND h.quantity>0 ORDER BY h.user_id,h.holding_kind", assetId);
  if (!holdings.length || holdings.some((h) => h.user_id === "usr-joese-issuer" || !h.bank_customer_id || h.reserved_quantity > 0)) fail("Resolve reserved shares and system-inventory rights before a whole-company acquisition.");
  if (await first(e, "SELECT 1 FROM orders WHERE asset_id=? AND status IN ('open','partially_filled') LIMIT 1", assetId)) fail("Cancel outstanding company orders before obtaining an acquisition quote.");
  const profile = await bank<Row>(e, `/economy/companies/${encodeURIComponent(assetId)}?actor=${encodeURIComponent(user.bankCustomerId!)}`);
  const policy = await bank<Row>(e, "/economy/acquisition-policy");
  if (!policy.enabled || policy.consent !== "all_owners") fail("Acquisition governance must be approved and effective before quoting.", "ACQUISITION_POLICY_REQUIRED");
  if (!Number.isSafeInteger(policy.quoteMaximumSeconds) || policy.quoteMaximumSeconds < 1) fail("Approve the quote-validity policy.");
  const cash = profile.operatingCents, locked = profile.lockedCapitalCents, liabilities = profile.liabilitiesCents, contingent = profile.contingentLiabilitiesCents;
  if (![cash, locked, liabilities, contingent, profile.committedCents].every(Number.isSafeInteger)) fail("Reconcile the company's cash and liability disclosures before a quote.");
  return { asset, holdings, operatingCents: cash, lockedCapitalCents: locked, liabilitiesCents: liabilities, contingentLiabilitiesCents:contingent, committedCents: profile.committedCents,
    priceCents: acquisitionPreview(locked, policy.liabilityAdjusted ? Math.max(0, cash - liabilities) : cash), policy };
}
export async function handleAcquisitions(r: Request, u: URL, e: Env, authenticated?: SessionUser): Promise<Response | null> {
  if (!u.pathname.startsWith("/v1/acquisitions")) return null;
  const user = authenticated ?? await requireUser(r, e);
  if (!isTradingMember(user) || !user.bankCustomerId) throw new HttpError(403, "MEMBER_REQUIRED", "Use a linked member identity.");
  if (r.method === "GET" && u.pathname === "/v1/acquisitions") {
    const quotes = await query(e, "SELECT * FROM company_acquisition_quotes WHERE buyer_id=? OR proposer_id=? OR EXISTS(SELECT 1 FROM json_each(json_extract(snapshot_json,'$.holdings')) h WHERE json_extract(h.value,'$.user_id')=?) ORDER BY created_at DESC LIMIT 100", user.id, user.id, user.id);
    for (const q of quotes) { q.snapshot = JSON.parse(q.snapshot_json); delete q.snapshot_json; q.consents = await query(e, "SELECT user_id,accepted_at FROM company_acquisition_consents WHERE quote_id=?", q.id); }
    return json(quotes);
  }
  if (r.method !== "POST") throw new HttpError(404, "NOT_FOUND", "Unknown acquisition route.");
  const body = await readJson<Row>(r), key = r.headers.get("idempotency-key") ?? "", now = Math.floor(Date.now() / 1000);
  if (u.pathname === "/v1/acquisitions") return json(await execute(e, user.id, key, { route: u.pathname, body }, async (id) => {
    if (typeof body.companyId !== "string") fail("Choose a company.");
    const asset = await first(e, "SELECT developer_user_id FROM assets WHERE id=?", body.companyId);
    if (asset?.developer_user_id !== user.id && !await first(e, "SELECT 1 FROM company_product_roles WHERE asset_id=? AND user_id=? AND role='manager' AND revoked_at IS NULL", body.companyId, user.id)) fail("An authorized company manager must propose the sale.");
    const buyer = await first(e, "SELECT id,username,bank_customer_id FROM users WHERE (id=? OR username=? COLLATE NOCASE) AND (role='member' OR (joe_auth_user_id IS NOT NULL AND bank_customer_id IS NOT NULL)) AND status='active'", String(body.buyer), String(body.buyer));
    if (!buyer?.bank_customer_id || buyer.id === user.id) fail("Choose a different eligible buyer.");
    const view = await snapshot(e, user, body.companyId);
    if (view.holdings.some((h) => h.user_id === buyer.id)) fail("This whole-company template requires an external buyer. Partial/control acquisitions need their own approved terms.");
    const termsHash = await digest(JSON.stringify({ view, buyer: buyer.id })), expires = Number(body.expiresAt);
    if (!Number.isSafeInteger(expires) || expires <= now || expires > now + view.policy.quoteMaximumSeconds) fail("Choose an expiry within the effective quote-validity limit.");
    return { bank: { action: "noop" }, statements: [s("INSERT INTO company_acquisition_quotes(id,asset_id,proposer_id,buyer_id,snapshot_json,terms_hash,rule_id,expires_at,created_at,state) VALUES(?,?,?,?,?,?,?,?,?,'quoted')", id, body.companyId, user.id, buyer.id, JSON.stringify({ ...view, buyer, proposerBankCustomerId: user.bankCustomerId }), termsHash, view.policy.ruleId, expires, now)], response: { id, state: "quoted", termsHash } };
  }));
  const match = /^\/v1\/acquisitions\/([^/]+)\/(consent|settle|cancel)$/.exec(u.pathname);
  if (!match) throw new HttpError(404, "NOT_FOUND", "Unknown acquisition action.");
  return json(await execute(e, user.id, key, { route: u.pathname, body }, async (id) => {
    const quote = await first(e, "SELECT * FROM company_acquisition_quotes WHERE id=? AND state='quoted'", match[1]);
    if (!quote || quote.expires_at <= now) fail("This quote is expired or already resolved. Obtain a fresh quote.");
    const view = JSON.parse(quote.snapshot_json), owners = [...new Set<string>(view.holdings.map((h: Row) => h.user_id))];
    if (!owners.includes(user.id) && user.id !== quote.buyer_id && user.id !== quote.proposer_id) throw new HttpError(403, "ACQUISITION_PRIVATE", "This offer is private to its parties.");
    if (match[2] === "cancel") {
      if (user.id !== quote.proposer_id && user.id !== quote.buyer_id) fail("The proposer or buyer can withdraw this offer.");
      return { bank: { action: "noop" }, statements: [s("UPDATE company_acquisition_quotes SET state='cancelled' WHERE id=?", quote.id)], response: { id: quote.id, state: "cancelled" } };
    }
    const current = await snapshot(e, user, quote.asset_id), currentHash = await digest(JSON.stringify({ view: current, buyer: quote.buyer_id }));
    // The stored hash excludes the display-only buyer object, exactly as at quote creation.
    if (currentHash !== quote.terms_hash) fail("Cash, liabilities, ownership or policy changed. All parties must consent to a new quote.", "ACQUISITION_SNAPSHOT_CHANGED");
    if (match[2] === "consent") {
      if ((!owners.includes(user.id) && user.id !== quote.buyer_id) || body.termsHash !== quote.terms_hash || body.consent !== true) fail("The buyer or actual owner must accept the exact disclosed quote.");
      return { bank: { action: "noop" }, statements: [s("INSERT OR IGNORE INTO company_acquisition_consents(quote_id,user_id,terms_hash,accepted_at) VALUES(?,?,?,?)", quote.id, user.id, quote.terms_hash, now)], response: { id: quote.id, state: "consented" } };
    }
    if (user.id !== quote.buyer_id) fail("Only the buyer can confirm the final funded acquisition.");
    if (body.consent !== true || body.termsHash !== quote.terms_hash) fail("The buyer must explicitly confirm the exact funded acquisition.");
    const accepted = await query(e, "SELECT user_id FROM company_acquisition_consents WHERE quote_id=? AND terms_hash=?", quote.id, quote.terms_hash);
    if ([...owners, quote.buyer_id].some((owner) => !accepted.some((a) => a.user_id === owner))) fail("Every actual owner and the buyer must consent before settlement.");
    const weights = owners.map((owner) => ({ id: owner, weight: view.holdings.filter((h: Row) => h.user_id === owner).reduce((n: number, h: Row) => n + Math.round(h.quantity * 100), 0) }));
    const distribution = allocate(view.priceCents, weights), effects: Statement[] = [], sellers: Row[] = [];
    for (const part of distribution) {
      const rows = view.holdings.filter((h: Row) => h.user_id === part.id), share = allocate(part.amount, rows.map((h: Row) => ({ id: h.holding_kind, weight: Math.round(h.quantity * 100) })));
      sellers.push({ customerId: rows[0].bank_customer_id, amountCents: part.amount });
      for (const row of rows) effects.push(...await saleBasis(e, part.id, row.bank_customer_id, quote.asset_id, row.holding_kind, row.quantity, share.find((x) => x.id === row.holding_kind)!.amount, `${id}:${part.id}:${row.holding_kind}`, id));
    }
    const quantity = view.holdings.reduce((n: number, h: Row) => n + h.quantity, 0);
    effects.push(s("UPDATE holdings SET quantity=0,frozen_quantity=0,reserved_quantity=0 WHERE asset_id=?", quote.asset_id),
      s("INSERT INTO holdings(id,user_id,asset_id,holding_kind,quantity,frozen_quantity,average_cost_cents) VALUES(?,?,?,'shareholding',?,?,?) ON CONFLICT(user_id,asset_id,holding_kind) DO UPDATE SET quantity=excluded.quantity,frozen_quantity=excluded.frozen_quantity,reserved_quantity=0,average_cost_cents=excluded.average_cost_cents", `${id}:buyer`, user.id, quote.asset_id, quantity, quantity, Math.round(view.priceCents / quantity)),
      acquisition(user.id, quote.asset_id, "shareholding", quantity, view.priceCents, `${id}:buyer`),
      s("UPDATE assets SET developer_user_id=? WHERE id=?", user.id, quote.asset_id),
      s("UPDATE company_product_roles SET revoked_at=? WHERE asset_id=? AND revoked_at IS NULL", now, quote.asset_id),
      s("UPDATE company_acquisition_quotes SET state='complete',settlement_operation=? WHERE id=?", id, quote.id));
    return { bank: { action: "acquisition", customer_id: user.bankCustomerId, input: { companyId: quote.asset_id, ruleId: quote.rule_id, quoteHash: quote.terms_hash, priceCents: view.priceCents, snapshot: view, sellers } }, statements: effects, response: { id: quote.id, state: "complete" } };
  }));
}
