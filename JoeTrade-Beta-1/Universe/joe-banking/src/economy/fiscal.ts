import { account, add, all, one, fail, str, integer, post, income, type Context, type Input } from "./core";
import { feature, permission, independent } from "./governance";
import { calendar, weekBounds, addCalendarDays, wallToSeconds } from "../../../shared/economy/runtime";
import { companyCommitment } from "./business";
import { companyPaymentAuthority, paymentExceptions } from "./restrictions";
import { assertNotRestricted } from "./enforcement";
import { netTaxPaid, taxEvidenceCurrent } from "./circulation";

export async function fiscalCapacity(c: Pick<Context, "e">) {
  const sums = (await one(c.e, `SELECT
   (SELECT COALESCE(SUM(amount_cents),0) FROM tax_collections)-(SELECT COALESCE(SUM(amount_cents),0) FROM tax_refunds)
   +(SELECT COALESCE(SUM(interest_cents),0) FROM bank_loan_payments)
   +(SELECT COALESCE(SUM(amount_cents),0) FROM fine_payments)-(SELECT COALESCE(SUM(amount_cents),0) FROM fine_refunds)-(SELECT amount_cents FROM contested_fine_cash)
   +(SELECT COALESCE(SUM(r.amount_cents),0) FROM clearing_returns r JOIN clearing_attributions a ON a.id=r.attribution_id WHERE r.state='paid' AND a.owner_type='system')
   -(SELECT COALESCE(SUM(budget_cents),0) FROM redistribution_runs WHERE state='posted')
   -(SELECT COALESCE(SUM(amount_cents),0) FROM fiscal_budgets WHERE state IN ('approved','paid'))+(SELECT COALESCE(SUM(amount_cents),0) FROM procurement_refunds WHERE state='paid') AS eligible,
   (SELECT COALESCE(SUM(amount_cents),0) FROM bank_cash_commitments WHERE state='active') AS committed,
   (SELECT posted_cents FROM bank_accounts WHERE id='economy-reserve') AS reserve`))!;
  // Reserve all known overpaid tax claims, including assessments needing review.
  let refunds = 0;
  for (const assessment of await all(c.e, "SELECT a.* FROM weekly_tax_assessments a WHERE NOT EXISTS(SELECT 1 FROM weekly_tax_assessments next WHERE next.supersedes_id=a.id)")) {
    const paid = await netTaxPaid(c.e, assessment.customer_id, assessment.week_key);
    refunds += await taxEvidenceCurrent(c.e, assessment) ? Math.max(0, paid - assessment.assessed_cents) : paid;
  }
  const manualReceipts=await (await import("./receiving")).receivingInstalled(c.e) ? (await one(c.e,"SELECT amount_cents FROM unallocated_bank_receipts"))!.amount_cents : 0;
  const contested = (await one(c.e, "SELECT amount_cents FROM contested_fine_cash"))!.amount_cents;
  const deposits = (await one(c.e, "SELECT COALESCE(SUM(posted_cents),0) AS n FROM bank_accounts WHERE account_kind='flexible_deposit'"))!.n;
  return { eligibleCents: Math.max(0, sums.eligible - refunds), committedCents: sums.committed,
    reserveCents: sums.reserve ?? null, taxRefundObligationsCents: refunds, contestedFineCents: contested, unallocatedBankReceiptsCents:manualReceipts,
    headroomCents: sums.reserve == null || deposits > 0 ? 0 : Math.max(0, sums.reserve - 9000000 - sums.committed - refunds - contested - manualReceipts),
    depositReviewRequired: deposits > 0 };
}
export async function fiscalAction(c: Context, action: string, b: Input): Promise<unknown> {
  if (action === "fiscal.propose") {
    await permission(c.e, c.actor, "fiscal.approve", c.now); const rule = await feature(c, "fiscal"), purpose = str(b.purpose);
    if (!["procurement", "hardship", "ubi", "fiscal_reserve"].includes(purpose)) fail("Choose a published fiscal purpose.");
    if (purpose === "ubi" && (rule.config.features?.ubi !== true || !Number.isSafeInteger(rule.config.ubiWeeklyCents) || !Number.isSafeInteger(rule.config.ubiCommitmentWeeks))) fail("UBI amount, eligibility and commitment funding require separate approval.");
    if (purpose === "hardship" && !rule.config.hardshipCriteria) fail("Approve hardship eligibility criteria before commitments.");
    const type = purpose === "procurement" ? "company" : purpose === "fiscal_reserve" ? "reserve" : "member", id = type === "reserve" ? "economy-reserve" : str(b.recipientId);
    if (type === "member") {
      await assertNotRestricted(c, "member", id, "assistance");
      await account(c.e, id);
      if (!await one(c.e, "SELECT 1 FROM economy_member_eligibility e JOIN bank_customers c ON c.id=e.customer_id AND c.joe_auth_user_id=e.joe_auth_subject WHERE e.customer_id=?", id)) fail("A unique reviewed linked member is required.");
    } else if (type === "company" && !await one(c.e, "SELECT 1 FROM economy_companies WHERE id=? AND state='active'", id)) fail("Select an active supplier company.");
    if (type === "company") await assertNotRestricted(c, "company", id, "procurement");
    const amount = integer(b.amountCents, "funded budget", 1), period = str(b.periodKey, "budget period", 80), evidence = str(b.evidence, "need, eligibility, contract and budget evidence", 6000), program = str(b.programKey, "unique program / entitlement reference", 180);
    if (purpose === "ubi") {
      const start=weekBounds(period)[0],ends=wallToSeconds(addCalendarDays(`${period}T00:00`,rule.config.ubiCommitmentWeeks*7));
      for (const prior of await all(c.e,"SELECT b.period_key,json_extract(r.config_json,'$.ubiCommitmentWeeks') AS weeks FROM fiscal_budgets b JOIN rule_versions r ON r.id=b.rule_id WHERE b.purpose='ubi' AND b.recipient_id=? AND b.state!='rejected'",id)) {
        const oldStart=weekBounds(prior.period_key)[0],oldEnd=wallToSeconds(addCalendarDays(`${prior.period_key}T00:00`,prior.weeks*7));
        if (start<oldEnd && oldStart<ends) fail("This member already has a proposed or funded entitlement covering one of these weeks. A different program name cannot duplicate it.","DUPLICATE_ENTITLEMENT");
      }
      if (amount !== rule.config.ubiWeeklyCents * rule.config.ubiCommitmentWeeks) fail("Prefund the complete published UBI commitment for this member.");
      if (b.taxClassification !== rule.config.ubiTaxClassification || !rule.config.ubiTaxClassification) fail("UBI tax classification is not approved.");
    }
    add(c, "INSERT INTO fiscal_budgets(id,purpose,period_key,amount_cents,recipient_type,recipient_id,evidence,proposed_by,proposed_at,rule_id,state,program_key) VALUES(?,?,?,?,?,?,?,?,?,?,'proposed',?)", c.id, purpose, period, amount, type, id, evidence, c.actor.id, c.now, rule.id, program);
    return { id: c.id, state: "proposed" };
  }
  if (action === "fiscal.reject") {
    await permission(c.e,c.actor,"fiscal.approve",c.now);
    const budget=await one(c.e,"SELECT * FROM fiscal_budgets WHERE id=? AND state='proposed'",str(b.id));if(!budget)fail("Only a proposed, uncommitted budget can be withdrawn or rejected.");
    if (budget.proposed_by!==c.actor.id) await independent(c,budget.recipient_type === "company"?budget.recipient_id:null,[budget.recipient_id]);
    add(c,"UPDATE fiscal_budgets SET state='rejected',evidence=evidence||? WHERE id=?",`\nReview/withdrawal: ${str(b.reasons,"budget withdrawal or rejection reasons",3000)}`,budget.id);
    return {id:budget.id,state:"rejected",cashMovedCents:0};
  }
  if (action === "fiscal.approve") {
    await permission(c.e, c.actor, "fiscal.approve", c.now); const rule = await feature(c, "fiscal");
    const budget = await one(c.e, "SELECT * FROM fiscal_budgets WHERE id=? AND state='proposed'", str(b.id)); if (!budget) fail("Select a proposed budget.");
    await independent(c, budget.recipient_type === "company" ? budget.recipient_id : null, [budget.proposed_by, budget.recipient_id]);
    if (budget.rule_id !== rule.id) fail("Policy changed; a fresh proposal is required.");
    const capacity = await fiscalCapacity(c);
    if (budget.amount_cents > Math.min(capacity.eligibleCents, capacity.headroomCents)) fail("Received net fiscal income and protected reserve headroom must both fund this budget.", "FISCAL_FUNDING_REQUIRED");
    if (budget.purpose === "ubi") {
      const weeks = integer(rule.config.ubiCommitmentWeeks, "funded weeks", 1, 52), weekly = integer(rule.config.ubiWeeklyCents, "weekly benefit", 1);
      const first = weekBounds(budget.period_key)[0];
      if (first < weekBounds(calendar(c.now).weekKey)[0]) fail("New UBI promises start in the current or a future NY week; past periods need a separately reviewed correction.");
      for (let i=0;i<weeks;i++) {
        // Calendar weeks, including NY daylight-saving transitions.
        const due = weekBounds(calendar(first + (i*7+1)*86400).weekKey)[0], lineId = `${budget.id}:${i}`;
        add(c, "INSERT INTO fiscal_payment_lines(id,budget_id,amount_cents,due_at) VALUES(?,?,?,?)", lineId, budget.id, weekly, due);
        add(c, "INSERT INTO bank_cash_commitments(id,source_type,source_reference,amount_cents,created_at) VALUES(?,'fiscal_budget',?,?,?)", `fiscal_budget:${lineId}`, lineId, weekly, c.now);
      }
    } else add(c, "INSERT INTO bank_cash_commitments(id,source_type,source_reference,amount_cents,created_at) VALUES(?,'fiscal_budget',?,?,?)", `fiscal_budget:${budget.id}`, budget.id, budget.amount_cents, c.now);
    add(c, "UPDATE fiscal_budgets SET state='approved',approved_by=?,approved_at=? WHERE id=?", c.actor.id, c.now, budget.id);
    return { id: budget.id, state: "approved" };
  }
  if (action === "fiscal.pay") {
    await permission(c.e, c.actor, "fiscal.pay", c.now);
    const budget = await one(c.e, "SELECT * FROM fiscal_budgets WHERE id=?", str(b.id)); if (!budget) fail("Select a fiscal budget.");
    if (budget.state === "paid") return { id: budget.id, state: "paid" };
    if (budget.state !== "approved" || budget.purpose === "fiscal_reserve") fail("This budget is not an approved expenditure. A fiscal reserve remains encumbered cash.");
    await independent(c, budget.recipient_type === "company" ? budget.recipient_id : null, [budget.recipient_id, budget.proposed_by]);
    if (budget.purpose === "ubi") {
      const line = await one(c.e, "SELECT * FROM fiscal_payment_lines WHERE budget_id=? AND state='due' AND due_at<=? ORDER BY due_at LIMIT 1", budget.id, c.now);
      if (!line) return { id: budget.id, state: "pending", reason: "No funded weekly installment is due." };
      const recipient = await account(c.e, budget.recipient_id), reserve = await one(c.e, "SELECT available_cents FROM account_balances WHERE id='economy-reserve'");
      await assertNotRestricted(c, "member", budget.recipient_id, "assistance");
      if (!reserve || reserve.available_cents < line.amount_cents) return { id: budget.id, state: "pending", reason: "This funded entitlement remains owed; reserve cash needs review." };
      const ledger = post(c, "ubi", "ubi_payment", "Prefunded weekly assistance", [{ account: "economy-reserve", amount: -line.amount_cents }, { account: recipient.id, amount: line.amount_cents }], undefined, `fiscal_budget:${line.id}`);
      add(c, "UPDATE fiscal_payment_lines SET state='paid',ledger_id=? WHERE id=?", ledger, line.id);
      const remaining = await one(c.e, "SELECT COUNT(*) AS n FROM fiscal_payment_lines WHERE budget_id=? AND state='due' AND id!=?", budget.id, line.id);
      if (!remaining!.n) add(c, "UPDATE fiscal_budgets SET state='paid' WHERE id=?", budget.id);
      income(c, budget.recipient_id, "redistribution", line.amount_cents, ledger, { program: budget.program_key, purpose: "ubi", taxClassification: "exempt", entitlementWeek: calendar(line.due_at).weekKey });
      return { id: budget.id, state: remaining!.n ? "partly_paid" : "paid", paidCents: line.amount_cents };
    }
    const recipient = budget.recipient_type === "member" ? await account(c.e, budget.recipient_id) : await one(c.e, "SELECT * FROM company_spending_balances WHERE company_id=?", budget.recipient_id);
    const reserve = await one(c.e, "SELECT available_cents FROM account_balances WHERE id='economy-reserve'");
    if (!recipient || !reserve || reserve.available_cents < budget.amount_cents) return { id: budget.id, state: "pending", reason: "The approved obligation remains recorded; cash or recipient is unavailable." };
    if (budget.recipient_type === "member") await assertNotRestricted(c, "member", budget.recipient_id, "assistance");
    if (budget.purpose === "procurement") {
      await assertNotRestricted(c, "company", budget.recipient_id, "procurement");
      add(c, "UPDATE fiscal_budgets SET acceptance_evidence=? WHERE id=?", str(b.acceptanceEvidence, "actual delivery acceptance", 6000), budget.id);
    }
    const ledger = post(c, "fiscal-payment", "fiscal_payment", `Funded ${budget.purpose}`, [{ account: "economy-reserve", amount: -budget.amount_cents }, { account: recipient.id, amount: budget.amount_cents }], undefined, `fiscal_budget:${budget.id}`);
    add(c, "UPDATE fiscal_budgets SET state='paid',ledger_id=? WHERE id=?", ledger, budget.id);
    if (budget.recipient_type === "member") income(c, budget.recipient_id, "redistribution", budget.amount_cents, ledger, { program: budget.program_key, purpose: budget.purpose });
    return { id: budget.id, state: "paid" };
  }
  if (action === "fiscal.refund") {
    const budget = await one(c.e, "SELECT * FROM fiscal_budgets WHERE id=? AND purpose='procurement' AND state='paid'", str(b.id));
    if (!budget) fail("Select the original paid procurement receipt.");
    await companyPaymentAuthority(c, budget.recipient_id, `${budget.id}:procurement-refund`);
    await (await import("./enforcement")).assertRefundRecoverable(c, budget.ledger_id);
    const old = await one(c.e, "SELECT * FROM procurement_refunds WHERE budget_id=?", budget.id), id = old?.id ?? `${budget.id}:procurement-refund`;
    if (old?.state === "paid") return { id, state: "paid" };
    if (!old) {
      add(c, "INSERT INTO procurement_refunds(id,budget_id,amount_cents,reason,authorized_by,state) VALUES(?,?,?,?,?,'pending')", id, budget.id, budget.amount_cents, str(b.reason, "original procurement refund reason", 3000), c.actor.id);
      companyCommitment(c, budget.recipient_id, "refund", id, budget.amount_cents);
    }
    const cash = await one(c.e, "SELECT * FROM company_spending_balances WHERE company_id=?", budget.recipient_id), exceptions = await paymentExceptions(c, budget.recipient_id, id, budget.amount_cents);
    if (!cash || cash.available_cents < budget.amount_cents || !exceptions) return { id, state: "pending", reason: "The original procurement refund remains owed." };
    const ledger = post(c, "procurement-refund", "procurement_refund", "Refund of original bank procurement", [{ account: cash.id, amount: -budget.amount_cents }, { account: "economy-reserve", amount: budget.amount_cents }], `refund:${id}`, undefined, exceptions);
    add(c, "UPDATE procurement_refunds SET state='paid',ledger_id=? WHERE id=?", ledger, id);
    return { id, state: "paid" };
  }
  if (action === "clearing.classify") {
    await permission(c.e, c.actor, "clearing.classify", c.now);
    const line = await one(c.e, "SELECT l.* FROM ledger_lines l JOIN ledger_transactions t ON t.id=l.transaction_id WHERE l.id=? AND l.account_id='joese-clearing' AND l.amount_cents>0 AND t.state='posted'", str(b.ledgerLineId));
    if (!line) fail("Use a proven posted positive clearing line.");
    const used = (await one(c.e, "SELECT COALESCE(SUM(amount_cents),0) AS n FROM clearing_attributions WHERE ledger_line_id=?", line.id))!.n;
    const amount = integer(b.amountCents, "attributed amount", 1, line.amount_cents - used), protectedCents = integer(b.protectedCents, "protected claims", 0, amount);
    const category = str(b.category), owner = str(b.ownerType);
    if (!["issuer_proceeds", "buyer_fee", "seller_fee", "settlement_spread", "unsettled_or_refundable", "unknown_ownership"].includes(category) || !["system", "member", "company", "unknown"].includes(owner)) fail("Choose the source and independently evidenced owner.");
    const ownerId = typeof b.ownerId === "string" && b.ownerId.trim() ? b.ownerId.trim() : null;
    if (["member","company"].includes(owner) && (!ownerId || !await one(c.e,owner === "member"?"SELECT 1 FROM bank_customers WHERE id=?":"SELECT 1 FROM economy_companies WHERE id=?",ownerId))) fail("Identify the actual existing owner account; an unknown owner remains fully protected.");
    if (["system","unknown"].includes(owner) && ownerId) fail("Use a member/company owner only when its specific identity is proven.");
    if ((category === "unknown_ownership" || category === "unsettled_or_refundable") && (owner !== "unknown" || protectedCents !== amount)) fail("Unresolved ownership and settlement claims must remain fully protected.");
    add(c, "INSERT INTO clearing_attributions(id,ledger_line_id,category,owner_type,owner_id,amount_cents,protected_cents,evidence,classified_by,classified_at) VALUES(?,?,?,?,?,?,?,?,?,?)", c.id, line.id, category, owner, ownerId, amount, protectedCents, str(b.evidence, "trade, offering terms, ownership and obligation evidence", 6000), c.actor.id, c.now);
    return { id: c.id, state: "classified", cashMovedCents: 0 };
  }
  if (action === "clearing.propose_return") {
    await permission(c.e, c.actor, "clearing.classify", c.now); await feature(c, "clearingReturns");
    const item = await one(c.e, "SELECT * FROM clearing_attributions WHERE id=?", str(b.id));
    if (!item || item.owner_type !== "system") fail("Only proven system-owned disposable funds can enter a fiscal return. Other owners retain their claims.");
    add(c, "INSERT INTO clearing_returns(id,attribution_id,amount_cents,proposed_by,evidence,state) VALUES(?,?,?,?,?,'proposed')", c.id, item.id, integer(b.amountCents, "separately authorized return", 1, item.amount_cents - item.protected_cents), c.actor.id, str(b.evidence, "specific return budget and purpose", 6000));
    return { id: c.id, state: "proposed" };
  }
  if (action === "clearing.approve_return") {
    await permission(c.e, c.actor, "clearing.approve", c.now); await feature(c, "clearingReturns");
    const item = await one(c.e, "SELECT r.*,a.amount_cents AS attributed_cents,a.protected_cents,a.owner_type,a.classified_by FROM clearing_returns r JOIN clearing_attributions a ON a.id=r.attribution_id WHERE r.id=?", str(b.id));
    if (!item) fail("Select a return proposal."); if (item.state === "paid") return { id: item.id, state: "paid" };
    await independent(c, null, [item.proposed_by, item.classified_by]);
    const used = (await one(c.e, "SELECT COALESCE(SUM(amount_cents),0) AS n FROM clearing_returns WHERE attribution_id=? AND state='paid'", item.attribution_id))!.n;
    if (item.owner_type !== "system" || used + item.amount_cents > item.attributed_cents - item.protected_cents) fail("Protected claims or prior transfers consume this attribution.");
    const balance = await one(c.e, "SELECT posted_cents FROM bank_accounts WHERE id='joese-clearing'");
    const reconciled = (await one(c.e, "SELECT (SELECT COALESCE(SUM(amount_cents),0) FROM clearing_attributions)-(SELECT COALESCE(SUM(amount_cents),0) FROM clearing_returns WHERE state='paid') AS n"))!.n;
    if (!balance || reconciled !== balance.posted_cents) fail("Classify and reconcile the whole current clearing balance, including unknown ownership, before a discretionary return.", "CLEARING_RECONCILIATION_REQUIRED");
    const protectedClaims = (await one(c.e, "SELECT COALESCE(SUM(protected_cents),0) AS n FROM clearing_attributions"))!.n;
    if (!balance || balance.posted_cents - item.amount_cents < protectedClaims) fail("Current clearing cash must still cover every attributed protected claim.");
    const ledger = post(c, "clearing-return", "clearing_return", "Specifically authorized clearing return", [{ account: "joese-clearing", amount: -item.amount_cents }, { account: "economy-reserve", amount: item.amount_cents }]);
    add(c, "UPDATE clearing_returns SET state='paid',approved_by=?,ledger_id=? WHERE id=?", c.actor.id, ledger, item.id);
    return { id: item.id, state: "paid" };
  }
  return undefined;
}
