import type { Env } from "../env";
import { sanctionCatalog } from "../../../shared/governance/registry";
import { all, one, add, fail, str, integer, account, post, type Context, type Input, type Row } from "./core";
import { governingLaw, permission, independent, v2Installed } from "./governance";
import { obligationExceptions, companyPaymentAuthority, restrictedCash } from "./restrictions";

export async function isCaseParty(c: Pick<Context, "e" | "actor">, row: Row) {
  return row.respondent_type === "member" ? row.respondent_id === c.actor.id : Boolean(await one(c.e, "SELECT 1 FROM economy_company_roles WHERE company_id=? AND customer_id=?", row.respondent_id, c.actor.id));
}
async function party(c: Context, row: Row) { if (!await isCaseParty(c, row)) fail("Only the affected member or company representative may respond.", "CASE_PRIVATE", 403); }
async function caseIndependent(c: Context, row: Row, exclude: string[] = []) {
  await independent(c, row.respondent_type === "company" ? row.respondent_id : null, [row.respondent_id, ...exclude]);
  if (await one(c.e, "SELECT 1 FROM governance_conflicts WHERE actor_id=? AND case_id=?", c.actor.id, row.id)) fail("A disclosed interest prevents reviewing this case.", "REVIEWER_CONFLICT", 403);
}
const levelFor = (article: string, severity: number) => sanctionCatalog.find((a) => a.article === article)?.levels[severity - 1];
export async function fineNet(c: Pick<Context, "e">, billId: string) {
  return (await one(c.e, "SELECT (SELECT COALESCE(SUM(amount_cents),0) FROM fine_payments WHERE bill_id=?)-(SELECT COALESCE(SUM(amount_cents),0) FROM fine_refunds WHERE bill_id=? AND state='paid') AS n", billId, billId))!.n as number;
}
export async function activeRestrictions(c: Pick<Context, "e" | "now">, type: string, id: string) {
  if (!await v2Installed(c.e)) return [];
  return all(c.e, `SELECT r.* FROM financial_restrictions r LEFT JOIN financial_decisions d ON d.id=r.decision_id
    WHERE r.subject_type=? AND r.subject_id=? AND r.released_at IS NULL AND r.starts_at<=? AND (r.expires_at IS NULL OR r.expires_at>?)
    AND (r.decision_id IS NULL OR (d.state IN ('issued','final','reduced') AND d.notice_at IS NOT NULL AND d.appeal_deadline<=?))`, type, id, c.now, c.now, c.now);
}
export async function assertNotRestricted(c: Pick<Context, "e" | "now">, type: string, id: string, scope: string, assetId?: string) {
  const blocked = (await activeRestrictions(c, type, id)).filter((r) => (r.scope === scope || (["cash", "trading"].includes(scope) && r.scope === "all_assets")) && (!r.asset_id || r.asset_id === assetId));
  if (blocked.length) fail("An effective restriction covers this action. Open your case notice for its scope, expiry and review options.", "ACTION_RESTRICTED", 423);
}
async function caseRow(c: Context, id: unknown) {
  const row = await one(c.e, "SELECT * FROM financial_cases WHERE id=?", str(id));
  if (!row) fail("The case was not found.");
  return row;
}
async function imposeScheduled(c: Context, row: Row, decisionId: string, severity: number, starts: number, prefix = decisionId) {
  const level = levelFor(row.article, severity); if (!level) return;
  const decision = await one(c.e,"SELECT scope_json FROM financial_decisions WHERE id=?",decisionId), defined=JSON.parse(decision!.scope_json);
  for (let i = 0; i < level.restrictions.length; i++) {
    const r = level.restrictions[i], map: Record<string, string> = { asset_freezing: "all_assets", trading_suspension: "trading", corporate_suspension: "corporate", borrowing_suspension: "borrowing", procurement_suspension: "procurement", administrative_suspension: "administrative", assistance_restrictions: "assistance", permanent_authority_revocation: "administrative" };
    let scope = map[r.type]; if (!scope) fail("Unsupported sanction schedule.");
    const assetId = ["asset_freezing","trading_suspension"].includes(r.type) && defined.assetId ? String(defined.assetId) : null;
    const amount = r.type === "asset_freezing" && defined.type === "cash" ? defined.amountCents : null;
    if (r.type === "asset_freezing") {
      if (!["cash","instrument","all_assets"].includes(defined.type)) fail("A specific reviewed asset scope is required before this restriction can begin.","RESTRICTION_SCOPE_REQUIRED");
      if (defined.type === "cash") scope="cash";
    }
    let duration = r.durationSeconds;
    if (r.type === "asset_freezing" && duration !== null) {
      // Union of actual elapsed protective intervals, once; not a sum of overlaps.
      const cutoff = Math.min(starts, c.now);
      const holds = await all(c.e, "SELECT scope,asset_id,amount_cents,starts_at,MIN(COALESCE(released_at,expires_at),expires_at,?) AS end_at FROM financial_restrictions WHERE case_id=? AND kind='investigatory' AND starts_at<? ORDER BY starts_at", cutoff, row.id, cutoff);
      let end = 0, credit = 0;
      if (holds.some((h) => !(h.scope === "all_assets" && !h.asset_id) && (defined.type === "all_assets" || defined.type === "cash" && ["cash","all_assets"].includes(h.scope) && (!h.asset_id || h.asset_id === "cash") && h.amount_cents != null && h.amount_cents < amount))) fail("Partially overlapping protective assets need a reviewed narrower decision scope before punitive materialization.","SCOPE_CREDIT_REVIEW_REQUIRED");
      const relevant = holds.filter((h) => {
        if (h.scope === "all_assets" && !h.asset_id) return true;
        if (defined.type === "cash") return ["cash","all_assets"].includes(h.scope) && (!h.asset_id || h.asset_id === "cash");
        if (defined.type === "instrument") return ["trading","all_assets"].includes(h.scope) && h.asset_id === assetId;
        return false;
      });
      for (const h of relevant) { credit += Math.max(0, h.end_at - Math.max(end, h.starts_at)); end = Math.max(end, h.end_at); }
      duration = Math.max(0, duration - credit); if (duration === 0) continue;
    }
    add(c, "INSERT INTO financial_restrictions(id,case_id,decision_id,subject_type,subject_id,kind,scope,asset_id,amount_cents,starts_at,expires_at,imposed_by,reasons) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", `${prefix}:${i}`, row.id, decisionId, row.respondent_type, row.respondent_id, r.type, scope, assetId, amount, starts, duration === null ? null : starts + duration, c.actor.id, `${level.description} ${defined.reasons ?? ""}`);
  }
}
export async function enforcementAction(c: Context, action: string, b: Input): Promise<unknown> {
  if (action === "report.submit") {
    if (c.actor.status !== "active") fail("Submit a report using your active linked identity.", "MEMBER_REQUIRED", 403);
    add(c, "INSERT INTO financial_reports(id,reporter_id,subject,body,evidence,created_at) VALUES(?,?,?,?,?,?)", c.id, c.actor.id, str(b.subject, "report subject", 180), str(b.body, "good-faith report", 6000), str(b.evidence, "evidence references or observations", 3000), c.now);
    return { id: c.id, state: "submitted", reason: "A report requests manual review; it does not impose a penalty." };
  }
  if (action === "case.open") {
    await permission(c.e, c.actor, "case.investigate", c.now); const law = await governingLaw(c);
    const type = str(b.respondentType), id = str(b.respondentId), article = str(b.article);
    if (!["member", "company"].includes(type) || !levelFor(article, 1)) fail("Choose a responsible member/company and one of the 26 articles.");
    if (!await one(c.e, type === "member" ? "SELECT 1 FROM bank_customers WHERE id=?" : "SELECT 1 FROM economy_companies WHERE id=?", id)) fail("The responsible party does not exist.");
    const row = { id: c.id, respondent_type: type, respondent_id: id }; await caseIndependent(c, row);
    const report = typeof b.reportId === "string" && b.reportId ? b.reportId : null;
    add(c, "INSERT INTO financial_cases(id,report_id,respondent_type,respondent_id,article,investigator_id,conduct_reference,conduct_at,allegations,evidence_summary,counter_evidence,rule_id,opened_at,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'open')", c.id, report, type, id, article, c.actor.id, str(b.conductReference, "canonical transaction or incident reference", 180), integer(b.conductAt, "conduct time under this effective law", law.effective_at, c.now), str(b.allegations, "allegations and alleged offense elements", 6000), str(b.evidence, "redacted evidence summary", 6000), typeof b.counterEvidence === "string" ? b.counterEvidence.slice(0, 6000) : "", law.id, c.now);
    if (report) add(c, "UPDATE financial_reports SET state='reviewing' WHERE id=?", report);
    return { id: c.id, state: "open" };
  }
  if (action === "case.acknowledge" || action === "case.respond") {
    const row = await caseRow(c, b.id); await party(c, row);
    if (action === "case.respond") {
      add(c, "INSERT INTO case_entries(id,case_id,author_id,kind,body,created_at,visibility) VALUES(?,?,?,'response',?,?,'party')", c.id, row.id, c.actor.id, str(b.body, "response and supporting evidence", 12000), c.now);
      return { id: c.id, state: "received" };
    }
    const law = await one(c.e, "SELECT config_json FROM rule_versions WHERE id=?", row.rule_id), config = JSON.parse(law!.config_json);
    if (b.stage === "decision") {
      const d = await one(c.e, "SELECT * FROM financial_decisions WHERE case_id=? AND notice_at IS NULL ORDER BY decided_at DESC LIMIT 1", row.id);
      if (!d) fail("There is no unread decision notice.");
      const deadline = c.now + config.appealSeconds;
      add(c, "UPDATE financial_decisions SET notice_at=?,appeal_deadline=? WHERE id=?", c.now, deadline, d.id);
      add(c, "UPDATE financial_bill_items SET due_at=? WHERE decision_id=?", deadline, d.id);
      return { id: d.id, state: "notified", appealDeadline: deadline };
    }
    if (row.notice_at !== null) return { id: row.id, state: "already_notified" };
    add(c, "UPDATE financial_cases SET notice_at=?,response_due_at=? WHERE id=?", c.now, c.now + config.responseSeconds, row.id);
    return { id: row.id, state: "notified", responseDueAt: c.now + config.responseSeconds };
  }
  if (action === "case.extend_response") {
    await permission(c.e,c.actor,"case.investigate",c.now);const row=await caseRow(c,b.id);await caseIndependent(c,row);
    if (row.state!=="open" || row.notice_at==null) fail("An open, effectively noticed case is required.");
    const until=integer(b.until,"extended response time",Math.max(c.now+1,row.response_due_at+1));
    add(c,"UPDATE financial_cases SET response_due_at=? WHERE id=?",until,row.id);
    add(c,"INSERT INTO case_entries(id,case_id,author_id,kind,body,created_at,visibility) VALUES(?,?,?,'notice',?,?,'party')",c.id,row.id,c.actor.id,str(b.reasons,"access, complexity or justified extension findings",6000),c.now);
    return {id:row.id,state:"response_extended",responseDueAt:until};
  }
  if (action === "case.evidence") {
    await permission(c.e, c.actor, "case.investigate", c.now); const row = await caseRow(c, b.id); await caseIndependent(c, row);
    add(c, "INSERT INTO case_entries(id,case_id,author_id,kind,body,created_at,visibility) VALUES(?,?,?,'evidence',?,?,?)", c.id, row.id, c.actor.id, str(b.body, "evidence and exculpatory material", 12000), c.now, b.visibility === "staff" ? "staff" : "party");
    return { id: c.id, state: "recorded" };
  }
  if (action === "case.decide") {
    await permission(c.e, c.actor, "case.decide", c.now); const row = await caseRow(c, b.id), law = (await one(c.e, "SELECT * FROM rule_versions WHERE id=?", row.rule_id))!; await caseIndependent(c, row, [row.investigator_id]);
    if (row.state !== "open" || row.notice_at === null || row.response_due_at > c.now) fail("Effective notice and the full response period are required before a decision.");
    const previous = await one(c.e, "SELECT * FROM financial_decisions WHERE case_id=? ORDER BY decided_at DESC LIMIT 1", row.id);
    if (previous && previous.state !== "overturned") fail("Review the existing decision instead of imposing a duplicate penalty.");
    if (previous) {
      const bill = await one(c.e, "SELECT id FROM financial_bill_items WHERE decision_id=?", previous.id);
      if (bill && await fineNet(c, bill.id) > 0) fail("Complete the prior correction before issuing a replacement monetary decision.");
    }
    const baseSeverity = integer(b.severity, "severity (0 means no violation)", 0, 4);
    let severity = baseSeverity, repeat: Row | null = null;
    if (b.applyRepeat === true && baseSeverity > 0) {
      repeat = await one(c.e, "SELECT d.* FROM financial_decisions d JOIN financial_cases x ON x.id=d.case_id WHERE x.respondent_type=? AND x.respondent_id=? AND x.article=? AND x.conduct_reference!=? AND d.state IN ('final','reduced') AND COALESCE(d.effective_severity,d.severity)>0 AND d.notice_at<? AND d.decided_at>=? ORDER BY d.decided_at DESC LIMIT 1", row.respondent_type, row.respondent_id, row.article, row.conduct_reference, row.conduct_at, row.conduct_at - 90 * 86400);
      if (!repeat) fail("Repeat escalation requires a prior final same-article decision, notice before new conduct, and the 90-day window.");
      severity = Math.min(4, baseSeverity + 1);
    }
    const level = severity ? levelFor(row.article, severity)! : null;
    if (b.elementsEstablished !== true && severity) fail("The reviewer must establish each offense element from reliable evidence.");
    const scopes = level?.restrictions.some((r)=>["asset_freezing","trading_suspension"].includes(r.type));
    let scope:Row={};
    if (scopes) {
      const type=str(b.assetScope,"reviewed restriction scope");
      if (!["cash","instrument","all_assets","all_trading"].includes(type) || (level?.restrictions.some((r)=>r.type === "asset_freezing") && type === "all_trading")) fail("Choose an actual instrument, specified cash or expressly justified all-assets scope.","RESTRICTION_SCOPE_REQUIRED");
      if (["all_assets","all_trading"].includes(type) && b.allAssetsConfirmed!==true) fail("A broad scope needs express necessity confirmation.","RESTRICTION_SCOPE_REQUIRED");
      scope={type,assetId:type === "instrument"?str(b.assetId,"specific instrument ID",180):type === "cash"?"cash":null,amountCents:type === "cash"?integer(b.cashAmountCents,"specifically necessary frozen cash",1):null,reasons:str(b.scopeReasons,"scope and necessity findings",6000)};
    }
    const fine = level?.fineCents ?? 0, second = typeof b.secondReviewer === "string" ? b.secondReviewer : null;
    if (level?.restrictions.some((r) => r.durationSeconds === null)) {
      if (!second || second === c.actor.id || second === row.investigator_id) fail("Permanent revocation needs an independent second review.");
      const attestation = await one(c.e, "SELECT 1 FROM case_entries WHERE case_id=? AND author_id=? AND kind='review'", row.id, second);
      if (!attestation) fail("The second reviewer must record their own review first.");
    }
    add(c, "INSERT INTO financial_decisions(id,case_id,decided_by,decided_at,severity,findings,evidence,fine_cents,state,second_reviewer,repeat_decision_id,supersedes_id,scope_json,original_scope_json) VALUES(?,?,?,?,?,?,?,?,'issued',?,?,?,?,?)", c.id, row.id, c.actor.id, c.now, severity, str(b.findings, "reasoned findings including intent, harm and proportionality", 12000), str(b.evidence, "evidence and offense-element findings", 12000), fine, second, repeat?.id ?? null, previous?.id ?? null,JSON.stringify(scope),JSON.stringify(scope));
    if (fine) add(c, "INSERT INTO financial_bill_items(id,decision_id,case_id,debtor_type,debtor_id,kind,article,severity,rule_id,assessed_cents,state) VALUES(?,?,?,?,?,'financial_misconduct_penalty',?,?,?,?,'appeal_window')", `${c.id}:fine`, c.id, row.id, row.respondent_type, row.respondent_id, row.article, severity, law.id, fine);
    add(c, "UPDATE financial_cases SET state=? WHERE id=?", severity ? "decided" : "closed", row.id);
    return { id: c.id, state: "issued", fineCents: fine, reason: "The decision must be delivered; no fine is collected during the appeal window." };
  }
  if (action === "case.narrow_scope") {
    await permission(c.e,c.actor,"case.decide",c.now);const d=await one(c.e,"SELECT * FROM financial_decisions WHERE id=?",str(b.decisionId));if(!d)fail("Select a decision.");
    const row=await caseRow(c,d.case_id);await caseIndependent(c,row,[d.decided_by]);const old=JSON.parse(d.scope_json),type=str(b.assetScope);
    const next={type,assetId:type === "instrument"?str(b.assetId,"specific instrument ID",180):type === "cash"?"cash":null,amountCents:type === "cash"?integer(b.cashAmountCents,"narrowed cash scope",1):null,reasons:str(b.reasons,"favorable scope review reasons",6000)};
    if (!["instrument","cash"].includes(type) || (old.type!=="all_assets" && !(old.type===type && old.assetId===next.assetId && (type!=="cash" || next.amountCents!<=old.amountCents)))) fail("This review may only narrow the existing assets or amount; it cannot broaden a penalty.");
    add(c,"UPDATE financial_decisions SET scope_json=? WHERE id=?",JSON.stringify(next),d.id);
    add(c,"INSERT INTO case_entries(id,case_id,author_id,kind,body,created_at,visibility) VALUES(?,?,?,'review',?,?,'party')",c.id,row.id,c.actor.id,JSON.stringify({review:"Favorable scope correction",original:old,replacement:next}),c.now);
    add(c,"UPDATE financial_restrictions SET released_at=? WHERE decision_id=? AND released_at IS NULL",c.now,d.id);
    // Re-materialize only after the updated scope is committed on the next job.
    add(c,"UPDATE financial_decisions SET sanctions_materialized=0 WHERE id=?",d.id);
    return {id:d.id,state:"scope_narrowed",reason:"The corrected scope keeps the original start and duration; it never restarts or broadens punishment."};
  }
  if (action === "case.second_review") {
    await permission(c.e, c.actor, "case.decide", c.now); const row = await caseRow(c, b.id); await caseIndependent(c, row, [row.investigator_id]);
    add(c, "INSERT INTO case_entries(id,case_id,author_id,kind,body,created_at,visibility) VALUES(?,?,?,'review',?,?,'party')", c.id, row.id, c.actor.id, str(b.body, "independent review findings", 12000), c.now);
    return { id: c.id, state: "reviewed" };
  }
  if (action === "case.appeal") {
    const d = await one(c.e, "SELECT * FROM financial_decisions WHERE id=?", str(b.decisionId)); if (!d) fail("Select a decision.");
    const row = await caseRow(c, d.case_id); await party(c, row);
    if (await one(c.e, "SELECT 1 FROM financial_appeals WHERE decision_id=?", d.id)) fail("This decision already has an appeal record. Submit later evidence through your case response for a reviewed reopening.");
    const extension = typeof b.extensionReason === "string" ? b.extensionReason.slice(0, 3000) : "";
    if (d.notice_at === null || (d.appeal_deadline < c.now && !extension)) fail("A late appeal needs a justified extension request.");
    add(c, "INSERT INTO financial_appeals(id,decision_id,author_id,grounds,extension_reason,submitted_at) VALUES(?,?,?,?,?,?)", c.id, d.id, c.actor.id, str(b.grounds, "appeal grounds", 12000), extension, c.now);
    add(c, "UPDATE financial_decisions SET state='appealed' WHERE id=?", d.id);
    add(c, "UPDATE financial_cases SET state='appealed' WHERE id=?", row.id);
    add(c, "UPDATE financial_bill_items SET state='appealed' WHERE decision_id=?", d.id);
    return { id: c.id, state: "appealed", reason: "Contested punitive enforcement is stayed for independent review." };
  }
  if (action === "appeal.review") {
    await permission(c.e, c.actor, "case.appeal", c.now);
    const appeal = await one(c.e, "SELECT * FROM financial_appeals WHERE id=? AND reviewed_at IS NULL", str(b.id)); if (!appeal) fail("Select an undecided appeal.");
    const d = await one(c.e, "SELECT * FROM financial_decisions WHERE id=?", appeal.decision_id), row = await caseRow(c, d!.case_id);
    await caseIndependent(c, row, [row.investigator_id, d!.decided_by, appeal.author_id]);
    const outcome = str(b.outcome); if (!["affirm", "reduce", "overturn", "remand"].includes(outcome)) fail("Choose an appeal outcome.");
    const severity = ["overturn", "remand"].includes(outcome) ? 0 : outcome === "reduce" ? integer(b.severity, "reduced severity", 0, d!.severity - 1) : d!.severity;
    const fine = severity ? levelFor(row.article, severity)!.fineCents : 0;
    add(c, "UPDATE financial_appeals SET reviewed_by=?,reviewed_at=?,outcome=?,reasons=? WHERE id=?", c.actor.id, c.now, outcome, str(b.reasons, "reasoned independent appeal decision", 12000), appeal.id);
    add(c, "UPDATE financial_decisions SET state=?,effective_severity=?,effective_fine_cents=? WHERE id=?", ["overturn", "remand"].includes(outcome) ? "overturned" : outcome === "reduce" ? "reduced" : "final", severity, fine, d!.id);
    if (outcome === "remand") add(c, "UPDATE financial_cases SET state='open',notice_at=NULL,response_due_at=NULL WHERE id=?", row.id);
    else add(c, "UPDATE financial_cases SET state='closed' WHERE id=?", row.id);
    add(c, "UPDATE financial_bill_items SET assessed_cents=?,severity=?,state=? WHERE decision_id=?", fine, severity, fine ? "collectible" : "overturned", d!.id);
    if (outcome !== "affirm") {
      add(c, "UPDATE financial_restrictions SET released_at=? WHERE decision_id=? AND released_at IS NULL", c.now, d!.id);
      if (severity && d!.sanctions_materialized) await imposeScheduled(c, row, d!.id, severity, d!.appeal_deadline, `${c.id}:reduced`);
    }
    const bill = await one(c.e, "SELECT * FROM financial_bill_items WHERE decision_id=?", d!.id);
    if (bill) {
      const excess = Math.max(0, await fineNet(c, bill.id) - fine);
      if (excess) {
        add(c, "INSERT INTO fine_refunds(id,bill_id,amount_cents,state) VALUES(?,?,?,'pending')", `${c.id}:refund`, bill.id, excess);
        add(c, "INSERT INTO bank_cash_commitments(id,source_type,source_reference,amount_cents,created_at) VALUES(?,'fine_refund',?,?,?)", `fine_refund:${c.id}:refund`, `${c.id}:refund`, excess, c.now);
      }
    }
    if (["overturn", "remand"].includes(outcome)) {
      add(c, "UPDATE restitution_orders SET state='cancelled' WHERE decision_id=? AND state='owed' AND correction_of IS NULL", d!.id);
      for (const r of await all(c.e, "SELECT * FROM restitution_orders WHERE decision_id=? AND state='paid' AND correction_of IS NULL AND NOT EXISTS(SELECT 1 FROM restitution_orders x WHERE x.correction_of=restitution_orders.id)", d!.id)) {
        const line = await one(c.e, "SELECT id FROM ledger_lines WHERE transaction_id=? AND amount_cents>0", r.ledger_id);
        add(c, "INSERT INTO restitution_orders(id,case_id,decision_id,payer_type,payer_id,recipient_type,recipient_id,original_ledger_id,original_line_id,amount_cents,reason,ordered_by,ordered_at,state,correction_of) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'owed',?)", `${c.id}:correction:${r.id}`, row.id, d!.id, r.recipient_type, r.recipient_id, r.payer_type, r.payer_id, r.ledger_id, line!.id, r.amount_cents, "Reversal of restitution after the underlying decision was set aside.", c.actor.id, c.now, r.id);
      }
    }
    return { id: appeal.id, state: outcome, reason: "Any overcollection is recorded as a correction refund obligation; it is never erased by spending the proceeds." };
  }
  if (action === "case.hold") {
    await permission(c.e, c.actor, "case.hold", c.now); const law = await governingLaw(c), row = await caseRow(c, b.id); await caseIndependent(c, row);
    if (row.state === "closed") fail("A closed case cannot justify a new investigatory hold.");
    const scope = str(b.scope); if (!["cash", "trading", "all_assets"].includes(scope)) fail("Use only the necessary protective scope.");
    if (scope!=="cash" && b.amountCents!=null) fail("A cash amount belongs only to a scoped cash hold; use an instrument scope for securities.");
    if (scope==="cash" && b.assetId && b.assetId!=="cash") fail("Cash holds cannot name a different instrument.");
    const previous = await all(c.e, "SELECT * FROM financial_restrictions WHERE case_id=? AND kind='investigatory'", row.id);
    const first = previous.length ? Math.min(...previous.map((r) => r.starts_at)) : c.now;
    const maximum = previous.length ? Math.min(first + law.config.maximumHoldSeconds, c.now + law.config.initialHoldSeconds) : c.now + law.config.initialHoldSeconds;
    const expires = integer(b.expiresAt, "hold expiry", c.now + 1, maximum);
    if (previous.length) await independent(c, row.respondent_type === "company" ? row.respondent_id : null, previous.map((r) => r.imposed_by));
    add(c, "INSERT INTO financial_restrictions(id,case_id,subject_type,subject_id,kind,scope,asset_id,amount_cents,starts_at,expires_at,imposed_by,reasons) VALUES(?,?,?,?,'investigatory',?,?,?,?,?,?,?)", c.id, row.id, row.respondent_type, row.respondent_id, scope, typeof b.assetId === "string" && b.assetId ? b.assetId : null, b.amountCents == null ? null : integer(b.amountCents, "necessary amount", 1), c.now, expires, c.actor.id, str(b.reasons, "specific necessity, risk and evidence", 6000));
    return { id: c.id, state: "active", expiresAt: expires };
  }
  if (action === "restriction.release" || action === "restriction.exception") {
    await permission(c.e, c.actor, "case.hold", c.now);
    const r = await one(c.e, "SELECT * FROM financial_restrictions WHERE id=?", str(b.id)); if (!r) fail("Select a restriction.");
    const row = await caseRow(c, r.case_id); await caseIndependent(c, row);
    const evidence = str(b.evidence, "review evidence", 6000);
    if (action === "restriction.release") add(c, "UPDATE financial_restrictions SET released_at=?,reviewed_by=? WHERE id=? AND released_at IS NULL", c.now, c.actor.id, r.id);
    else {
      const source = str(b.sourceReference), amount = integer(b.amountCents, "authorized legitimate payment", 1);
      const owed = row.respondent_type === "company" ? await one(c.e, "SELECT 1 FROM company_cash_commitments WHERE company_id=? AND source_reference=? AND state='active' AND amount_cents=?", row.respondent_id, source, amount) : await one(c.e, "SELECT 1 FROM bank_loan_contracts l JOIN bank_loan_offers o ON o.id=l.offer_id WHERE l.id=? AND o.customer_id=? AND l.state='active' AND l.principal_outstanding_cents+l.interest_due_cents>=?", source, row.respondent_id, amount);
      const other = await one(c.e, "SELECT 1 FROM financial_bill_items b JOIN financial_decisions d ON d.id=b.decision_id WHERE b.id=? AND b.debtor_type=? AND b.debtor_id=? AND b.assessed_cents>=? AND d.notice_at IS NOT NULL AND d.appeal_deadline<=? AND d.state IN ('final','reduced') UNION ALL SELECT 1 FROM restitution_orders WHERE id=? AND payer_type=? AND payer_id=? AND state='owed' AND amount_cents=?", source, row.respondent_type, row.respondent_id, amount, c.now, source, row.respondent_type, row.respondent_id, amount);
      if (!owed && !other) fail("Identify an exact existing wage, invoice, refund, final fine, restitution or loan obligation.");
      add(c, "INSERT INTO restriction_exceptions(id,restriction_id,source_reference,amount_cents,approved_by,evidence,expires_at) VALUES(?,?,?,?,?,?,?)", c.id, r.id, source, amount, c.actor.id, evidence, integer(b.expiresAt, "exception expiry", c.now + 1));
    }
    return { id: c.id, state: action.endsWith("release") ? "released" : "approved" };
  }
  if (action === "fine.collect") {
    await permission(c.e, c.actor, "fine.collect", c.now);
    const bill = await one(c.e, "SELECT b.*,d.state AS decision_state,d.notice_at,d.appeal_deadline FROM financial_bill_items b JOIN financial_decisions d ON d.id=b.decision_id WHERE b.id=?", str(b.id)); if (!bill) fail("Select a fine item.");
    const row = await caseRow(c, bill.case_id); await caseIndependent(c, row);
    if (bill.notice_at === null || bill.appeal_deadline > c.now || bill.due_at > c.now || !["final", "reduced"].includes(bill.decision_state)) fail("This fine is not collectible while notice, appeal or a payment arrangement applies.", "FINE_STAYED");
    const debtor = await one(c.e, bill.debtor_type === "member" ? "SELECT * FROM account_balances WHERE customer_id=? AND account_kind='transaction'" : "SELECT * FROM company_spending_balances WHERE company_id=?", bill.debtor_id);
    const due = Math.max(0, bill.assessed_cents - await fineNet(c, bill.id));
    let amount = Math.min(due, debtor ? (bill.debtor_type === "member" ? debtor.available_cents : debtor.spendable_cents) : 0);
    if (!amount) return { id: bill.id, state: "unpaid", unpaidCents: due };
    let exceptions = await obligationExceptions(c, bill.debtor_type, bill.debtor_id, bill.id, amount);
    if (!exceptions && debtor) {
      amount = Math.min(amount, Math.max(0, debtor.available_cents - await restrictedCash(c.e, debtor.id, debtor.posted_cents, c.now)));
      exceptions = amount ? await obligationExceptions(c, bill.debtor_type, bill.debtor_id, bill.id, amount) : null;
    }
    if (!amount || !exceptions) return { id: bill.id, state: "unpaid", unpaidCents: due, reason: "Cash restrictions preserve this unpaid fine until a lawful exact exception or available cash exists." };
    const ledger = post(c, "fine", "financial_fine", "Final, separately classified financial penalty", [{ account: debtor!.id, amount: -amount }, { account: "economy-reserve", amount }], undefined, undefined, exceptions);
    add(c, "INSERT INTO fine_payments(id,bill_id,amount_cents,ledger_id) VALUES(?,?,?,?)", c.id, bill.id, amount, ledger);
    add(c, "UPDATE financial_bill_items SET state=? WHERE id=?", amount === due ? "paid" : "collectible", bill.id);
    return { id: bill.id, state: amount === due ? "paid" : "partly_paid", unpaidCents: due - amount };
  }
  if (action === "fine.refund") {
    await permission(c.e, c.actor, "fine.refund", c.now);
    const refund = await one(c.e, "SELECT r.*,b.debtor_type,b.debtor_id FROM fine_refunds r JOIN financial_bill_items b ON b.id=r.bill_id WHERE r.id=?", str(b.id));
    if (!refund) fail("Select a correction refund."); if (refund.state === "paid") return { id: refund.id, state: "paid" };
    const bill = await one(c.e, "SELECT case_id FROM financial_bill_items WHERE id=?", refund.bill_id);
    await caseIndependent(c, await caseRow(c, bill!.case_id));
    const reserve = await one(c.e, "SELECT available_cents FROM account_balances WHERE id='economy-reserve'");
    if (!reserve || reserve.available_cents < refund.amount_cents) return { id: refund.id, state: "pending", reason: "The correction remains owed; reserve cash is insufficient." };
    const recipient = refund.debtor_type === "member" ? await account(c.e, refund.debtor_id) : await one(c.e, "SELECT * FROM company_spending_balances WHERE company_id=?", refund.debtor_id);
    if (!recipient) fail("The original responsible party needs a reviewed successor account.");
    const ledger = post(c, "fine-refund", "fine_refund", "Attributed financial-penalty correction", [{ account: "economy-reserve", amount: -refund.amount_cents }, { account: recipient.id, amount: refund.amount_cents }], undefined, `fine_refund:${refund.id}`);
    add(c, "UPDATE fine_refunds SET state='paid',ledger_id=? WHERE id=?", ledger, refund.id);
    return { id: refund.id, state: "paid" };
  }
  if (action === "fine.payment_plan") {
    await permission(c.e, c.actor, "fine.collect", c.now);
    const bill = await one(c.e, "SELECT * FROM financial_bill_items WHERE id=?", str(b.id)); if (!bill) fail("Select a fine item.");
    const row = await caseRow(c, bill.case_id); await caseIndependent(c, row);
    const due = integer(b.dueAt, "extended payment date", Math.max(c.now + 1, bill.due_at ?? c.now));
    add(c, "UPDATE financial_bill_items SET due_at=? WHERE id=?", due, bill.id);
    add(c, "INSERT INTO case_entries(id,case_id,author_id,kind,body,created_at,visibility) VALUES(?,?,?,'review',?,?,'party')", c.id, row.id, c.actor.id, str(b.reasons, "hardship/payment arrangement reasons", 6000), c.now);
    return { id: bill.id, state: "payment_arrangement", dueAt: due };
  }
  if (action.startsWith("restitution.")) return restitution(c, action, b);
  if (action === "case.finalize") {
    const d = await one(c.e, "SELECT * FROM financial_decisions WHERE id=?", str(b.id));
    if (!d || d.sanctions_materialized || d.notice_at === null || d.appeal_deadline > c.now || !["issued", "final", "reduced"].includes(d.state)) return { state: "not_due" };
    const row = await caseRow(c, d.case_id);
    await imposeScheduled(c, row, d.id, d.effective_severity ?? d.severity, d.appeal_deadline);
    add(c, "UPDATE financial_decisions SET sanctions_materialized=1,state=CASE WHEN state='issued' THEN 'final' ELSE state END WHERE id=?", d.id);
    return { id: d.id, state: "final" };
  }
  return undefined;
}

export async function assertRefundRecoverable(c: Context, ledgerId: string) {
  if (!await v2Installed(c.e)) return;
  if (await one(c.e, "SELECT 1 FROM restitution_orders r JOIN financial_decisions d ON d.id=r.decision_id WHERE r.original_ledger_id=? AND r.state!='cancelled' AND r.correction_of IS NULL AND d.state IN ('final','reduced')", ledgerId)) fail("This receipt has an attributed restitution claim. A reviewer must resolve the remaining uncompensated loss before another full refund.", "RECOVERY_REVIEW_REQUIRED");
}
async function restitution(c: Context, action: string, b: Input) {
  if (action === "restitution.withdraw") {
    await permission(c.e,c.actor,"case.decide",c.now);
    const r=await one(c.e,"SELECT * FROM restitution_orders WHERE id=? AND state='owed' AND correction_of IS NULL",str(b.id)); if (!r) fail("Only an unpaid restitution claim can be withdrawn through this review.");
    const row=await caseRow(c,r.case_id);await caseIndependent(c,row,[r.ordered_by,r.recipient_id]);
    add(c,"UPDATE restitution_orders SET state='cancelled' WHERE id=?",r.id);
    add(c,"INSERT INTO case_entries(id,case_id,author_id,kind,body,created_at,visibility) VALUES(?,?,?,'review',?,?,'party')",c.id,row.id,c.actor.id,str(b.reasons,"why this unpaid recovery must be withdrawn or replaced by an original refund",6000),c.now);
    return {id:r.id,state:"cancelled",cashMovedCents:0};
  }
  if (action === "restitution.order") {
    await permission(c.e, c.actor, "case.decide", c.now);
    const d = await one(c.e, "SELECT * FROM financial_decisions WHERE id=?", str(b.decisionId)); if (!d || !["final","reduced"].includes(d.state) || !d.notice_at || d.appeal_deadline>c.now) fail("Restitution requires an effective, unappealed reasoned decision.");
    const row = await caseRow(c, d.case_id); await caseIndependent(c, row);
    const type = b.recipientType === "company" ? "company" : "member", recipientId = str(b.recipientId), amount = integer(b.amountCents, "proven uncompensated loss", 1);
    const payer = await obligationAccount(c, row.respondent_type, row.respondent_id), recipient = await obligationAccount(c, type, recipientId);
    if (!payer || !recipient || payer.id === recipient.id) fail("Identify the actual responsible party and original injured party accounts.");
    const original = await one(c.e, "SELECT l.*,t.state FROM ledger_lines l JOIN ledger_transactions t ON t.id=l.transaction_id WHERE l.id=? AND l.account_id=? AND l.amount_cents>0 AND t.state='posted'", str(b.originalLineId), payer.id);
    if (!original) fail("Use the original posted receipt credited to this responsible party.");
    const debit = await one(c.e, "SELECT -SUM(amount_cents) AS n FROM ledger_lines WHERE transaction_id=? AND account_id=? AND amount_cents<0", original.transaction_id, recipient.id);
    const used = (await one(c.e, "SELECT COALESCE(SUM(amount_cents),0) AS n FROM restitution_orders WHERE original_line_id=? AND state!='cancelled' AND correction_of IS NULL", original.id))!.n;
    const returned = await originalRefunded(c, original.transaction_id);
    if (!debit?.n || amount+used+returned>Math.min(original.amount_cents,debit.n)) fail("This exceeds the proven original loss after prior refunds and restitution. One loss cannot be recovered twice.");
    add(c, "INSERT INTO restitution_orders(id,case_id,decision_id,payer_type,payer_id,recipient_type,recipient_id,original_ledger_id,original_line_id,amount_cents,reason,ordered_by,ordered_at,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'owed')", c.id,row.id,d.id,row.respondent_type,row.respondent_id,type,recipientId,original.transaction_id,original.id,amount,str(b.reasons,"attributed loss and restitution findings",6000),c.actor.id,c.now);
    return { id:c.id,state:"owed", cashMovedCents:0 };
  }
  if (action === "restitution.pay") {
    const r = await one(c.e, "SELECT r.*,d.state AS decision_state FROM restitution_orders r JOIN financial_decisions d ON d.id=r.decision_id WHERE r.id=?",str(b.id)); if (!r) fail("Select an attributed restitution obligation.");
    if (r.payer_type === "company" && (c.actor.role === "member" || await one(c.e,"SELECT 1 FROM economy_company_roles WHERE company_id=? AND customer_id=?",r.payer_id,c.actor.id))) await companyPaymentAuthority(c,r.payer_id,r.id);
    else if (r.payer_type !== "member" || c.actor.id !== r.payer_id) { await permission(c.e,c.actor,"fine.collect",c.now); await caseIndependent(c,await caseRow(c,r.case_id),[r.recipient_id]); }
    if (r.state === "paid") return {id:r.id,state:"paid"};
    if (r.state !== "owed" || (!r.correction_of && !["final","reduced"].includes(r.decision_state))) fail("This obligation is stayed or cancelled.");
    const payer = await obligationAccount(c,r.payer_type,r.payer_id), recipient=await obligationAccount(c,r.recipient_type,r.recipient_id);
    const exceptions = await obligationExceptions(c,r.payer_type,r.payer_id,r.id,r.amount_cents);
    if (!payer || !recipient || payer.available_cents<r.amount_cents || !exceptions) return {id:r.id,state:"pending",reason:"The attributed obligation remains owed; funded payment or an exact exception is required."};
    if (!r.correction_of) {
      const allocated = (await one(c.e,"SELECT COALESCE(SUM(amount_cents),0) AS n FROM restitution_orders WHERE original_line_id=? AND state!='cancelled' AND correction_of IS NULL",r.original_line_id))!.n;
      const original=await one(c.e,"SELECT amount_cents FROM ledger_lines WHERE id=?",r.original_line_id);
      if (allocated+await originalRefunded(c,r.original_ledger_id)>original!.amount_cents) fail("A later refund changed the uncompensated loss. Review the order before collecting.");
    }
    post(c,"restitution","restitution","Attributed original-party restitution",[{account:payer.id,amount:-r.amount_cents},{account:recipient.id,amount:r.amount_cents}],undefined,undefined,exceptions,undefined,r.id);
    return {id:r.id,state:"paid"};
  }
  fail("Unknown restitution action.");
}
async function obligationAccount(c: Context,type:string,id:string) { return one(c.e,type==="company"?"SELECT * FROM company_spending_balances WHERE company_id=?":"SELECT * FROM account_balances WHERE customer_id=? AND account_kind='transaction'",id); }
async function originalRefunded(c: Context,ledger:string) {
  const direct=await (await import("./receiving")).receivingInstalled(c.e) ? (await one(c.e,"SELECT COALESCE(SUM(r.amount_cents),0) AS n FROM direct_payment_refunds r JOIN direct_payments p ON p.id=r.payment_id WHERE p.ledger_id=? AND r.state='paid'",ledger))!.n : 0;
  return direct + (await one(c.e,`SELECT (SELECT COALESCE(SUM(p.amount_cents),0) FROM commerce_operations o JOIN commerce_operations r ON r.original_operation_id=o.id AND r.state='posted' JOIN checkout_authorizations a ON a.id=o.authorization_id JOIN company_plan_versions p ON p.id=a.plan_version_id WHERE o.ledger_transaction_id=?)
    +(SELECT COALESCE(SUM(r.amount_cents),0) FROM business_refunds r JOIN business_invoices i ON i.id=r.invoice_id WHERE i.ledger_id=? AND r.state='paid')
    +(SELECT COALESCE(SUM(r.amount_cents),0) FROM procurement_refunds r JOIN fiscal_budgets b ON b.id=r.budget_id WHERE b.ledger_id=? AND r.state='paid') AS n`,ledger,ledger,ledger))!.n as number;
}

/** Confirmed fines and contested/unnotified assessments are disclosed separately. */
export async function companyFineDisclosure(e:Env,companyId:string,now:number) {
  if (!await v2Installed(e)) return {confirmed:0,contingent:0};
  let confirmed=0,contingent=0;
  for(const bill of await all(e,"SELECT b.*,d.state AS decision_state,d.notice_at,d.appeal_deadline,(SELECT COALESCE(SUM(p.amount_cents),0) FROM fine_payments p WHERE p.bill_id=b.id)-(SELECT COALESCE(SUM(r.amount_cents),0) FROM fine_refunds r WHERE r.bill_id=b.id AND r.state='paid') AS net_paid FROM financial_bill_items b JOIN financial_decisions d ON d.id=b.decision_id WHERE b.debtor_type='company' AND b.debtor_id=? AND b.state!='overturned'",companyId)) {
    const due=Math.max(0,bill.assessed_cents-bill.net_paid);
    if (["final","reduced"].includes(bill.decision_state)&&bill.notice_at!=null&&bill.appeal_deadline<=now) confirmed+=due;else contingent+=due;
  }
  return {confirmed,contingent};
}
