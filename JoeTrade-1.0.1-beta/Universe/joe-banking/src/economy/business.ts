import { sha256 } from "../http";
import { calendar, weekBounds, roundRatio, allocate, newYorkWall, addCalendarDays, wallToSeconds } from "../../../shared/economy/runtime";
import { account, add, all, one, fail, str, integer, requireManager, post, income, type Context, type Input, type Row } from "./core";
import { feature, independent, permission, v2Installed } from "./governance";
import { companyPaymentAuthority, paymentExceptions } from "./restrictions";

const cash = (c: Context, id: string) => one(c.e, "SELECT * FROM company_spending_balances WHERE company_id=?", id);
export function companyCommitment(c: Context, companyId: string, kind: string, reference: string, amount: number) {
  const id = `${kind}:${reference}`;
  add(c, "INSERT INTO company_cash_commitments(id,company_id,kind,source_reference,amount_cents,created_at) VALUES(?,?,?,?,?,?)", id, companyId, kind, reference, amount, c.now);
  return id;
}
async function managed(c: Context, id: string) { await requireManager(c, id); return id; }
async function contractParty(c: Context, contract: Row, side: "buyer" | "seller") {
  return managed(c, contract[`${side}_company_id`]);
}
export async function businessAction(c: Context, action: string, b: Input): Promise<unknown> {
  if (action === "work.pool") {
    const rule=await feature(c,"capitalPayroll"),companyId=await managed(c,str(b.companyId)),total=integer(b.amountCents,"fixed work pool",1,integer(rule.config.capitalPayrollMaximumCents,"approved payroll cap",1));
    const employees=await all(c.e,"SELECT a.* FROM company_employee_agreements a WHERE a.company_id=? AND a.state='accepted' ORDER BY employee_id",companyId);
    if (!employees.length || new Set(employees.map((a)=>a.employee_id)).size!==employees.length || employees.reduce((n,a)=>n+a.allocation_bps,0)!==10000) fail("Accepted employee weights must total exactly 100%; missing weights are never silently normalized.");
    if ((await cash(c,companyId))!.spendable_cents<total) fail("The complete offered work pool cannot be funded after existing commitments.");
    const parts=allocate(total,employees.map((a)=>({id:a.employee_id,weight:a.allocation_bps}))),offers:unknown[]=[];
    for (const part of parts.filter((p)=>p.amount>0)) offers.push(await businessAction({...c,id:`${c.id}:employee:${part.id}`},"work.offer",{...b,companyId,employeeId:part.id,amountCents:part.amount,description:`${str(b.description,"genuine work and pool terms",2500)}\nPool reference: ${c.id}; exact accepted employee weight allocation.`}));
    return {id:c.id,state:"offered",totalCents:total,offers};
  }
  if (action === "work.offer") {
    const rule = await feature(c, "capitalPayroll"), companyId = await managed(c, str(b.companyId));
    const lookup = str(b.employeeId), found = await one(c.e, "SELECT id FROM bank_customers WHERE id=? OR username=? COLLATE NOCASE", lookup, lookup), employee = await account(c.e, found?.id ?? lookup);
    const source = b.sourceType === "revenue" ? "revenue" : b.sourceType === "operating_capital" ? "operating_capital" : fail("Choose the payroll funding source.");
    const maximum = integer(rule.config.capitalPayrollMaximumCents, "approved payroll contract cap", 1), amount = integer(b.amountCents, "fixed wage", 1, maximum);
    const starts = integer(b.startsAt, "work start", 0), ends = integer(b.endsAt, "work end", starts + 1), due = integer(b.dueAt, "payment due time", ends);
    const description = str(b.description, "genuine work and payment terms", 3000), hash = await sha256(JSON.stringify({ companyId, employee: employee.customer_id, source, amount, starts, ends, due, description, rule: rule.id }));
    if (await one(c.e, "SELECT 1 FROM company_work_agreements WHERE company_id=? AND employee_id=? AND starts_at=? AND ends_at=? AND state!='declined'", companyId, employee.customer_id, starts, ends)) fail("This employee already has an agreement for the exact work period. Amend through a reviewed replacement, not a duplicate payment.");
    add(c, "INSERT INTO company_work_agreements(id,company_id,employee_id,source_type,amount_cents,starts_at,ends_at,due_at,description,terms_hash,rule_id,offered_by,offered_at,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'offered')", c.id, companyId, employee.customer_id, source, amount, starts, ends, due, description, hash, rule.id, c.actor.id, c.now);
    return { id: c.id, termsHash: hash, state: "offered" };
  }
  if (action.startsWith("work.")) {
    const work = await one(c.e, "SELECT * FROM company_work_agreements WHERE id=?", str(b.id));
    if (!work) fail("Select an existing work agreement.");
    if (action === "work.approve") {
      await permission(c.e, c.actor, "company.payroll.approve", c.now);
      await independent(c, work.company_id, [work.offered_by, work.employee_id]);
      if (work.state !== "offered") fail("Only an offered agreement can be approved.");
      await feature(c, "capitalPayroll");
      if ((await cash(c, work.company_id))!.spendable_cents < work.amount_cents) fail("The company cannot fund this new payroll promise.");
      add(c, "UPDATE company_work_agreements SET state='approved',approved_by=?,approved_at=?,evidence=? WHERE id=?", c.actor.id, c.now, str(b.evidence, "budget/work review evidence", 3000), work.id);
      return { id: work.id, state: "approved" };
    }
    if (action === "work.accept" || action === "work.decline") {
      if (c.actor.id !== work.employee_id || work.state !== "approved" || b.termsHash !== work.terms_hash || b.consent !== true) fail("The named employee must accept the exact independently approved terms.", "CONSENT_REQUIRED");
      if (action === "work.decline") { add(c, "UPDATE company_work_agreements SET state='declined' WHERE id=?", work.id); return { id: work.id, state: "declined" }; }
      const rule = await feature(c, "capitalPayroll");
      if (rule.id !== work.rule_id) fail("Policy changed; a new agreement is required before acceptance.");
      const prior = (await one(c.e, "SELECT COALESCE(SUM(amount_cents),0) AS n FROM company_work_agreements WHERE company_id=? AND source_type=? AND state IN ('accepted','paid')", work.company_id, work.source_type))!.n;
      if (work.source_type === "operating_capital") {
        const initial = await one(c.e, "SELECT operating_cents FROM v2_formation_receipts WHERE asset_id=?", work.company_id);
        const privateFunds=await (await import("./receiving")).receivingInstalled(c.e) ? (await one(c.e,"SELECT COALESCE(SUM(amount_cents),0) AS n FROM direct_payments WHERE company_id=? AND kind='owner_funding'",work.company_id))!.n : 0;
        if (work.amount_cents + prior > (initial?.operating_cents ?? privateFunds)) fail("Verified initial operating capital does not cover this payroll budget. Legacy capital needs its own approved transition.");
      } else {
        const revenue = await businessRevenue(c, work.company_id), previous = (await one(c.e, "SELECT COALESCE(SUM(budget_cents),0) AS n FROM company_payroll_runs WHERE company_id=? AND state='posted'", work.company_id))!.n;
        if (work.amount_cents + prior + previous > revenue.net) fail("Actual unallocated company revenue does not cover this wage promise.");
      }
      if ((await cash(c, work.company_id))!.spendable_cents < work.amount_cents) fail("Cash changed; the company cannot fund acceptance yet.");
      companyCommitment(c, work.company_id, "fixed_wage", work.id, work.amount_cents);
      add(c, "UPDATE company_work_agreements SET state='accepted',accepted_at=? WHERE id=?", c.now, work.id);
      return { id: work.id, state: "accepted" };
    }
    if (action === "work.pay") {
      await companyPaymentAuthority(c, work.company_id, work.id);
      if (work.state === "paid") return { id: work.id, state: "paid" };
      if (work.state !== "accepted" || work.ends_at > c.now) fail("Only accepted, completed work can be paid.");
      const payee = await account(c.e, work.employee_id), companyCash = await cash(c, work.company_id);
      if (companyCash!.available_cents < work.amount_cents) return { id: work.id, state: "pending", reason: "The earned wage remains owed; company cash is insufficient." };
      const evidence = str(b.evidence, "work completion evidence", 3000);
      const exceptions = await paymentExceptions(c, work.company_id, work.id, work.amount_cents);
      if (!exceptions) return { id: work.id, state: "pending", reason: "The wage remains owed; an authorized payment exception is required." };
      const ledger = post(c, "fixed-wage", "employee_wage", "Accepted company work payment", [
        { account: companyCash!.id, amount: -work.amount_cents }, { account: payee.id, amount: work.amount_cents },
      ], `fixed_wage:${work.id}`, undefined, exceptions);
      add(c, "UPDATE company_work_agreements SET state='paid',ledger_id=?,evidence=? WHERE id=?", ledger, evidence, work.id);
      income(c, work.employee_id, "employee_wage", work.amount_cents, ledger, { companyId: work.company_id, sourceType: work.source_type, workAgreement: work.id });
      return { id: work.id, state: "paid" };
    }
    fail("Unknown work agreement action.");
  }
  if (action === "contract.offer") {
    const rule = await feature(c, "b2b"), buyer = str(b.buyerCompanyId), seller = str(b.sellerCompanyId);
    const side = b.side === "buyer" ? "buyer" : "seller";
    await managed(c, side === "buyer" ? buyer : seller);
    if (buyer === seller || !await one(c.e, "SELECT 1 FROM economy_companies WHERE id=? AND state='active'", side === "buyer" ? seller : buyer)) fail("Choose two different active companies.");
    const amount = integer(b.amountCents, "contract amount", 1), title = str(b.title, "contract title", 180), terms = str(b.terms, "scope, delivery, refund and termination terms", 5000), kind = str(b.kind);
    if (!["one_time", "milestone", "subscription"].includes(kind)) fail("Choose the contract payment type.");
    const interval = kind === "subscription" ? integer(b.intervalDays, "consented calendar-day interval", 1, 366) : null;
    const starts = integer(b.startsAt, "start", 0), ends = integer(b.endsAt, "end", Math.max(starts + 1, c.now + 1));
    const milestones = kind === "milestone" ? b.milestones : [];
    if (!Array.isArray(milestones) || milestones.length > 30 || (kind === "milestone" && !milestones.length)) fail("Provide the agreed milestones.");
    const ids = new Set<string>(); let total = 0;
    for (const line of milestones as Row[]) { const id = str(line.key, "milestone key", 60); if (ids.has(id)) fail("Milestone keys must be unique."); ids.add(id); total += integer(line.amountCents, "milestone amount", 1); }
    if (kind === "milestone" && total !== amount) fail("Milestones must total the agreed contract price.");
    const hash = await sha256(JSON.stringify({ buyer, seller, amount, title, terms, kind, interval, starts, ends, milestones, rule: rule.id }));
    add(c, "INSERT INTO business_contracts(id,buyer_company_id,seller_company_id,title,terms,terms_hash,amount_cents,kind,interval_days,starts_at,ends_at,milestones_json,offered_by,offered_at,buyer_accepted_by,seller_accepted_by,state,rule_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'offered',?)",
      c.id, buyer, seller, title, terms, hash, amount, kind, interval, starts, ends, JSON.stringify(milestones), c.actor.id, c.now, side === "buyer" ? c.actor.id : null, side === "seller" ? c.actor.id : null, rule.id);
    return { id: c.id, termsHash: hash, state: "offered" };
  }
  if (action === "contract.accept" || action === "contract.approve" || action === "contract.terminate") {
    const contract = await one(c.e, "SELECT * FROM business_contracts WHERE id=?", str(b.id));
    if (!contract) fail("Select a contract.");
    if (action === "contract.approve") {
      await permission(c.e, c.actor, "company.contract.approve", c.now);
      await independent(c, contract.buyer_company_id, [contract.offered_by, contract.buyer_accepted_by, contract.seller_accepted_by]);
      await independent(c, contract.seller_company_id);
      const evidence = str(b.evidence, "related-party contract review", 3000);
      add(c, "UPDATE business_contracts SET approved_by=?,approval_evidence=?,approved_at=? WHERE id=?", c.actor.id, evidence, c.now, contract.id);
      return { id: contract.id, state: "reviewed" };
    }
    const side = b.side === "buyer" ? "buyer" : "seller"; await contractParty(c, contract, side);
    if (b.termsHash !== contract.terms_hash || b.consent !== true) fail("Confirm the exact contract terms.", "CONSENT_REQUIRED");
    if (action === "contract.terminate") {
      add(c, "UPDATE business_contracts SET state='terminated' WHERE id=?", contract.id);
      return { id: contract.id, state: "terminated", reason: "New invoices stop; accepted unpaid invoices and refund obligations remain." };
    }
    await feature(c, "b2b");
    if (contract.state !== "offered") fail("Only an offered contract can be accepted.");
    const buyerActor = side === "buyer" ? c.actor.id : contract.buyer_accepted_by, sellerActor = side === "seller" ? c.actor.id : contract.seller_accepted_by;
    const shared = await one(c.e, "SELECT 1 FROM economy_company_roles a JOIN economy_company_roles b ON a.customer_id=b.customer_id WHERE a.company_id=? AND b.company_id=?", contract.buyer_company_id, contract.seller_company_id);
    if (buyerActor && sellerActor && (shared || buyerActor === sellerActor) && !contract.approved_by) fail("This related-party contract requires independent review before activation.", "INDEPENDENT_APPROVAL_REQUIRED");
    add(c, `UPDATE business_contracts SET ${side}_accepted_by=?,state=? WHERE id=?`, c.actor.id, buyerActor && sellerActor ? "active" : "offered", contract.id);
    return { id: contract.id, state: buyerActor && sellerActor ? "active" : "offered" };
  }
  if (action === "invoice.issue") {
    const contract = await one(c.e, "SELECT * FROM business_contracts WHERE id=? AND state='active'", str(b.contractId));
    if (!contract) fail("Select an active, accepted contract.");
    await contractParty(c, contract, "seller"); await feature(c, "b2b");
    if (c.now < contract.starts_at || c.now >= contract.ends_at) fail("This contract is outside its accepted service period.");
    let period = "one-time", amount = contract.amount_cents;
    if (contract.kind === "milestone") {
      period = str(b.periodKey, "accepted milestone key", 60);
      const milestone = (JSON.parse(contract.milestones_json) as Row[]).find((m) => m.key === period);
      if (!milestone) fail("This milestone was not accepted in the contract."); amount = milestone.amountCents;
    } else if (contract.kind === "subscription") {
      // Only the current consented period can be invoiced. No stacked outage charges.
      const anchor = newYorkWall(contract.starts_at), current = calendar(c.now).dateKey;
      let index = Math.max(0, Math.floor((Date.parse(current) - Date.parse(anchor.slice(0,10))) / (contract.interval_days * 86400000)));
      if (wallToSeconds(addCalendarDays(anchor,index*contract.interval_days),true)>c.now) index=Math.max(0,index-1);
      period = String(index);
    }
    add(c, "INSERT INTO business_invoices(id,contract_id,period_key,amount_cents,due_at,delivery_evidence,issued_by,issued_at,state) VALUES(?,?,?,?,?,?,?,?,'issued')", c.id, contract.id, period, amount, integer(b.dueAt, "invoice due time", c.now), str(b.evidence, "service delivery evidence", 3000), c.actor.id, c.now);
    return { id: c.id, state: "issued", amountCents: amount };
  }
  if (action === "invoice.accept" || action === "invoice.pay") {
    const invoice = await one(c.e, "SELECT i.*,c.buyer_company_id,c.seller_company_id,c.terms_hash,c.title FROM business_invoices i JOIN business_contracts c ON c.id=i.contract_id WHERE i.id=?", str(b.id));
    if (!invoice) fail("Select an invoice.");
    if (action === "invoice.pay") await companyPaymentAuthority(c, invoice.buyer_company_id, invoice.id);
    else await managed(c, invoice.buyer_company_id);
    if (action === "invoice.accept") {
      if (invoice.state !== "issued" || b.termsHash !== invoice.terms_hash || b.consent !== true) fail("Accept the exact contract, invoice and delivery before committing company cash.");
      companyCommitment(c, invoice.buyer_company_id, "invoice", invoice.id, invoice.amount_cents);
      add(c, "UPDATE business_invoices SET state='accepted',accepted_by=?,accepted_at=? WHERE id=?", c.actor.id, c.now, invoice.id);
      return { id: invoice.id, state: "accepted" };
    }
    if (invoice.state === "paid") return { id: invoice.id, state: "paid" };
    if (invoice.state !== "accepted") fail("An authorized representative must first accept this invoice and delivery.");
    const payer = await cash(c, invoice.buyer_company_id), payee = await cash(c, invoice.seller_company_id);
    if (!payer || !payee || payer.available_cents < invoice.amount_cents) return { id: invoice.id, state: "pending", reason: "The accepted invoice remains owed; operating cash is insufficient." };
    const exceptions = await paymentExceptions(c, invoice.buyer_company_id, invoice.id, invoice.amount_cents);
    if (!exceptions) return { id: invoice.id, state: "pending", reason: "The invoice remains owed; an authorized payment exception is required." };
    const ledger = post(c, "invoice", "b2b_payment", invoice.title, [{ account: payer.id, amount: -invoice.amount_cents }, { account: payee.id, amount: invoice.amount_cents }], `invoice:${invoice.id}`, undefined, exceptions);
    add(c, "UPDATE business_invoices SET state='paid',ledger_id=? WHERE id=?", ledger, invoice.id);
    return { id: invoice.id, state: "paid" };
  }
  if (action === "invoice.refund") {
    const invoice = await one(c.e, "SELECT i.*,c.buyer_company_id,c.seller_company_id FROM business_invoices i JOIN business_contracts c ON c.id=i.contract_id WHERE i.id=? AND i.state='paid'", str(b.id));
    if (!invoice) fail("Select the original paid invoice.");
    await companyPaymentAuthority(c, invoice.seller_company_id, `${invoice.id}:refund`);
    await (await import("./enforcement")).assertRefundRecoverable(c, invoice.ledger_id);
    const old = await one(c.e, "SELECT * FROM business_refunds WHERE invoice_id=?", invoice.id);
    if (old?.state === "paid") return { id: old.id, state: "paid" };
    const id = old?.id ?? `${invoice.id}:refund`, commitment = `refund:${id}`;
    if (!old) {
      add(c, "INSERT INTO business_refunds(id,invoice_id,amount_cents,approved_by,approved_at,reason,state) VALUES(?,?,?,?,?,?,'pending')", id, invoice.id, invoice.amount_cents, c.actor.id, c.now, str(b.reason, "refund reason", 2000));
      companyCommitment(c, invoice.seller_company_id, "refund", id, invoice.amount_cents);
    }
    const payer = await cash(c, invoice.seller_company_id), payee = await cash(c, invoice.buyer_company_id);
    if (!payer || !payee || payer.available_cents < invoice.amount_cents) return { id, state: "pending", reason: "The original buyer company is still owed this refund." };
    const exceptions = await paymentExceptions(c, invoice.seller_company_id, id, invoice.amount_cents);
    if (!exceptions) return { id, state: "pending", reason: "The refund remains owed; an authorized payment exception is required." };
    const ledger = post(c, "invoice-refund", "b2b_refund", "Original company invoice refund", [{ account: payer.id, amount: -invoice.amount_cents }, { account: payee.id, amount: invoice.amount_cents }], commitment, undefined, exceptions);
    add(c, "UPDATE business_refunds SET state='paid',ledger_id=? WHERE id=?", ledger, id);
    return { id, state: "paid" };
  }
  return undefined;
}

/** Both company revenue sources, with refunds attributed to the original period. */
export async function businessRevenue(c: Pick<Context, "e">, companyId: string, start = 0, end = Number.MAX_SAFE_INTEGER) {
  const service = await all(c.e, "SELECT o.kind,p.amount_cents,t.created_at,ot.created_at AS original_at FROM commerce_operations o JOIN checkout_authorizations a ON a.id=o.authorization_id JOIN company_plan_versions p ON p.id=a.plan_version_id JOIN company_services s ON s.id=p.service_id JOIN ledger_transactions t ON t.id=o.ledger_transaction_id LEFT JOIN commerce_operations original ON original.id=o.original_operation_id LEFT JOIN ledger_transactions ot ON ot.id=original.ledger_transaction_id WHERE s.company_id=? AND o.state='posted'", companyId);
  let gross = 0, refunds = 0;
  for (const r of service) { const at = r.kind === "refund" ? r.original_at : r.created_at; if (at >= start && at < end) { if (r.kind === "refund") refunds += r.amount_cents; else gross += r.amount_cents; } }
  if (!await v2Installed(c.e)) return { gross, refunds, net: gross - refunds };
  for (const r of await all(c.e, "SELECT i.amount_cents,t.created_at,r.state AS refund_state FROM business_invoices i JOIN business_contracts c ON c.id=i.contract_id JOIN ledger_transactions t ON t.id=i.ledger_id LEFT JOIN business_refunds r ON r.invoice_id=i.id WHERE c.seller_company_id=? AND i.state='paid'", companyId)) {
    if (r.created_at >= start && r.created_at < end) { gross += r.amount_cents; if (r.refund_state === "paid") refunds += r.amount_cents; }
  }
  for (const r of await all(c.e, "SELECT b.amount_cents,t.created_at,(SELECT COALESCE(SUM(r.amount_cents),0) FROM procurement_refunds r WHERE r.budget_id=b.id AND r.state='paid') AS refunds FROM fiscal_budgets b JOIN ledger_transactions t ON t.id=b.ledger_id WHERE b.purpose='procurement' AND b.recipient_id=? AND b.state='paid'", companyId)) {
    if (r.created_at >= start && r.created_at < end) { gross += r.amount_cents; refunds += r.refunds; }
  }
  if (await (await import("./receiving")).receivingInstalled(c.e)) {
    for(const p of await all(c.e,"SELECT p.amount_cents,p.created_at,r.state AS refund_state FROM direct_payments p LEFT JOIN direct_payment_refunds r ON r.payment_id=p.id WHERE p.company_id=? AND p.kind='service'",companyId)) {
      if(p.created_at>=start && p.created_at<end){gross+=p.amount_cents;if(p.refund_state === "paid")refunds+=p.amount_cents;}
    }
  }
  if(await (await import("./stage4")).stage4Installed(c.e)){
    const receipts=await one(c.e,"SELECT COALESCE(SUM(amount_cents),0) AS n FROM company_native_payments WHERE recipient_kind='company' AND recipient_id=? AND created_at>=? AND created_at<?",companyId,start,end);gross+=Number(receipts?.n??0);
  }
  return { gross, refunds, net: gross - refunds };
}
