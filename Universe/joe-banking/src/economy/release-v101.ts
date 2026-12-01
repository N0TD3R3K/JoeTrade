import type { Customer, Env } from "../env";
import { sha256 } from "../http";
import { V101_POLICY as rules, RELEASE_VERSION, WEEK_SECONDS, creditCapacity, validateCreditRequest, principalInstallments, accrueSimpleInterest, quoteFixedDeposit, demandInterestCommitment, quoteEarlyFixedDeposit, lateFeeAtCutoff, planCapitalIncrease, quotePublicOffering } from "../../../shared/releases/v101";
import { account, add, all, one, fail, integer, str, operator, policy, post, income, outbox, internalAccount, requireManager, type Context, type Input, type Row } from "./core";
import { assertNotRestricted } from "./enforcement";
import { obligationExceptions } from "./restrictions";

export const releaseInstalled=(e:Env)=>one(e,"SELECT 1 FROM sqlite_master WHERE type='table' AND name='bank_release_runtime'");
export const admissionInstalled=(e:Env)=>one(e,"SELECT 1 FROM sqlite_master WHERE type='table' AND name='bank_primary_receipts'");
export async function releasePolicy(e:Env) {
  if(!await releaseInstalled(e))return null;
  return one(e,"SELECT p.* FROM bank_release_runtime r JOIN bank_release_policies p ON p.id=r.policy_id WHERE p.state='approved'");
}
async function approved(e:Env) {const p=await releasePolicy(e);if(!p)fail("Activate the selected 1.0.1-beta banking rules in Console first.","RELEASE_POLICY_REQUIRED");return p;}
export async function reserveCapacity(e:Env,excludeCommitment="") {
  const reserve=await one(e,"SELECT available_cents FROM account_balances WHERE id='economy-reserve'");
  const commitments=await one(e,`SELECT
    COALESCE(SUM(CASE WHEN kind='deposit_interest' THEN remaining_cents ELSE 0 END),0) AS interest,
    COALESCE(SUM(CASE WHEN kind='member_offer' THEN remaining_cents ELSE 0 END),0) AS members,
    COALESCE(SUM(CASE WHEN kind='company_offer' THEN remaining_cents ELSE 0 END),0) AS companies,
    COALESCE(SUM(CASE WHEN kind='other' THEN remaining_cents ELSE 0 END),0) AS other
    FROM bank_program_commitments WHERE state='reserved' AND id!=?`,excludeCommitment);
  const old=await one(e,"SELECT (SELECT amount_cents FROM unallocated_bank_receipts)+(SELECT amount_cents FROM contested_fine_cash)+COALESCE((SELECT SUM(amount_cents) FROM bank_cash_commitments WHERE state='active'),0) AS amount");
  const exposure=await one(e,"SELECT COALESCE(SUM(CASE WHEN borrower_kind='member' THEN principal_outstanding_cents ELSE 0 END),0) AS members,COALESCE(SUM(CASE WHEN borrower_kind='company' THEN principal_outstanding_cents ELSE 0 END),0) AS companies FROM v101_credit_exposure");
  const input={reserveCents:Number(reserve?.available_cents??0),interestCommittedCents:Number(commitments!.interest),otherCommittedCents:Number(old!.amount)+Number(commitments!.other),memberOutstandingCents:Number(exposure!.members),companyOutstandingCents:Number(exposure!.companies),memberOffersCents:Number(commitments!.members),companyOffersCents:Number(commitments!.companies)};
  return {...input,...creditCapacity(input),floorCents:rules.reserveFloorCents,depositFundingCents:Math.max(0,input.reserveCents-rules.reserveFloorCents-input.interestCommittedCents-input.otherCommittedCents-input.memberOffersCents-input.companyOffersCents)};
}
function notice(c:Context,customer:string,kind:string,reference:string,message:string) {
  add(c,"INSERT OR IGNORE INTO bank_release_notices(id,customer_id,kind,reference,message,created_at) VALUES(?,?,?,?,?,?)",`${reference}:${kind}:${customer}`,customer,kind,reference,message,c.now);
}
async function borrower(c:Context,kind:string,id:string,borrowing=true) {
  if(kind==="member") {
    if(id!==c.actor.id)fail("This request belongs to another member.","FORBIDDEN",403);
    const a=await account(c.e,id);
    if(borrowing)await assertNotRestricted(c,"member",id,"borrowing");
    return a;
  }
  if(kind!=="company")fail("Choose a member or company borrower.","INVALID_FIELD",400);
  if(borrowing)await requireManager(c,id);
  else if(!await one(c.e,"SELECT 1 FROM economy_company_roles r JOIN economy_companies c ON c.id=r.company_id WHERE r.company_id=? AND r.customer_id=? AND c.state='active'",id,c.actor.id))fail("An active company representative is required.","MANAGER_REQUIRED",403);
  if(borrowing)await assertNotRestricted(c,"company",id,"borrowing");
  const a=await one(c.e,"SELECT a.* FROM account_balances a JOIN economy_accounts e ON e.account_id=a.id WHERE e.company_id=? AND e.purpose='company_operating'",id);
  if(!a)fail("The company operating account is unavailable.");return a;
}
function commitment(c:Context,id:string,p:string,kind:string,source:string,amount:number,expires:number|null=null) {
  add(c,"INSERT INTO bank_program_commitments(id,policy_id,kind,source_reference,original_cents,remaining_cents,state,expires_at,created_at) VALUES(?,?,?,?,?,?,'reserved',?,?)",id,p,kind,source,amount,amount,expires,c.now);
}
function release(c:Context,id:string,consumed=false) {
  add(c,"UPDATE bank_program_commitments SET remaining_cents=0,state=? WHERE id=? AND state='reserved'",consumed?"consumed":"released",id);
}
async function noActiveCredit(c:Context,kind:string,id:string) {
  if(await one(c.e,"SELECT 1 FROM v101_credit_exposure WHERE borrower_kind=? AND borrower_id=? LIMIT 1",kind,id))fail("Repay the existing loan before requesting another.","ACTIVE_LOAN");
}
async function credit(c:Context,id:string) {
  const l=await one(c.e,"SELECT l.*,o.terms_json FROM bank_credit_contracts l JOIN bank_credit_offers o ON o.id=l.offer_id WHERE l.id=? AND l.state IN ('active','in_grace','overdue','restructured')",id);
  if(!l)fail("This active loan was not found.","NOT_FOUND",404);return l;
}
async function updateCredit(c:Context,l:Row) {
  const terms=JSON.parse(l.terms_json),elapsed=Math.max(0,c.now-l.checkpoint_at);
  const earned=accrueSimpleInterest(l.principal_outstanding_cents,terms.weeklyRatePpm,elapsed,l.remainder_units);
  l.interest_due_cents+=earned.interestCents;l.remainder_units=earned.remainderUnits;l.checkpoint_at=c.now;
  add(c,"UPDATE bank_credit_contracts SET interest_due_cents=?,remainder_units=?,checkpoint_at=? WHERE id=?",l.interest_due_cents,l.remainder_units,c.now,l.id);
  const installments=await all(c.e,"SELECT * FROM bank_credit_installments WHERE contract_id=? ORDER BY installment_number",l.id);
  const existing=await one(c.e,"SELECT 1 FROM bank_credit_late_assessments WHERE contract_id=?",l.id);
  if(!existing) {
    let due=0;
    for(const item of installments) {
      due+=item.principal_cents;const cutoff=item.due_at+rules.loanGraceSeconds;
      if(cutoff>c.now)break;
      const paid=await one(c.e,"SELECT COALESCE(SUM(principal_cents),0) AS n FROM bank_credit_payments WHERE contract_id=? AND paid_at<=?",l.id,cutoff);
      const overdue=Math.max(0,due-paid!.n),assessment=lateFeeAtCutoff(item.due_at,c.now,overdue,false);
      if(assessment.assess) {
        add(c,"INSERT INTO bank_credit_late_assessments(contract_id,cutoff_at,overdue_principal_cents,fee_cents,evidence_json,created_at) VALUES(?,?,?,?,?,?)",l.id,cutoff,overdue,assessment.feeCents,JSON.stringify({scheduledPrincipalCents:due,timelyPaidCents:paid!.n}),c.now);
        l.fee_due_cents+=assessment.feeCents;add(c,"UPDATE bank_credit_contracts SET fee_due_cents=? WHERE id=?",l.fee_due_cents,l.id);break;
      }
    }
  }
  const missed=installments.find(i=>i.due_at<=c.now&&i.principal_paid_cents<i.principal_cents);
  const state=missed?(c.now<missed.due_at+rules.loanGraceSeconds?"in_grace":"overdue"):"active";
  add(c,"UPDATE bank_credit_contracts SET state=? WHERE id=?",state,l.id);
  if(missed)notice(c,l.customer_id??(await one(c.e,"SELECT requested_by FROM bank_credit_applications a JOIN bank_credit_offers o ON o.application_id=a.id WHERE o.id=?",l.offer_id))!.requested_by,"loan.due",`${l.id}:${missed.installment_number}`,"A loan installment is due. The fee-free reminder lasts 24 hours. Review your repayment schedule.");
  return installments;
}

export async function releaseAction(c:Context,action:string,b:Input):Promise<unknown> {
  if(!await releaseInstalled(c.e))fail("Install the 1.0.1-beta program migration first.","RELEASE_MIGRATION_REQUIRED",503);
  if(action==="v101.activate") {
    operator(c.actor);await policy(c);
    if(b.confirm!==true||b.rulesHash!==await sha256(JSON.stringify(rules)))fail("Review and confirm the exact displayed release rules.","TERMS_CHANGED");
    const active=await releasePolicy(c.e);if(active)return {id:active.id,state:"active"};
    add(c,"INSERT INTO bank_release_policies(id,release_version,version,state,rules_json,approved_by,approved_at) VALUES(?,?,1,'approved',?,?,?)",c.id,RELEASE_VERSION,JSON.stringify(rules),c.actor.id,c.now);
    add(c,"UPDATE bank_release_runtime SET policy_id=? WHERE singleton=1",c.id);
    add(c,"UPDATE bank_loan_offers SET state='withdrawn' WHERE state='offered'");
    return {id:c.id,state:"active",capitalIssued:false};
  }
  const p=await approved(c.e);
  if(action==="v101.capital.increase") {
    operator(c.actor);if(b.confirm!==true)fail("Confirm the reviewed capital increase.","CONSENT_REQUIRED");
    const old=await one(c.e,"SELECT initial_cents FROM bank_reserve_initializations WHERE singleton=1");
    const latest=await one(c.e,"SELECT MAX(target_capital_cents) AS amount FROM bank_reserve_capital_events");
    let basis=latest?.amount??old?.initial_cents??0;
    const actual=(await one(c.e,"SELECT posted_cents FROM bank_accounts WHERE id='economy-reserve'"))?.posted_cents??0;
    if(!old) {
      if(actual!==0)fail("Reconcile the existing unproven reserve before capitalization.");
      const base=await policy(c);internalAccount(c,"economy-issuance","issuance");internalAccount(c,"economy-reserve","bank_reserve");
      const journal=post(c,"initial-reserve","reserve_initialization","Initial reserve capital compatibility journal",[{account:"economy-issuance",amount:-10000000},{account:"economy-reserve",amount:10000000}]);
      add(c,"INSERT INTO bank_reserve_initializations(singleton,initial_cents,policy_id,ledger_transaction_id) VALUES(1,10000000,?,?)",base.id,journal);basis=10000000;
    }
    const plan=planCapitalIncrease(basis,actual+(old?0:10000000));
    if(plan.increaseCents) {
      const ledger=post(c,"capital-increase","reserve_capital_increase","Approved 1.0.1-beta reserve capital increase",[{account:"economy-issuance",amount:-plan.increaseCents},{account:"economy-reserve",amount:plan.increaseCents}]);
      add(c,"INSERT INTO bank_reserve_capital_events(id,operation_key,policy_id,prior_capital_cents,amount_cents,target_capital_cents,ledger_id,created_at) VALUES(?,?,?,?,?,?,?,?)",c.id,c.id,p.id,basis,plan.increaseCents,plan.capitalTargetCents,ledger,c.now);
    }
    return {...plan,id:c.id};
  }
  if(action==="v101.credit.apply") {
    const kind=b.borrowerKind==="company"?"company":"member",id=kind==="member"?c.actor.id:str(b.companyId);
    await borrower(c,kind,id);await noActiveCredit(c,kind,id);
    const amount=integer(b.principalCents,"principal"),term=integer(b.termWeeks,"term");validateCreditRequest(kind,amount,term);
    if(await one(c.e,"SELECT 1 FROM bank_credit_applications WHERE borrower_kind=? AND COALESCE(customer_id,company_id)=? AND state IN ('submitted','under_review','offered')",kind,id))fail("An application or offer is already pending.");
    add(c,"INSERT INTO bank_credit_applications(id,borrower_kind,customer_id,company_id,requested_by,principal_cents,term_weeks,purpose,state,created_at) VALUES(?,?,?,?,?,?,?,?,'submitted',?)",c.id,kind,kind==="member"?id:null,kind==="company"?id:null,c.actor.id,amount,term,str(b.purpose,"repayment plan",1000),c.now);
    return {id:c.id,state:"submitted"};
  }
  if(action==="v101.credit.offer"||action==="v101.credit.decline-application") {
    operator(c.actor);const a=await one(c.e,"SELECT * FROM bank_credit_applications WHERE id=? AND state IN ('submitted','under_review')",str(b.id));
    if(!a)fail("Select a pending application.");
    if(action.endsWith("decline-application")){add(c,"UPDATE bank_credit_applications SET state='declined' WHERE id=?",a.id);notice(c,a.requested_by,"loan.declined",a.id,"Your loan application was declined. You can review the plan with the bank.");return {id:a.id,state:"declined"};}
    await noActiveCredit(c,a.borrower_kind,a.customer_id??a.company_id);
    const capacity=await reserveCapacity(c.e);if(a.principal_cents>(a.borrower_kind==="member"?capacity.memberCents:capacity.companyCents))fail("The borrower pool or uncommitted reserve is insufficient.","INSUFFICIENT_CREDIT_CAPACITY");
    if(c.state.rate_ppm===null)fail("Initialize the public interest rate first.");
    const terms={version:RELEASE_VERSION,borrowerKind:a.borrower_kind,borrowerId:a.customer_id??a.company_id,principalCents:a.principal_cents,termWeeks:a.term_weeks,weeklyRatePpm:c.state.rate_ppm,graceSeconds:rules.loanGraceSeconds,lateFeeMaximumCents:rules.lateFeeMaximumCents,installments:principalInstallments(a.principal_cents,a.term_weeks)},json=JSON.stringify(terms),hash=await sha256(json),expires=c.now+rules.offerLifetimeSeconds,id=`${c.id}:funding`;
    commitment(c,id,p.id,`${a.borrower_kind}_offer`,c.id,a.principal_cents,expires);
    add(c,"INSERT INTO bank_credit_offers(id,application_id,policy_id,commitment_id,terms_json,terms_hash,principal_cents,expires_at,state,created_at) VALUES(?,?,?,?,?,?,?,?,'offered',?)",c.id,a.id,p.id,id,json,hash,a.principal_cents,expires,c.now);
    add(c,"UPDATE bank_credit_applications SET state='offered' WHERE id=?",a.id);notice(c,a.requested_by,"loan.offered",c.id,"A funded loan offer is ready. Review its exact terms and accept within 48 hours.");return {id:c.id,state:"offered",termsHash:hash};
  }
  if(["v101.credit.accept","v101.credit.decline","v101.credit.withdraw","v101.credit.expire"].includes(action)) {
    const o=await one(c.e,"SELECT o.*,a.borrower_kind,a.customer_id,a.company_id,a.requested_by FROM bank_credit_offers o JOIN bank_credit_applications a ON a.id=o.application_id WHERE o.id=? AND o.state='offered'",str(b.id));
    if(!o){if(action.endsWith("expire"))return {state:"resolved"};fail("This offer is no longer available.");}
    if(action.endsWith("withdraw"))operator(c.actor);
    else if(!action.endsWith("expire"))await borrower(c,o.borrower_kind,o.customer_id??o.company_id,action.endsWith("accept"));
    if(!action.endsWith("accept")) {
      if(action.endsWith("expire")&&o.expires_at>c.now)fail("The offer is not due.");
      const state=action.endsWith("withdraw")?"withdrawn":action.endsWith("expire")?"expired":"declined";
      release(c,o.commitment_id);add(c,"UPDATE bank_credit_offers SET state=? WHERE id=?",state,o.id);add(c,"UPDATE bank_credit_applications SET state=? WHERE id=?",state,o.application_id);return {id:o.id,state};
    }
    if(o.expires_at<=c.now||b.consent!==true||b.termsHash!==o.terms_hash)fail("Accept the exact unexpired loan offer.","TERMS_CHANGED");
    await noActiveCredit(c,o.borrower_kind,o.customer_id??o.company_id);
    const available=await reserveCapacity(c.e,o.commitment_id);if(o.principal_cents>(o.borrower_kind==="member"?available.memberCents:available.companyCents))fail("The reserve cannot fund this offer. It remains available for review.","INSUFFICIENT_CREDIT_CAPACITY");
    const a=await borrower(c,o.borrower_kind,o.customer_id??o.company_id),receivable=`${c.id}:receivable`,obligation=`${c.id}:obligation`;
    internalAccount(c,receivable);internalAccount(c,obligation);release(c,o.commitment_id,true);
    const ledger=post(c,"disbursement","v101_credit_disbursement","Accepted reserve-funded credit",[{account:"economy-reserve",amount:-o.principal_cents},{account:a.id,amount:o.principal_cents},{account:receivable,amount:o.principal_cents},{account:obligation,amount:-o.principal_cents}]);
    add(c,"UPDATE bank_credit_offers SET state='accepted' WHERE id=?",o.id);
    add(c,"INSERT INTO bank_credit_contracts(id,offer_id,borrower_kind,customer_id,company_id,state,accepted_terms_hash,accepted_at,principal_outstanding_cents,receivable_account_id,obligation_account_id,disbursement_ledger_id,checkpoint_at) VALUES(?,?,?,?,?,'active',?,?,?,?,?,?,?)",c.id,o.id,o.borrower_kind,o.customer_id,o.company_id,o.terms_hash,c.now,o.principal_cents,receivable,obligation,ledger,c.now);
    principalInstallments(o.principal_cents,JSON.parse(o.terms_json).termWeeks).forEach((amount,i)=>add(c,"INSERT INTO bank_credit_installments(contract_id,installment_number,due_at,principal_cents) VALUES(?,?,?,?)",c.id,i+1,c.now+(i+1)*WEEK_SECONDS,amount));
    return {id:c.id,state:"active",ledgerId:ledger};
  }
  if(action==="v101.credit.repay"||action==="v101.credit.tick") {
    const l=await credit(c,str(b.id));if(action.endsWith("repay"))await borrower(c,l.borrower_kind,l.customer_id??l.company_id,false);
    const installments=await updateCredit(c,l);if(action.endsWith("tick"))return {id:l.id,state:"accrued"};
    const amount=integer(b.amountCents,"repayment",1,l.principal_outstanding_cents+l.interest_due_cents+l.fee_due_cents),interest=Math.min(amount,l.interest_due_cents),principal=Math.min(amount-interest,l.principal_outstanding_cents),fee=amount-interest-principal;
    const a=await borrower(c,l.borrower_kind,l.customer_id??l.company_id,false),exceptions=await obligationExceptions(c,l.borrower_kind,l.customer_id??l.company_id,l.id,amount);
    if(!exceptions)fail("An exact legitimate-payment exception is required.","ACTION_RESTRICTED",423);
    const lines=[{account:a.id,amount:-amount},{account:"economy-reserve",amount}];if(principal)lines.push({account:l.receivable_account_id,amount:-principal},{account:l.obligation_account_id,amount:principal});
    const ledger=post(c,"repayment","v101_credit_repayment","Bank credit repayment",lines,undefined,undefined,exceptions);
    add(c,"INSERT INTO bank_credit_payments(id,contract_id,paid_at,principal_cents,interest_cents,fee_cents,ledger_id) VALUES(?,?,?,?,?,?,?)",c.id,l.id,c.now,principal,interest,fee,ledger);
    let left=principal;for(const i of installments){const paid=Math.min(left,i.principal_cents-i.principal_paid_cents);if(paid)add(c,"UPDATE bank_credit_installments SET principal_paid_cents=principal_paid_cents+? WHERE contract_id=? AND installment_number=?",paid,l.id,i.installment_number);left-=paid;}
    const outstanding=l.principal_outstanding_cents-principal,interestDue=l.interest_due_cents-interest,feeDue=l.fee_due_cents-fee;
    add(c,"UPDATE bank_credit_contracts SET principal_outstanding_cents=?,interest_due_cents=?,fee_due_cents=?,state=? WHERE id=?",outstanding,interestDue,feeDue,outstanding+interestDue+feeDue===0?"repaid":"active",l.id);
    add(c,"UPDATE bank_credit_contracts SET state=CASE WHEN EXISTS(SELECT 1 FROM bank_credit_installments WHERE contract_id=? AND due_at+86400<=? AND principal_paid_cents<principal_cents) THEN 'overdue' WHEN EXISTS(SELECT 1 FROM bank_credit_installments WHERE contract_id=? AND due_at<=? AND principal_paid_cents<principal_cents) THEN 'in_grace' ELSE 'active' END WHERE id=? AND state!='repaid'",l.id,c.now,l.id,c.now,l.id);
    return {id:l.id,state:outstanding+interestDue+feeDue===0?"repaid":"paid",principalCents:principal,interestCents:interest,feeCents:fee,ledgerId:ledger};
  }
  return savingsOrBusinessAction(c,action,b,p);
}

async function savingsOrBusinessAction(c:Context,action:string,b:Input,p:Row):Promise<unknown> {
  if(action==="v101.savings.open") {
    const amount=integer(b.principalCents,"deposit",1),kind=b.kind==="fixed"?"fixed":"demand",term=kind==="fixed"?integer(b.termWeeks,"deposit term"):null;
    const quote=await savingsQuote(c.e,kind,amount,term);
    if(b.consent!==true||b.termsHash!==quote.termsHash)fail("Review and accept the exact funded savings terms.","TERMS_CHANGED");
    const a=await account(c.e,c.actor.id);await assertNotRestricted(c,"member",c.actor.id,"cash");
    if(kind==="demand"&&await one(c.e,"SELECT 1 FROM bank_savings_contracts WHERE customer_id=? AND kind='demand' AND state='active'",c.actor.id))fail("Top up your existing demand savings instead.");
    const capacity=await reserveCapacity(c.e);if(quote.commitmentCents>capacity.depositFundingCents)fail("The bank cannot fund this interest promise. Your principal has not moved.","INSUFFICIENT_INTEREST_FUNDING");
    const savings=`${c.id}:savings`,funding=`${c.id}:funding`;internalAccount(c,savings);commitment(c,funding,p.id,"deposit_interest",c.id,quote.commitmentCents);
    add(c,"INSERT INTO bank_savings_contracts(id,customer_id,policy_id,kind,state,account_id,principal_cents,weekly_rate_ppm,term_weeks,terms_json,terms_hash,accepted_at,maturity_at,checkpoint_at,commitment_id,funded_until,accrual_from) VALUES(?,?,?,?,'active',?,?,?,?,?,?,?,?,?,?,?,?)",c.id,c.actor.id,p.id,kind,savings,amount,kind==="fixed"?quote.weeklyRatePpm:null,term,JSON.stringify(quote.terms),quote.termsHash,c.now,kind==="fixed"?c.now+term!*WEEK_SECONDS:null,c.now,funding,c.now+(term??1)*WEEK_SECONDS,c.now);
    const ledger=post(c,"savings-open","savings_funding","Protected savings principal",[{account:a.id,amount:-amount},{account:savings,amount}]);return {id:c.id,state:"active",ledgerId:ledger};
  }
  if(["v101.savings.topup","v101.savings.withdraw","v101.savings.close","v101.savings.tick"].includes(action)) {
    const s=await one(c.e,"SELECT * FROM bank_savings_contracts WHERE id=? AND state='active'",str(b.id));
    if(!s){if(action.endsWith("tick"))return {state:"resolved"};fail("This active savings position was not found.","NOT_FOUND",404);}
    if(!action.endsWith("tick")&&s.customer_id!==c.actor.id)fail("This savings position belongs to another member.","FORBIDDEN",403);
    const through=Math.min(c.now,s.funded_until),segments=await savingsAccrual(c,s,through);
    if(action.endsWith("tick")&&through<s.funded_until)return {id:s.id,state:"not_due"};
    const close=action.endsWith("close")||(s.kind==="fixed"&&c.now>=s.maturity_at);
    if(s.kind==="fixed"&&!close)fail("Fixed savings support full early redemption or maturity, not top-ups or partial withdrawals.");
    if(close) {
      let interest=s.earned_cents;
      if(s.kind==="fixed"&&c.now<s.maturity_at) {
        const rateSegments=await savingsRateSegments(c.e,s.accepted_at,c.now);
        interest=quoteEarlyFixedDeposit(s.principal_cents,s.term_weeks,c.now-s.accepted_at,rateSegments.map(r=>({ratePpm:r.rate_ppm,seconds:r.to-r.from}))).interestCents;
      }
      const ledger=await closeSavings(c,s,interest,through,segments,s.kind==="fixed"&&c.now>=s.maturity_at?"matured":"redeemed");return {id:s.id,state:"closed",principalCents:s.principal_cents,interestCents:interest,ledgerId:ledger};
    }
    if(action.endsWith("tick")) {
      const old=await one(c.e,"SELECT remaining_cents FROM bank_program_commitments WHERE id=?",s.commitment_id),capacity=await reserveCapacity(c.e);
      await paySavingsInterest(c,s,s.earned_cents,through,segments);release(c,s.commitment_id);
      const nextPrincipal=s.principal_cents+s.earned_cents,nextFunding=demandInterestCommitment(nextPrincipal,WEEK_SECONDS)+(s.remainder_units?1:0);
      const free=capacity.depositFundingCents+old!.remaining_cents-s.earned_cents;
      if(nextFunding>free) {
        const a=await account(c.e,s.customer_id),amount=nextPrincipal;
        const ledger=post(c,"savings-return","savings_return","Demand funding ended; principal and earned interest returned",[{account:s.account_id,amount:-amount},{account:a.id,amount}]);
        add(c,"UPDATE bank_savings_contracts SET state='funding_returned',principal_cents=0,earned_cents=0 WHERE id=?",s.id);
        notice(c,s.customer_id,"savings.funding-return",s.id,"The next demand period could not be funded. Your principal and earned funded interest were returned without a fee.");return {id:s.id,state:"funding_returned",ledgerId:ledger};
      }
      const funding=`${c.id}:rollover`;commitment(c,funding,s.policy_id,"deposit_interest",`${s.id}:${s.funded_until}`,nextFunding);
      add(c,"UPDATE bank_savings_contracts SET principal_cents=?,earned_cents=0,commitment_id=?,funded_until=?,accrual_from=? WHERE id=?",nextPrincipal,funding,s.funded_until+WEEK_SECONDS,through,s.id);
      return {id:s.id,state:"renewed",fundedUntil:s.funded_until+WEEK_SECONDS};
    }
    if(c.now>=s.funded_until)fail("The funded period is settling. Retry after its weekly statement is posted.","SAVINGS_ROLLOVER_PENDING");
    const amount=integer(b.amountCents,"savings amount",1),a=await account(c.e,c.actor.id);
    const topup=action.endsWith("topup");
    if(!topup&&amount>s.principal_cents)fail("Withdraw no more than your current principal.");
    if(!topup&&amount===s.principal_cents){const ledger=await closeSavings(c,s,s.earned_cents,through,segments,"redeemed");return {id:s.id,state:"closed",ledgerId:ledger};}
    if(topup)await assertNotRestricted(c,"member",c.actor.id,"cash");
    const principal=s.principal_cents+(topup?amount:-amount),fundingCents=s.earned_cents+(s.remainder_units?1:0)+demandInterestCommitment(principal,s.funded_until-c.now),capacity=await reserveCapacity(c.e),old=await one(c.e,"SELECT remaining_cents FROM bank_program_commitments WHERE id=?",s.commitment_id);
    if(fundingCents>capacity.depositFundingCents+old!.remaining_cents)fail("The bank cannot fund the additional interest promise.","INSUFFICIENT_INTEREST_FUNDING");
    release(c,s.commitment_id);const funding=`${c.id}:resize`;commitment(c,funding,s.policy_id,"deposit_interest",c.id,fundingCents);
    add(c,"UPDATE bank_savings_contracts SET principal_cents=?,commitment_id=? WHERE id=?",principal,funding,s.id);
    const ledger=post(c,"savings-resize","savings_transfer",topup?"Demand savings top-up":"Demand savings withdrawal",[{account:a.id,amount:topup?-amount:amount},{account:s.account_id,amount:topup?amount:-amount}]);return {id:s.id,state:"active",ledgerId:ledger};
  }
  return businessReleaseAction(c,action,b,p);
}

export async function savingsQuote(e:Env,kind:string,principalCents:number,termWeeks:number|null) {
  integer(principalCents,"principal",1);if(kind!=="fixed"&&kind!=="demand")fail("Choose demand or fixed savings.");
  const fixed=kind==="fixed"?quoteFixedDeposit(principalCents,termWeeks!):null;
  const terms={version:RELEASE_VERSION,kind,principalCents,termWeeks:fixed?.termWeeks??null,weeklyRatePpm:fixed?.weeklyRatePpm??null,variable:kind==="demand",fundedWeeklyRollover:kind==="demand",fundingFailure:"return-principal-and-earned-interest",earlyExit:"min-earned-fixed-and-weighted-demand",feeCents:0};
  return {terms,termsHash:await sha256(JSON.stringify(terms)),weeklyRatePpm:fixed?.weeklyRatePpm??null,interestCents:fixed?.interestCents??null,payoutCents:fixed?.payoutCents??null,commitmentCents:fixed?.maximumInterestCents??demandInterestCommitment(principalCents,WEEK_SECONDS)};
}
async function savingsRateSegments(e:Env,from:number,to:number):Promise<(Row&{from:number;to:number;rate_ppm:number;version:number})[]> {
  if(to<=from)return [];
  const first=await one(e,"SELECT * FROM economy_rate_history WHERE effective_at<=? ORDER BY effective_at DESC,version DESC LIMIT 1",from);
  if(!first)fail("The applied public rate history is incomplete; preserve this position for reconciliation.","RATE_HISTORY_REQUIRED");
  const changes=await all(e,"SELECT * FROM economy_rate_history WHERE effective_at>? AND effective_at<? ORDER BY effective_at,version",from,to);
  const rows=[first,...changes];return rows.map((r,i)=>({...r,rate_ppm:Number(r.rate_ppm),version:Number(r.version),from:i?Number(r.effective_at):from,to:i+1<rows.length?Number(rows[i+1].effective_at):to})).filter(r=>r.to>r.from);
}
async function savingsAccrual(c:Context,s:Row,to:number) {
  if(to<=s.checkpoint_at)return [];
  const from=s.checkpoint_at,before=s.earned_cents,remainderBefore=s.remainder_units;
  const segments=s.kind==="fixed"?[{from:s.checkpoint_at,to,rate_ppm:s.weekly_rate_ppm,version:0}]:await savingsRateSegments(c.e,s.checkpoint_at,to);
  for(const segment of segments) {
    const earned=accrueSimpleInterest(s.principal_cents,segment.rate_ppm,segment.to-segment.from,s.remainder_units);
    s.earned_cents+=earned.interestCents;s.remainder_units=earned.remainderUnits;
  }
  add(c,"INSERT INTO bank_savings_checkpoints(id,contract_id,from_at,to_at,principal_cents,segments_json,earned_cents,remainder_before,remainder_after) VALUES(?,?,?,?,?,?,?,?,?)",`${c.id}:checkpoint`,s.id,from,to,s.principal_cents,JSON.stringify(segments),s.earned_cents-before,remainderBefore,s.remainder_units);
  s.checkpoint_at=to;add(c,"UPDATE bank_savings_contracts SET earned_cents=?,remainder_units=?,checkpoint_at=? WHERE id=?",s.earned_cents,s.remainder_units,to,s.id);return segments;
}
async function paySavingsInterest(c:Context,s:Row,interest:number,through:number,segments:Row[]) {
  const funding=await one(c.e,"SELECT remaining_cents FROM bank_program_commitments WHERE id=? AND state='reserved'",s.commitment_id);
  if(!funding||funding.remaining_cents<interest)fail("Preserve the position: its funded interest needs reconciliation.","SAVINGS_FUNDING_CONFLICT");
  let ledger:string|null=null;
  if(interest) {
    const remaining=funding.remaining_cents-interest;
    add(c,"UPDATE bank_program_commitments SET remaining_cents=?,state=? WHERE id=?",remaining,remaining?"reserved":"consumed",s.commitment_id);
    ledger=post(c,"savings-interest","deposit_interest","Funded savings interest",[{account:"economy-reserve",amount:-interest},{account:s.account_id,amount:interest}]);
    income(c,s.customer_id,"deposit_interest",interest,ledger);
  }
  if(through>(s.accrual_from??s.accepted_at))add(c,"INSERT INTO bank_savings_accruals(id,contract_id,from_at,to_at,rate_version,earned_cents,remainder_units,ledger_id,evidence_json) VALUES(?,?,?,?,?,?,?,?,?)",`${c.id}:accrual`,s.id,s.accrual_from??s.accepted_at,through,segments.length===1?segments[0].version:0,interest,s.remainder_units,ledger,JSON.stringify({segments,checkpoint:through}));
  return ledger;
}
async function closeSavings(c:Context,s:Row,interest:number,through:number,segments:Row[],state:string) {
  await paySavingsInterest(c,s,interest,through,segments);release(c,s.commitment_id);
  const a=await account(c.e,s.customer_id),amount=s.principal_cents+interest;
  const ledger=post(c,"savings-close","savings_return","Savings principal and funded interest returned",[{account:s.account_id,amount:-amount},{account:a.id,amount}]);
  add(c,"UPDATE bank_savings_contracts SET state=?,principal_cents=0,earned_cents=0 WHERE id=?",state,s.id);return ledger;
}
async function businessReleaseAction(c:Context,action:string,b:Input,p:Row):Promise<unknown> {
  if(action.startsWith("v101.admission.")&&!await admissionInstalled(c.e))fail("Install the complete public-admission migration before using this command.","ADMISSION_MIGRATION_REQUIRED",503);
  if(action.startsWith("v101.apps."))return (await import("./app-access")).appAccessAction(c,action,b);
  if(action==="v101.admission.reserve") {
    const quote=await admissionQuote(c.e,c.actor,b,c.now);
    if(b.consent!==true||b.termsHash!==quote.termsHash)fail("Review and accept the current company cash, float and lock.","TERMS_CHANGED");
    if(await one(c.e,"SELECT 1 FROM bank_company_admissions WHERE company_id=? AND state!='canceled'",quote.companyId))fail("This company already has an active admission.");
    const capital=`company:${quote.companyId}:capital`;internalAccount(c,capital,"company_capital",quote.companyId);
    const ledger=post(c,"admission-lock","v101_admission_lock","Fixed J$1,000 public admission capital lock",[{account:`company:${quote.companyId}:operating`,amount:-rules.publicCapitalLockCents},{account:capital,amount:rules.publicCapitalLockCents}]);
    add(c,"INSERT INTO bank_company_admissions(id,company_id,exchange_offering_id,state,cash_snapshot_cents,lock_cents,terms_hash,lock_ledger_id,created_at,owner_id,terms_json) VALUES(?,?,?,'reserved',?,?,?,?,?,?,?)",c.id,quote.companyId,c.id,quote.cashCents,quote.lockedCents,quote.termsHash,ledger,c.now,c.actor.id,JSON.stringify(quote));
    return {id:c.id,state:"reserved",lockedCents:quote.lockedCents,termsHash:quote.termsHash};
  }
  if(action==="v101.admission.cancel") {
    const a=await one(c.e,"SELECT * FROM bank_company_admissions WHERE id=? AND owner_id=? AND state='reserved'",str(b.id),c.actor.id);
    if(!a)fail("Only an unclaimed admission can be canceled by its owner.");
    await requireManager(c,a.company_id);
    const ledger=`${c.id}:admission-cancel`;
    add(c,"UPDATE bank_company_admissions SET state='canceled' WHERE id=?",a.id);
    add(c,"INSERT INTO bank_admission_cancellations(admission_id,ledger_id,actor_id,created_at) VALUES(?,?,?,?)",a.id,ledger,c.actor.id,c.now);
    post(c,"admission-cancel","v101_admission_cancel","Canceled unpublished admission; return its one capital lock",[{account:`company:${a.company_id}:capital`,amount:-100000},{account:`company:${a.company_id}:operating`,amount:100000}]);
    return {id:a.id,state:"canceled",ledgerId:ledger};
  }
  if(action==="v101.admission.claim"||action==="v101.admission.complete") {
    const a=await one(c.e,"SELECT * FROM bank_company_admissions WHERE id=? AND state IN ('reserved','publishing') AND terms_json IS NOT NULL",str(b.id));
    if(!a)fail("The reviewed admission is not ready for publication.");
    const asset=str(b.assetId);if(!/^asset_[a-f0-9]{64}$/.test(asset)||b.termsHash!==a.terms_hash||(a.exchange_asset_id&&a.exchange_asset_id!==asset))fail("Publication must use its immutable reviewed mapping.","ADMISSION_MAPPING_CONFLICT");
    if(action.endsWith("claim")) {
      add(c,"UPDATE bank_company_admissions SET state='publishing',exchange_asset_id=? WHERE id=?",asset,a.id);return {id:a.id,state:"publishing",terms:JSON.parse(a.terms_json)};
    }
    if(a.state!=="publishing")fail("Claim this admission before completing publication.");
    add(c,"UPDATE economy_companies SET exchange_asset_id=? WHERE id=?",asset,a.company_id);
    add(c,"UPDATE bank_company_admissions SET state='public' WHERE id=?",a.id);notice(c,a.owner_id,"company.public",a.id,"Your company's reviewed public listing is ready. Receiving details and bank obligations are unchanged.");return {id:a.id,state:"public",companyId:a.company_id};
  }
  if(action==="v101.billing.replace") {
    const old=await one(c.e,"SELECT p.*,s.company_id FROM company_plan_versions p JOIN company_services s ON s.id=p.service_id WHERE p.id=?",str(b.oldPlanId));
    const next=await one(c.e,"SELECT * FROM company_plan_versions WHERE id=?",str(b.newPlanId));
    if(!old||!next||old.id===next.id||old.kind!=="subscription"||next.kind!=="subscription"||old.service_id!==next.service_id)fail("Select distinct fixed subscription versions of the same service.");
    await requireManager(c,old.company_id);
    if(b.consent!==true||b.termsHash!==next.terms_hash)fail("Confirm the exact replacement price and terms.","TERMS_CHANGED");
    if(await one(c.e,"SELECT 1 FROM bank_fixed_plan_replacements WHERE old_plan_id=? OR old_plan_id=?",old.id,next.id))fail("A selected plan has already been replaced.");
    add(c,"INSERT INTO bank_fixed_plan_replacements(old_plan_id,new_plan_id,created_at,operation_id) VALUES(?,?,?,?)",old.id,next.id,c.now,c.id);
    add(c,"INSERT INTO bank_billing_replacement_notifications(subscription_id,old_plan_id,new_plan_id,customer_id) SELECT s.id,?,?,a.customer_id FROM company_subscriptions s JOIN checkout_authorizations a ON a.id=s.authorization_id WHERE a.plan_version_id=? AND s.state IN ('active','past_due')",old.id,next.id,old.id);
    add(c,"INSERT OR IGNORE INTO bank_release_notices(id,customer_id,kind,reference,message,created_at) SELECT ?||':'||a.customer_id,a.customer_id,'billing.replaced',?, ?,? FROM company_subscriptions s JOIN checkout_authorizations a ON a.id=s.authorization_id WHERE a.plan_version_id=? AND s.state IN ('active','past_due')",c.id,c.id,`The company replaced its fixed subscription price. Old renewals are canceled; paid service remains valid through its original end. Open the new offer and consent before any new-price charge. Replacement: ${next.id}`,c.now,old.id);
    add(c,"UPDATE company_subscriptions SET paid_through=COALESCE(paid_through,CASE WHEN state='active' THEN next_charge_at ELSE NULL END),state='canceled',canceled_at=?,next_charge_at=NULL,version=version+1 WHERE state IN ('active','past_due') AND authorization_id IN (SELECT id FROM checkout_authorizations WHERE plan_version_id=?)",c.now,old.id);
    return {id:c.id,state:"replaced",freshConsentRequired:true,newPlanId:next.id};
  }
  if(action==="v101.billing.notify") {
    const n=await one(c.e,"SELECT n.*,p.service_id,s.paid_through FROM bank_billing_replacement_notifications n JOIN company_plan_versions p ON p.id=n.old_plan_id JOIN company_subscriptions s ON s.id=n.subscription_id WHERE n.subscription_id=? AND n.delivered=0",str(b.id));
    if(!n)return {state:"resolved"};
    await outbox(c,"subscription.canceled",{subscriptionId:n.subscription_id,customerId:n.customer_id,serviceId:n.service_id,paidThrough:n.paid_through,newPlanId:n.new_plan_id,freshConsentRequired:true},`${c.id}:replacement`);
    add(c,"UPDATE bank_billing_replacement_notifications SET delivered=1 WHERE subscription_id=?",n.subscription_id);return {state:"notified"};
  }
  return fail("Unknown release command.","NOT_FOUND",404);
}

export async function admissionQuote(e:Env,actor:Customer,b:Input,now=Math.floor(Date.now()/1000)) {
  if(!await admissionInstalled(e))fail("Install the complete public-admission migration before quoting a listing.","ADMISSION_MIGRATION_REQUIRED",503);
  const id=str(b.companyId);await requireManager({e,actor,now} as Context,id);
  const company=await one(e,"SELECT c.display_name,p.* FROM private_company_profiles p JOIN economy_companies c ON c.id=p.company_id WHERE p.company_id=? AND p.owner_id=?",id,actor.id);
  if(!company)fail("Only this private company's founder can approve public admission.","COMPANY_OWNER_REQUIRED",403);
  if(await one(e,"SELECT 1 FROM bank_company_admissions WHERE company_id=? AND state!='canceled'",id))fail("This company already has a public admission.");
  const a=await one(e,"SELECT * FROM company_spending_balances WHERE company_id=?",id);
  if(!a)fail("The company cash report is unavailable.");
  const ticker=str(b.ticker,"ticker",3).toUpperCase();if(!/^[A-Z]{3}$/.test(ticker))fail("Use a three-letter stock ticker.","INVALID_FIELD",400);
  const math=quotePublicOffering({cashCents:Number(a.posted_cents),availableCents:Number(a.spendable_cents??a.available_cents),totalShares:integer(b.totalShares,"total shares"),publicShares:integer(b.publicShares,"public shares"),initialPriceCents:integer(b.initialPriceCents,"initial price")});
  const quote={version:RELEASE_VERSION,companyId:id,companyName:company.display_name,handle:company.handle,description:company.description,ticker,...math};
  return {...quote,termsHash:await sha256(JSON.stringify(quote))};
}
export async function pendingAdmissions(e:Env) {
  if(!await admissionInstalled(e))return [];
  return all(e,"SELECT a.*,c.joe_auth_user_id AS owner_subject,c.display_name AS owner_name,c.username AS owner_handle FROM bank_company_admissions a JOIN bank_customers c ON c.id=a.owner_id WHERE a.state IN ('reserved','publishing') AND c.status='active' AND c.joe_auth_user_id IS NOT NULL ORDER BY a.created_at,a.id LIMIT 10");
}

export async function releaseView(e:Env,actor:Customer,consoleView=false) {
  if(consoleView)operator(actor);
  if(!await releaseInstalled(e))return {installed:false,active:false};
  const active=await releasePolicy(e),capacity=await reserveCapacity(e);
  const allowed=consoleView?"1=1":"(customer_id=? OR company_id IN (SELECT company_id FROM economy_company_roles WHERE customer_id=?))",params=consoleView?[]:[actor.id,actor.id];
  const applications=await all(e,`SELECT * FROM bank_credit_applications WHERE ${allowed} ORDER BY created_at DESC LIMIT 100`,...params);
  const offers=await all(e,`SELECT o.*,a.borrower_kind,a.customer_id,a.company_id,a.purpose FROM bank_credit_offers o JOIN bank_credit_applications a ON a.id=o.application_id WHERE ${consoleView?"1=1":"(a.customer_id=? OR a.company_id IN (SELECT company_id FROM economy_company_roles WHERE customer_id=?))"} ORDER BY o.created_at DESC LIMIT 100`,...params);
  const loans=await all(e,`SELECT l.*,o.terms_json FROM bank_credit_contracts l LEFT JOIN bank_credit_offers o ON o.id=l.offer_id WHERE ${allowed} ORDER BY l.accepted_at DESC LIMIT 100`,...params);
  const installments=await all(e,`SELECT i.* FROM bank_credit_installments i JOIN bank_credit_contracts l ON l.id=i.contract_id WHERE ${consoleView?"1=1":"(l.customer_id=? OR l.company_id IN (SELECT company_id FROM economy_company_roles WHERE customer_id=?))"} ORDER BY i.due_at LIMIT 500`,...params);
  const savings=await all(e,`SELECT * FROM bank_savings_contracts WHERE ${consoleView?"1=1":"customer_id=?"} ORDER BY accepted_at DESC LIMIT 100`,...(consoleView?[]:[actor.id]));
  const companies=await all(e,`SELECT c.id,c.display_name,b.posted_cents,b.spendable_cents AS available_cents,p.owner_id,p.handle FROM economy_companies c JOIN economy_accounts a ON a.company_id=c.id AND a.purpose='company_operating' JOIN company_spending_balances b ON b.id=a.account_id LEFT JOIN private_company_profiles p ON p.company_id=c.id WHERE c.state='active' ${consoleView?"":"AND c.id IN (SELECT company_id FROM economy_company_roles WHERE customer_id=?)"} ORDER BY c.display_name LIMIT 100`,...(consoleView?[]:[actor.id]));
  const notices=await all(e,"SELECT * FROM bank_release_notices WHERE customer_id=? ORDER BY created_at DESC LIMIT 50",actor.id);
  const admissions=await all(e,`SELECT * FROM bank_company_admissions WHERE ${consoleView?"1=1":"company_id IN (SELECT company_id FROM economy_company_roles WHERE customer_id=?)"} ORDER BY created_at DESC LIMIT 100`,...(consoleView?[]:[actor.id]));
  const bankReview=consoleView&&await (await import("./app-access")).appsInstalled(e)?await all(e,"SELECT t.id,t.company_id,c.display_name AS company_name,t.amount_cents,t.reference,t.description,t.created_at FROM bank_company_app_transfers t JOIN economy_companies c ON c.id=t.company_id WHERE t.state='bank_review' ORDER BY t.created_at LIMIT 50"):[];
  return {installed:true,active:Boolean(active),policyId:active?.id??null,bankReview,rules,rulesHash:await sha256(JSON.stringify(rules)),capacity,applications,offers,loans,installments,savings,companies,notices,admissions,ratePpm:(await one(e,"SELECT rate_ppm FROM economy_runtime"))?.rate_ppm??null};
}
export async function runReleaseJobs(e:Env,now:number,run:(key:string,action:string,input:Input)=>Promise<unknown>) {
  if(!await releasePolicy(e))return;
  const {dueItems,attemptJob}=await import("./jobs");
  for(const offer of await dueItems(e,"v101_offer_expiry","SELECT id AS item_id,id FROM bank_credit_offers WHERE state='offered' AND expires_at<=?",[now]))
    await attemptJob(e,"v101_offer_expiry",offer,now,()=>run(`v101_expire_${offer.id}`,"v101.credit.expire",{id:offer.id}));
  for(const l of await dueItems(e,"v101_credit_due","SELECT id AS item_id,id,checkpoint_at FROM bank_credit_contracts WHERE state IN ('active','in_grace','overdue','restructured') AND checkpoint_at<=?",[now-60]))
    await attemptJob(e,"v101_credit_due",l,now,()=>run(`v101_loan_${l.id}_${l.checkpoint_at}`,"v101.credit.tick",{id:l.id}));
  for(const s of await dueItems(e,"v101_savings_due","SELECT id AS item_id,id,funded_until FROM bank_savings_contracts WHERE state='active' AND funded_until<=?",[now]))
    await attemptJob(e,"v101_savings_due",s,now,()=>run(`v101_save_${s.id}_${s.funded_until}`,"v101.savings.tick",{id:s.id}));
  for(const n of await dueItems(e,"v101_billing_notices","SELECT subscription_id AS item_id FROM bank_billing_replacement_notifications WHERE delivered=0"))
    await attemptJob(e,"v101_billing_notices",n,now,async()=>run(`v101_notice_${await sha256(n.item_id)}`,"v101.billing.notify",{id:n.item_id}));
}
