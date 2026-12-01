import type { Env, Customer } from "../env";
import { all, one, fail, operator } from "./core";
import { effectiveRules, permissions } from "./governance";
import { activeRestrictions, isCaseParty, assertNotRestricted } from "./enforcement";
import { fiscalCapacity } from "./fiscal";
import { seconds, calendar } from "../../../shared/economy/runtime";

export async function memberV2(e: Env, actor: Customer) {
  if (actor.status !== "active") fail("Use your active linked identity.", "MEMBER_REQUIRED", 403);
  const cases = await all(e, "SELECT c.* FROM financial_cases c WHERE (c.respondent_type='member' AND c.respondent_id=?) OR (c.respondent_type='company' AND EXISTS(SELECT 1 FROM economy_company_roles r WHERE r.company_id=c.respondent_id AND r.customer_id=?)) ORDER BY c.opened_at DESC", actor.id, actor.id);
  for (const c of cases) {
    await e.DB.prepare("INSERT INTO governance_access_log(id,actor_id,resource_type,resource_id,accessed_at) VALUES(?,?,'case',?,?)").bind(crypto.randomUUID(), actor.id, c.id, seconds()).run();
    c.entries = await all(e, "SELECT id,author_id,kind,body,created_at FROM case_entries WHERE case_id=? AND visibility='party' ORDER BY created_at,id", c.id);
    c.decisions = await all(e, "SELECT * FROM financial_decisions WHERE case_id=? ORDER BY decided_at,id", c.id);
    c.appeals = await all(e, "SELECT a.* FROM financial_appeals a JOIN financial_decisions d ON d.id=a.decision_id WHERE d.case_id=?", c.id);
    c.restrictions = await all(e, "SELECT * FROM financial_restrictions WHERE case_id=? ORDER BY starts_at,id", c.id);
  }
  return {
    cases,
    restitution: await all(e, "SELECT r.*,d.state AS decision_state,CASE WHEN (r.payer_type='member' AND r.payer_id=?) OR (r.payer_type='company' AND EXISTS(SELECT 1 FROM economy_company_roles m WHERE m.customer_id=? AND m.company_id=r.payer_id)) THEN 1 ELSE 0 END AS can_pay FROM restitution_orders r JOIN financial_decisions d ON d.id=r.decision_id WHERE (r.payer_type='member' AND r.payer_id=?) OR (r.recipient_type='member' AND r.recipient_id=?) OR EXISTS(SELECT 1 FROM economy_company_roles m WHERE m.customer_id=? AND ((r.payer_type='company' AND m.company_id=r.payer_id) OR (r.recipient_type='company' AND m.company_id=r.recipient_id))) ORDER BY ordered_at DESC", actor.id, actor.id, actor.id, actor.id, actor.id),
    reports: await all(e, "SELECT id,subject,created_at,state FROM financial_reports WHERE reporter_id=? ORDER BY created_at DESC", actor.id),
    work: await all(e, "SELECT w.*,c.display_name AS company_name FROM company_work_agreements w JOIN economy_companies c ON c.id=w.company_id WHERE w.employee_id=? ORDER BY w.offered_at DESC", actor.id),
    bills: await all(e, `SELECT b.*,d.notice_at,d.appeal_deadline,d.state AS decision_state,
      (SELECT COALESCE(SUM(amount_cents),0) FROM fine_payments WHERE bill_id=b.id) AS collected_cents,
      (SELECT COALESCE(SUM(amount_cents),0) FROM fine_refunds WHERE bill_id=b.id AND state='paid') AS refunded_cents
      FROM financial_bill_items b JOIN financial_decisions d ON d.id=b.decision_id WHERE
      (b.debtor_type='member' AND b.debtor_id=?) OR (b.debtor_type='company' AND EXISTS(SELECT 1 FROM economy_company_roles r WHERE r.company_id=b.debtor_id AND r.customer_id=?)) ORDER BY d.decided_at DESC`, actor.id, actor.id),
    assistance: await all(e, "SELECT id,purpose,period_key,amount_cents,state,program_key FROM fiscal_budgets WHERE recipient_type='member' AND recipient_id=? ORDER BY proposed_at DESC", actor.id),
    restrictions: await activeRestrictions({ e, now: seconds() }, "member", actor.id),
    effectiveRules: (await effectiveRules(e, seconds())).map((r) => ({ id: r.id, layer: r.layer, version: r.version })),
  };
}
export async function companyV2(e: Env, actor: Customer, id: string) {
  if (!await one(e, "SELECT 1 FROM economy_company_roles WHERE company_id=? AND customer_id=?", id, actor.id)) fail("Company management permission is required.", "MANAGER_REQUIRED", 403);
  await e.DB.prepare("INSERT INTO governance_access_log(id,actor_id,resource_type,resource_id,accessed_at) VALUES(?,?,'company',?,?)").bind(crypto.randomUUID(), actor.id, id, seconds()).run();
  return {
    work: await all(e, "SELECT w.*,c.display_name AS employee_name FROM company_work_agreements w JOIN bank_customers c ON c.id=w.employee_id WHERE w.company_id=? ORDER BY offered_at DESC", id),
    contracts: await all(e, "SELECT c.*,b.display_name AS buyer_name,s.display_name AS seller_name FROM business_contracts c JOIN economy_companies b ON b.id=c.buyer_company_id JOIN economy_companies s ON s.id=c.seller_company_id WHERE c.buyer_company_id=? OR c.seller_company_id=? ORDER BY offered_at DESC", id, id),
    invoices: await all(e, "SELECT i.*,c.title,c.buyer_company_id,c.seller_company_id,c.terms_hash,r.state AS refund_state FROM business_invoices i JOIN business_contracts c ON c.id=i.contract_id LEFT JOIN business_refunds r ON r.invoice_id=i.id WHERE c.buyer_company_id=? OR c.seller_company_id=? ORDER BY issued_at DESC", id, id),
    procurement: await all(e, "SELECT b.*,r.state AS refund_state FROM fiscal_budgets b LEFT JOIN procurement_refunds r ON r.budget_id=b.id WHERE b.purpose='procurement' AND b.recipient_id=? ORDER BY proposed_at DESC", id),
    counterparties: await all(e, "SELECT id,display_name FROM economy_companies WHERE state='active' ORDER BY display_name"),
    effectiveRules: (await effectiveRules(e, seconds())).map((r) => ({ id: r.id, layer: r.layer, version: r.version, config: JSON.parse(r.config_json) })),
  };
}
export async function consoleV2(e: Env, actor: Customer) {
  operator(actor);
  await assertNotRestricted({ e, now:seconds() }, "member", actor.id, "administrative");
  const grants = await all(e, "SELECT permission FROM governance_grants WHERE actor_id=? AND revoked_at IS NULL", actor.id), allowed = grants.map((g) => String(g.permission));
  const has = (...names: string[]) => names.some((n) => allowed.includes(n));
  const cases = has("case.read", "case.investigate", "case.decide", "case.appeal", "case.hold", "fine.collect", "fine.refund") ? await all(e, "SELECT * FROM financial_cases ORDER BY opened_at DESC LIMIT 100") : [];
  for (const c of cases) {
    const fullCase = has("case.read", "case.investigate", "case.decide", "case.appeal", "case.hold");
    c.entries = fullCase ? await all(e, "SELECT * FROM case_entries WHERE case_id=? ORDER BY created_at,id", c.id) : [];
    if (!fullCase) { delete c.allegations; delete c.evidence_summary; delete c.counter_evidence; delete c.report_id; delete c.conduct_reference; delete c.conduct_at; }
    c.decisions = await all(e, "SELECT * FROM financial_decisions WHERE case_id=? ORDER BY decided_at", c.id);
    if (!fullCase) c.decisions = c.decisions.map(({ findings, evidence, scope_json, original_scope_json, ...d }: Record<string, unknown>) => d);
    c.appeals = fullCase ? await all(e, "SELECT a.* FROM financial_appeals a JOIN financial_decisions d ON d.id=a.decision_id WHERE d.case_id=?", c.id) : [];
    c.restrictions = await all(e, "SELECT * FROM financial_restrictions WHERE case_id=?", c.id);
    if (!fullCase) c.restrictions = c.restrictions.map(({reasons,...r}:Record<string,unknown>)=>r);
    c.bills = await all(e, "SELECT b.*,(SELECT COALESCE(SUM(amount_cents),0) FROM fine_payments WHERE bill_id=b.id) AS collected_cents FROM financial_bill_items b WHERE case_id=?", c.id);
    await e.DB.prepare("INSERT INTO governance_access_log(id,actor_id,resource_type,resource_id,accessed_at) VALUES(?,?,'case',?,?)").bind(crypto.randomUUID(), actor.id, c.id, seconds()).run();
  }
  return { permissions: allowed, supportedPermissions: permissions, administrator: actor.role === "administrator",
    rules: has("rules.edit", "rules.approve", "rules.publish") ? await all(e, "SELECT * FROM rule_versions ORDER BY layer,version DESC") : [],
    work: has("company.payroll.approve") ? await all(e, "SELECT w.*,c.display_name AS company_name,m.display_name AS employee_name FROM company_work_agreements w JOIN economy_companies c ON c.id=w.company_id JOIN bank_customers m ON m.id=w.employee_id ORDER BY offered_at DESC LIMIT 100") : [],
    contracts: has("company.contract.approve") ? await all(e, "SELECT * FROM business_contracts ORDER BY offered_at DESC LIMIT 100") : [],
    budgets: has("fiscal.approve", "fiscal.pay") ? await all(e, "SELECT * FROM fiscal_budgets ORDER BY proposed_at DESC LIMIT 100") : [],
    clearing: has("clearing.classify", "clearing.approve") ? await all(e, "SELECT * FROM clearing_attributions ORDER BY classified_at DESC LIMIT 100") : [],
    clearingReturns: has("clearing.classify", "clearing.approve") ? await all(e, "SELECT * FROM clearing_returns ORDER BY rowid DESC LIMIT 100") : [],
    reports: has("case.read", "case.investigate") ? await all(e, "SELECT * FROM financial_reports ORDER BY created_at DESC LIMIT 100") : [],
    fineRefunds: has("fine.refund") ? await all(e, "SELECT * FROM fine_refunds WHERE state='pending'") : [],
    restitution: has("case.decide", "fine.collect") ? await all(e, "SELECT * FROM restitution_orders ORDER BY ordered_at DESC LIMIT 100") : [],
    cases, capacity: await fiscalCapacity({ e }),
    companies: await all(e, "SELECT id,display_name FROM economy_companies ORDER BY display_name"),
    staff: await all(e, "SELECT id,display_name,role FROM bank_customers WHERE role IN ('operator','administrator') AND status='active' ORDER BY display_name"),
    dueJobs: await all(e, "SELECT j.*,a.outcome,a.error_code FROM due_period_jobs j LEFT JOIN economy_job_attempts a ON a.queue=j.queue AND a.item_id=j.subject_id||':'||j.period_key WHERE j.state='due' AND j.period_key<? ORDER BY j.period_key,j.subject_id LIMIT 100", calendar().weekKey),
  };
}
