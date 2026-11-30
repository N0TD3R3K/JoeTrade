import type { Env } from "../env";
import { all, one, fail, type Context } from "./core";
import { activeRestrictions } from "./enforcement";
import { permission, independent, v2Installed } from "./governance";
export async function restrictedCash(e: Env, accountId: string, posted: number, now: number) {
  if (!await v2Installed(e)) return 0;
  const rows = await all(e, `SELECT r.amount_cents FROM cash_restriction_rules r LEFT JOIN financial_decisions d ON d.id=r.decision_id
    WHERE r.account_id=? AND r.starts_at<=? AND (r.expires_at IS NULL OR r.expires_at>?) AND (r.decision_id IS NULL OR d.appeal_deadline<=?)`, accountId, now, now, now);
  return Math.min(posted, rows.reduce((n, r) => n + (r.amount_cents ?? posted), 0));
}
export async function obligationExceptions(c: Context, type: "member" | "company", subjectId: string, source: string, amount: number): Promise<string[] | null> {
  const restrictions = (await activeRestrictions(c, type, subjectId)).filter((r) => ["cash", "all_assets", "corporate"].includes(r.scope) && (!r.asset_id || r.asset_id === "cash"));
  if (!restrictions.length) return [];
  const balance = await one(c.e, type === "company" ? "SELECT * FROM company_spending_balances WHERE company_id=?" : "SELECT * FROM account_balances WHERE customer_id=? AND account_kind='transaction'", subjectId);
  if (!balance) return null;
  const ids: string[] = []; let unexcepted = 0;
  for (const r of restrictions) {
    const exception = await one(c.e, "SELECT id FROM restriction_exceptions WHERE restriction_id=? AND source_reference=? AND amount_cents=? AND expires_at>=? AND ledger_id IS NULL", r.id, source, amount, c.now);
    if (exception) ids.push(exception.id);
    else if (r.scope === "corporate") return null;
    else unexcepted += r.amount_cents ?? balance!.posted_cents;
  }
  if (!balance || balance.available_cents - amount < Math.min(balance.posted_cents, unexcepted)) return null;
  return ids;
}
export const paymentExceptions = (c: Context, companyId: string, source: string, amount: number) => obligationExceptions(c, "company", companyId, source, amount);
export async function companyPaymentAuthority(c: Context, companyId: string, source: string) {
  const manager = await one(c.e, "SELECT 1 FROM economy_company_roles WHERE company_id=? AND customer_id=?", companyId, c.actor.id);
  if (c.actor.role === "member" || manager) {
    if (!manager) fail("A company representative must authorize the payment.", "MANAGER_REQUIRED", 403);
  } else {
    await permission(c.e, c.actor, "case.hold", c.now); await independent(c, companyId);
    if (!await one(c.e, "SELECT 1 FROM restriction_exceptions x JOIN financial_restrictions r ON r.id=x.restriction_id WHERE r.subject_type='company' AND r.subject_id=? AND x.source_reference=? AND x.expires_at>=? AND x.ledger_id IS NULL", companyId, source, c.now)) fail("Staff need an exact supervised exception for this obligation.", "PAYMENT_EXCEPTION_REQUIRED");
  }
}
