import { describe,it,expect } from "vitest";
import { TestD1 } from "./database";
import { economyCommand } from "../src/economy/routes";
import { savingsQuote,reserveCapacity,releaseView,admissionQuote } from "../src/economy/release-v101";
import { bankComponent } from "../src/economy/circulation";
import { V101_POLICY,WEEK_SECONDS } from "../../shared/releases/v101";
import { sha256 } from "../src/http";
import type { Customer } from "../src/env";
import {newYorkWall} from "../../shared/economy/runtime";
const T=1796065200;
function person(db:TestD1,id:string,role="member") {
  db.db.prepare("INSERT INTO bank_customers(id,joe_auth_user_id,display_name,username,email,role,status) VALUES(?,?,?,?,?,?,'active')").run(id,`subject-${id}`,id,id,`${id}@example.test`,role);
  db.db.prepare("INSERT INTO bank_accounts(id,customer_id,account_kind) VALUES(?,?,'transaction')").run(`${id}:cash`,id);
  return db.db.prepare("SELECT * FROM bank_customers WHERE id=?").get(id) as unknown as Customer;
}
function funds(db:TestD1,account:string,amount:number,id:string=crypto.randomUUID()) {
  db.db.prepare("INSERT INTO ledger_transactions(id,transaction_type,business_reference,description) VALUES(?,'opening_grant',?,'Isolated fixture cash')").run(id,id);
  db.db.prepare("INSERT INTO ledger_lines(id,transaction_id,account_id,amount_cents) VALUES(?,?,?,-?)").run(`${id}-out`,id,"economy-issuance",amount);
  db.db.prepare("INSERT INTO ledger_lines(id,transaction_id,account_id,amount_cents) VALUES(?,?,?,?)").run(`${id}-in`,id,account,amount);
  db.db.prepare("UPDATE ledger_transactions SET state='posted' WHERE id=?").run(id);
}
async function setup(capitalize=true) {
  const db=new TestD1(true,false),staff=person(db,"fixture-staff","administrator"),member=person(db,"fixture-member");
  db.db.exec("INSERT INTO economy_policy_versions(id,version,state,rules_json,approved_by,approved_at) VALUES('fixture-base',1,'approved','{\"initialRatePpm\":10000,\"lendingBudgetCents\":1000000,\"openingGrantsEnabled\":false,\"loans\":[]}','fixture-staff',1); UPDATE economy_runtime SET active_policy_id='fixture-base',rate_ppm=10000,rate_version=1,rate_checkpoint=1796065200; INSERT INTO economy_rate_history(version,rate_ppm,effective_at) VALUES(1,10000,1796065200)");
  let n=0;const run=(actor:Customer,action:string,input:Record<string,unknown>,now=T,key?:string)=>economyCommand(db.env(),actor,key??`fixture_op_${++n}`,action,input,now,/\.(tick|expire|claim|complete|notify|execute)$/.test(action)) as Promise<any>;
  await run(staff,"v101.activate",{confirm:true,rulesHash:await sha256(JSON.stringify(V101_POLICY))});
  if(capitalize)await run(staff,"v101.capital.increase",{confirm:true});else db.db.exec("INSERT OR IGNORE INTO bank_accounts(id,account_kind) VALUES('economy-issuance','internal_clearing')");funds(db,`${member.id}:cash`,1000000);
  const money=async()=>{const component=await bankComponent(db.env(),T);return (component as any).metrics.globalCurrencyCents;};
  return {db,staff,member,run,money};
}
async function loan(f:Awaited<ReturnType<typeof setup>>,companyId?:string,amount=100000) {
  const app=await f.run(f.member,"v101.credit.apply",{borrowerKind:companyId?"company":"member",companyId,principalCents:amount,termWeeks:2,purpose:"Fixture service and weekly repayment plan"});
  const offer=await f.run(f.staff,"v101.credit.offer",{id:app.id});
  return f.run(f.member,"v101.credit.accept",{id:offer.id,consent:true,termsHash:offer.termsHash});
}
function company(f:Awaited<ReturnType<typeof setup>>,cash=500000) {
  f.db.db.exec("INSERT INTO economy_companies(id,exchange_asset_id,state,display_name) VALUES('fixture-company','private-fixture','active','Fixture Company'); INSERT INTO private_company_profiles(company_id,owner_id,handle,description,created_at) VALUES('fixture-company','fixture-member','fixture-co','Fixture service company',1); INSERT INTO economy_company_roles(company_id,customer_id,role) VALUES('fixture-company','fixture-member','manager'); INSERT INTO bank_accounts(id,account_kind) VALUES('company:fixture-company:operating','internal_clearing'); INSERT INTO economy_accounts(account_id,company_id,purpose) VALUES('company:fixture-company:operating','fixture-company','company_operating')");
  if(cash)funds(f.db,"company:fixture-company:operating",cash);return "fixture-company";
}
describe("1.0.1-beta real bank commands on unseeded memory fixtures",()=>{
  it("Stage 4 accepts weekly employee consent and pays each due period once",async()=>{
    const f=await setup();try{company(f);const employee=person(f.db,"fixture-employee"),before=await f.money();
      const offer=await f.run(f.member,"stage4.employee.add",{companyId:"fixture-company",employee:employee.username,weeklyCents:10000,consent:true});
      await expect(f.run(f.member,"stage4.employee.accept",{id:offer.id,termsHash:offer.termsHash,consent:true})).rejects.toMatchObject({code:"CONSENT_REQUIRED"});
      await f.run(employee,"stage4.employee.accept",{id:offer.id,termsHash:offer.termsHash,consent:true});
      const {stage4View}=await import("../src/economy/stage4");expect((await stage4View(f.db.env(),f.member,"fixture-company")).weeklyCostCents).toBe(10000);
      await f.run(f.member,"stage4.payroll.tick",{id:offer.id},T+WEEK_SECONDS,"fixture_wage_once");await f.run(f.member,"stage4.payroll.tick",{id:offer.id},T+WEEK_SECONDS,"fixture_wage_once");
      expect(f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id=?").get(`${employee.id}:cash`)?.posted_cents).toBe(10000);expect(f.db.db.prepare("SELECT COUNT(*) AS n FROM company_weekly_payments").get()?.n).toBe(1);expect(await f.money()).toBe(before);
      await f.run(f.member,"stage4.employee.stop",{id:offer.id},T+WEEK_SECONDS+60);await f.run(f.member,"stage4.payroll.tick",{id:offer.id},T+2*WEEK_SECONDS);await f.run(f.member,"stage4.payroll.tick",{id:offer.id},T+3*WEEK_SECONDS);expect(f.db.db.prepare("SELECT COUNT(*) AS n FROM company_weekly_payments").get()?.n).toBe(2);
    }finally{f.db.db.close();}
  });
  it("Stage 4 leaves unfunded wages due and prevents owner self-pay bypass",async()=>{
    const f=await setup();try{company(f,0);const employee=person(f.db,"fixture-employee");
      await expect(f.run(f.member,"stage4.employee.add",{companyId:"fixture-company",employee:f.member.id,weeklyCents:10000,consent:true})).rejects.toThrow("independently reviewed");
      const offer=await f.run(f.member,"stage4.employee.add",{companyId:"fixture-company",employee:employee.id,weeklyCents:10000,consent:true});await f.run(employee,"stage4.employee.accept",{id:offer.id,termsHash:offer.termsHash,consent:true});
      await expect(f.run(f.member,"stage4.payroll.tick",{id:offer.id},T+WEEK_SECONDS)).rejects.toMatchObject({code:"PAYROLL_UNFUNDED"});expect(f.db.db.prepare("SELECT COUNT(*) AS n FROM company_weekly_payments").get()?.n).toBe(0);
      funds(f.db,"company:fixture-company:operating",10000);await f.run(f.member,"stage4.payroll.tick",{id:offer.id},T+WEEK_SECONDS+60);expect(f.db.db.prepare("SELECT COUNT(*) AS n FROM company_weekly_payments").get()?.n).toBe(1);
    }finally{f.db.db.close();}
  });
  it("Stage 4 pays another company and recognizes the recipient's service revenue",async()=>{
    const f=await setup();try{company(f);f.db.db.exec("INSERT INTO economy_companies(id,exchange_asset_id,state,display_name) VALUES('fixture-vendor','private-vendor','active','Fixture Vendor'); INSERT INTO private_company_profiles(company_id,owner_id,handle,description,created_at) VALUES('fixture-vendor','fixture-member','fixture-vendor','Service vendor',1); INSERT INTO bank_accounts(id,account_kind) VALUES('company:fixture-vendor:operating','internal_clearing'); INSERT INTO economy_accounts(account_id,company_id,purpose) VALUES('company:fixture-vendor:operating','fixture-vendor','company_operating')");
      const receiver=f.db.db.prepare("SELECT id FROM bank_receiving_accounts WHERE company_id='fixture-vendor'").get()!.id,before=await f.money();await f.run(f.member,"stage4.company.pay",{companyId:"fixture-company",recipientKind:"company",recipientId:receiver,amountCents:25000,description:"Service sponsorship",consent:true});expect(f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='company:fixture-vendor:operating'").get()?.posted_cents).toBe(25000);expect(await f.money()).toBe(before);
      const {businessRevenue}=await import("../src/economy/business");expect((await businessRevenue({e:f.db.env()},"fixture-vendor")).gross).toBe(25000);
    }finally{f.db.db.close();}
  });
  it("Stage 4 sends company-funded member income without debiting the owner's wallet",async()=>{
    const f=await setup();try{company(f);const employee=person(f.db,"fixture-employee"),before=await f.money(),personal=f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id=?").get(`${f.member.id}:cash`)?.posted_cents;
      await f.run(f.member,"stage4.company.pay",{companyId:"fixture-company",recipientKind:"member",recipientId:employee.id,amountCents:12345,description:"Delivered service income",consent:true});expect(f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id=?").get(`${employee.id}:cash`)?.posted_cents).toBe(12345);expect(f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id=?").get(`${f.member.id}:cash`)?.posted_cents).toBe(personal);expect(await f.money()).toBe(before);
    }finally{f.db.db.close();}
  });
  it("upgrades an existing capital basis without resetting spent reserve cash",async()=>{
    const f=await setup(false);try{await f.run(f.staff,"reserve.initialize",{});funds(f.db,"economy-reserve",-1000000,"fixture-old-reserve-spending");await f.run(f.staff,"v101.capital.increase",{confirm:true});expect(f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='economy-reserve'").get()?.posted_cents).toBe(49000000);await f.run(f.staff,"v101.capital.increase",{confirm:true});expect(f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='economy-reserve'").get()?.posted_cents).toBe(49000000);}finally{f.db.db.close();}
  });
  it("preserves earned demand interest through a partial withdrawal",async()=>{
    const f=await setup();try{const before=await f.money(),q=await savingsQuote(f.db.env(),"demand",20000,null),s=await f.run(f.member,"v101.savings.open",{kind:"demand",principalCents:20000,termsHash:q.termsHash,consent:true});await f.run(f.member,"v101.savings.withdraw",{id:s.id,amountCents:10000},T+WEEK_SECONDS/2);const closed=await f.run(f.member,"v101.savings.close",{id:s.id},T+WEEK_SECONDS);expect(closed.interestCents).toBe(150);expect(await f.money()).toBe(before);}finally{f.db.db.close();}
  });
  it("returns principal and lower demand interest on early fixed exit",async()=>{
    const f=await setup();try{const before=await f.money(),q=await savingsQuote(f.db.env(),"fixed",100000,8),s=await f.run(f.member,"v101.savings.open",{kind:"fixed",principalCents:100000,termWeeks:8,termsHash:q.termsHash,consent:true});const closed=await f.run(f.member,"v101.savings.close",{id:s.id},T+WEEK_SECONDS);expect(closed.principalCents).toBe(100000);expect(closed.interestCents).toBe(1000);expect(await f.money()).toBe(before);}finally{f.db.db.close();}
  });
  it("applies a scheduled rate once at its due minute and accrues demand at actual rate boundaries",async()=>{
    const f=await setup();try{
      const q=await savingsQuote(f.db.env(),"demand",1000000,null),s=await f.run(f.member,"v101.savings.open",{kind:"demand",principalCents:1000000,consent:true,termsHash:q.termsHash});
      const op=await f.run(f.staff,"rate.schedule",{policyVersion:1,effectiveLocal:newYorkWall(T+60),deltaPpm:50,explanation:"Fixture scheduled public rate adjustment"});
      expect(op.state).toBe("pending");await expect(f.run(f.staff,"rate.execute",{id:op.id},T+59)).rejects.toThrow("not due");expect(f.db.db.prepare("SELECT rate_ppm FROM economy_runtime").get()?.rate_ppm).toBe(10000);
      await f.run(f.staff,"rate.execute",{id:op.id},T+60,"fixture_due_rate_key");await f.run(f.staff,"rate.execute",{id:op.id},T+61,"fixture_due_rate_key");
      expect(f.db.db.prepare("SELECT state FROM bank_rate_operations WHERE id=?").get(op.id)?.state).toBe("applied");expect(f.db.db.prepare("SELECT rate_ppm FROM economy_runtime").get()?.rate_ppm).toBe(10050);expect(f.db.db.prepare("SELECT COUNT(*) AS n FROM economy_rate_history").get()?.n).toBe(2);
      await f.run(f.member,"v101.savings.close",{id:s.id},T+WEEK_SECONDS);
      expect(f.db.db.prepare("SELECT earned_cents FROM bank_savings_checkpoints WHERE contract_id=?").get(s.id)?.earned_cents).toBe(10049);
      expect(await f.money()).toBe(51000000);
    }finally{f.db.db.close();}
  });
  it("capitalizes a fresh bank once and preserves actual cash on later retries",async()=>{
    const f=await setup();try{
      expect(f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='economy-reserve'").get()?.posted_cents).toBe(50000000);
      expect((await f.run(f.staff,"v101.capital.increase",{confirm:true})).increaseCents).toBe(0);
      expect(f.db.db.prepare("SELECT COUNT(*) AS n FROM bank_reserve_capital_events").get()?.n).toBe(1);
      await expect(f.run(f.member,"v101.capital.increase",{confirm:true})).rejects.toMatchObject({code:"OPERATOR_REQUIRED"});
    }finally{f.db.db.close();}
  });
  it("reserves offers, disburses exactly once, repays components and conserves currency",async()=>{
    const f=await setup();try{
      const before=await f.money(),l=await loan(f);
      expect(before).toBe(51000000);
      expect((await reserveCapacity(f.db.env())).memberOutstandingCents).toBe(100000);
      expect(await f.money()).toBe(before);
      await expect(loan(f)).rejects.toMatchObject({code:"ACTIVE_LOAN"});
      const paid=await f.run(f.member,"v101.credit.repay",{id:l.id,amountCents:101000},T+WEEK_SECONDS,"stable_repayment_key");
      expect(paid).toMatchObject({principalCents:100000,interestCents:1000,feeCents:0,state:"repaid"});
      expect(await f.run(f.member,"v101.credit.repay",{id:l.id,amountCents:101000},T+WEEK_SECONDS+60,"stable_repayment_key")).toEqual(paid);
      expect((await reserveCapacity(f.db.env())).memberOutstandingCents).toBe(0);expect(await f.money()).toBe(before);
    }finally{f.db.db.close();}
  });
  it("keeps the 24-hour reminder free and assesses one capped fee with cutoff evidence",async()=>{
    const f=await setup();try{
      const l=await loan(f);
      await f.run(f.staff,"v101.credit.tick",{id:l.id},T+WEEK_SECONDS+86399);
      expect(f.db.db.prepare("SELECT COUNT(*) AS n FROM bank_credit_late_assessments").get()?.n).toBe(0);
      await f.run(f.staff,"v101.credit.tick",{id:l.id},T+WEEK_SECONDS+86400);
      expect(f.db.db.prepare("SELECT fee_cents FROM bank_credit_late_assessments").get()?.fee_cents).toBe(500);
      await f.run(f.staff,"v101.credit.tick",{id:l.id},T+3*WEEK_SECONDS);
      expect(f.db.db.prepare("SELECT COUNT(*) AS n FROM bank_credit_late_assessments").get()?.n).toBe(1);
    }finally{f.db.db.close();}
  });
  it("debits a company for company debt without charging its manager",async()=>{
    const f=await setup();try{
      f.db.db.exec("INSERT INTO economy_companies(id,exchange_asset_id,state,display_name) VALUES('fixture-company','private-fixture','active','Fixture Company'); INSERT INTO economy_company_roles(company_id,customer_id,role) VALUES('fixture-company','fixture-member','manager'); INSERT INTO bank_accounts(id,account_kind) VALUES('company:fixture-company:operating','internal_clearing'); INSERT INTO economy_accounts(account_id,company_id,purpose) VALUES('company:fixture-company:operating','fixture-company','company_operating')");
      const personal=f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='fixture-member:cash'").get()?.posted_cents;
      const l=await loan(f,"fixture-company",200000);await f.run(f.member,"v101.credit.repay",{id:l.id,amountCents:200000});
      expect(f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='fixture-member:cash'").get()?.posted_cents).toBe(personal);
      expect((await reserveCapacity(f.db.env())).companyOutstandingCents).toBe(0);
    }finally{f.db.db.close();}
  });
  it.each([2,4,8])("pays funded %i-week fixed savings once at the accepted rate",async term=>{
    const f=await setup();try{
      const before=await f.money(),q=await savingsQuote(f.db.env(),"fixed",10000,term);
      const s=await f.run(f.member,"v101.savings.open",{kind:"fixed",principalCents:10000,termWeeks:term,consent:true,termsHash:q.termsHash});
      expect(await f.money()).toBe(before);
      const result=await f.run(f.staff,"v101.savings.tick",{id:s.id},T+term*WEEK_SECONDS,"fixed_maturity_key");
      expect(result.interestCents).toBe(q.interestCents);expect(await f.money()).toBe(before);
      expect(await f.run(f.staff,"v101.savings.tick",{id:s.id},T+term*WEEK_SECONDS+60,"fixed_maturity_key")).toEqual(result);
    }finally{f.db.db.close();}
  });
  it("accrues demand across topups/rate checkpoints, posts weekly and closes safely",async()=>{
    const f=await setup();try{
      const before=await f.money(),q=await savingsQuote(f.db.env(),"demand",10000,null),s=await f.run(f.member,"v101.savings.open",{kind:"demand",principalCents:10000,consent:true,termsHash:q.termsHash});
      await f.run(f.member,"v101.savings.topup",{id:s.id,amountCents:10000},T+WEEK_SECONDS/2);
      await f.run(f.staff,"v101.savings.tick",{id:s.id},T+WEEK_SECONDS);
      expect(f.db.db.prepare("SELECT principal_cents FROM bank_savings_contracts WHERE id=?").get(s.id)?.principal_cents).toBe(20150);
      await f.run(f.member,"v101.savings.close",{id:s.id},T+WEEK_SECONDS+60);
      expect(await f.money()).toBe(before);
      expect((await reserveCapacity(f.db.env())).interestCommittedCents).toBe(0);
    }finally{f.db.db.close();}
  });
  it("keeps native reports private and rejects unfunded savings without moving principal",async()=>{
    const f=await setup();try{
      const other=person(f.db,"fixture-other"),view=await releaseView(f.db.env(),other);
      expect((view as any).loans).toHaveLength(0);
      const q=await savingsQuote(f.db.env(),"fixed",100000000,8),old=f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='fixture-member:cash'").get()?.posted_cents;
      await expect(f.run(f.member,"v101.savings.open",{kind:"fixed",principalCents:100000000,termWeeks:8,termsHash:q.termsHash,consent:true})).rejects.toMatchObject({code:"INSUFFICIENT_INTEREST_FUNDING"});
      expect(f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='fixture-member:cash'").get()?.posted_cents).toBe(old);
    }finally{f.db.db.close();}
  });
  it("locks exactly J$1,000, preserves company cash/history and publishes under a service claim",async()=>{
    const f=await setup();try{
      const id=company(f),before=await f.money(),input={companyId:id,ticker:"FCO",totalShares:1000,publicShares:500,initialPriceCents:500};
      const q=await admissionQuote(f.db.env(),f.member,input,T),a=await f.run(f.member,"v101.admission.reserve",{...input,consent:true,termsHash:q.termsHash});
      expect(f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='company:fixture-company:operating'").get()?.posted_cents).toBe(400000);
      expect(f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='company:fixture-company:capital'").get()?.posted_cents).toBe(100000);expect(await f.money()).toBe(before);
      await expect(admissionQuote(f.db.env(),f.member,input,T)).rejects.toBeDefined();
      const assetId=`asset_${'a'.repeat(64)}`;
      await expect(economyCommand(f.db.env(),f.staff,"native_claim_rejected","v101.admission.claim",{id:a.id,assetId,termsHash:q.termsHash},T,false)).rejects.toMatchObject({code:"SERVICE_ONLY"});
      await f.run(f.staff,"v101.admission.claim",{id:a.id,assetId,termsHash:q.termsHash});
      await expect(f.run(f.member,"v101.admission.cancel",{id:a.id})).rejects.toBeDefined();
      await f.run(f.staff,"v101.admission.complete",{id:a.id,assetId,termsHash:q.termsHash});
      expect(f.db.db.prepare("SELECT exchange_asset_id FROM economy_companies WHERE id=?").get(id)?.exchange_asset_id).toBe(assetId);
      expect(f.db.db.prepare("SELECT id FROM bank_receiving_accounts WHERE company_id=?").get(id)?.id).toBe(2);
      expect(await f.money()).toBe(before);
    }finally{f.db.db.close();}
  });
  it("cancels an unclaimed lock once and permits a fresh admission without deleting history",async()=>{
    const f=await setup();try{
      const id=company(f),input={companyId:id,ticker:"FCO",totalShares:1000,publicShares:500,initialPriceCents:500};
      const q=await admissionQuote(f.db.env(),f.member,input,T),a=await f.run(f.member,"v101.admission.reserve",{...input,consent:true,termsHash:q.termsHash});
      const before=await f.money();await f.run(f.member,"v101.admission.cancel",{id:a.id});
      expect(await f.money()).toBe(before);expect(f.db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='company:fixture-company:operating'").get()?.posted_cents).toBe(500000);
      await expect(f.run(f.member,"v101.admission.cancel",{id:a.id})).rejects.toBeDefined();
      const next=await admissionQuote(f.db.env(),f.member,input,T);await f.run(f.member,"v101.admission.reserve",{...input,consent:true,termsHash:next.termsHash});
      expect(f.db.db.prepare("SELECT COUNT(*) AS n FROM bank_company_admissions").get()?.n).toBe(2);
    }finally{f.db.db.close();}
  });
  it("replaces a fixed subscription with notice and fresh consent while preserving paid service",async()=>{
    const f=await setup();try{
      company(f,0);f.db.db.exec("INSERT INTO company_services(id,company_id,joe_auth_app_id,state,callback_destination_id,display_name) VALUES('fixture-service','fixture-company','fixture-app','active','fixture-destination','Fixture Service')");
      const first=await f.run(f.member,"plan.create",{serviceId:"fixture-service",amountCents:1000,kind:"subscription",intervalDays:7,title:"Fixed service",terms:"Fixed original terms"});
      const paid=await f.run(f.member,"checkout.accept",{planId:first.id,termsHash:first.termsHash,consent:true});
      const old=f.db.db.prepare("SELECT * FROM company_subscriptions").get()!;
      const next=await f.run(f.member,"plan.create",{serviceId:"fixture-service",amountCents:1500,kind:"subscription",intervalDays:7,title:"New fixed service",terms:"New fixed amount after consent"});
      const before=await f.money();await f.run(f.member,"v101.billing.replace",{oldPlanId:first.id,newPlanId:next.id,termsHash:next.termsHash,consent:true});
      const canceled=f.db.db.prepare("SELECT * FROM company_subscriptions").get()!;
      expect(canceled.state).toBe("canceled");expect(canceled.next_charge_at).toBeNull();expect(canceled.paid_through).toBe(old.next_charge_at);
      expect(f.db.db.prepare("SELECT COUNT(*) AS n FROM bank_release_notices WHERE kind='billing.replaced'").get()?.n).toBe(1);expect(await f.money()).toBe(before);
      await expect(f.run(f.member,"checkout.accept",{planId:first.id,termsHash:first.termsHash,consent:true})).rejects.toBeDefined();
      await expect(f.run(f.member,"checkout.accept",{planId:next.id,termsHash:first.termsHash,consent:true})).rejects.toMatchObject({code:"CONSENT_REQUIRED"});
      await f.run(f.member,"checkout.accept",{planId:next.id,termsHash:next.termsHash,consent:true});expect(await f.money()).toBe(before);
      expect(paid).toBeDefined();
    }finally{f.db.db.close();}
  });
});
