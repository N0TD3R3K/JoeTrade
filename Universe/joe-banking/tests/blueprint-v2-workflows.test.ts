import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { TestD1 } from "./database";
import { economyCommand, runEconomyJobs, companyReport } from "../src/economy/routes";
import { permissions, effectiveRule, publicGovernance } from "../src/economy/governance";
import { activeRestrictions } from "../src/economy/enforcement";
import { bankComponent } from "../src/economy/circulation";
import { calendar } from "../../shared/economy/runtime";
import { command, post } from "../src/economy/core";
import { fiscalCapacity } from "../src/economy/fiscal";
import { memberV2, consoleV2 } from "../src/economy/v2-views";
import { createWire, resolveWire, reconciliation } from "../src/banking";
import { wallToSeconds } from "../../shared/economy/runtime";
import type { Customer } from "../src/env";
const initial = wallToSeconds("2026-11-16T10:00"), day = 86400;
const law = readFileSync(new URL("../../shared/governance/jutl-v2.txt",import.meta.url),"utf8").replaceAll("Status: NOT EFFECTIVE","Status: Published test fixture").replaceAll("(Draft for Approval)","(Test fixture)");
const juep = { features:{formation:true,capitalPayroll:true,b2b:true,acquisitions:true,fiscal:true,clearingReturns:true,ubi:false,issuance:false},capitalPayrollMaximumCents:100000,acquisitionConsent:"all_owners",acquisitionQuoteMaximumSeconds:3600,hardshipCriteria:"Independently reviewed documented need" };
describe("Blueprint V2 executable workflows (isolated money and approvals)",()=>{
 let db:TestD1, now:number, counter:number, admin:Customer,editor:Customer,reviewer:Customer,judge:Customer,appeal:Customer,alice:Customer,bob:Customer;
 const actor=(id:string)=>db.db.prepare("SELECT * FROM bank_customers WHERE id=?").get(id) as unknown as Customer;
 const cmd=(a:Customer,action:string,input:Record<string,unknown>={},key?:string)=>economyCommand(db.env(),a,key??`v2_test_${++counter}`,action,input,now,true) as Promise<any>;
 const row=(sql:string,...args:(string|number)[])=>db.db.prepare(sql).get(...args) as any;
 const balance=(id:string)=>row("SELECT posted_cents FROM bank_accounts WHERE id=?",id).posted_cents as number;
 async function publish(layer:string,config:unknown,content=layer==="JUTL"?law:"Complete fictional-economy test policy",effectiveAt=now){
  const d=await cmd(editor,"rule.draft",{layer,title:`Reviewed ${layer}`,content,config});
  await cmd(reviewer,"rule.approve",{id:d.id,termsHash:d.termsHash,confirm:true});
  await cmd(editor,"rule.publish",{id:d.id,termsHash:d.termsHash,confirm:true,effectiveAt,publicLocation:"http://127.0.0.1:4180/rules"});return d;
 }
 async function funded(){const d=await cmd(editor,"policy.draft",{rules:{designVersion:"economy-v2",initialRatePpm:10000,lendingBudgetCents:0,redistributionBudgetCents:0,openingGrantsEnabled:false,loans:[]}});await cmd(editor,"policy.approve",{id:d.id});await cmd(editor,"reserve.initialize");}
 async function form(id="ACME",owner=alice){const p=await effectiveRule(db.env(),"JUEP",now);return cmd(owner,"formation.settle",{companyId:id,name:id,amountCents:500000,ruleId:p?.id ?? "no_policy",termsHash:p?.terms_hash ?? "no_policy",consent:true,operationId:`settlement_${id}`});}
 async function lawReady(){await publish("JUTL",{catalog:"jutl-v2",responseSeconds:3*day,appealSeconds:7*day,initialHoldSeconds:36*3600,maximumHoldSeconds:7*day,retentionPolicy:"Test-only confidential records; access logged and reviewed."});}
 async function opened(type="member",id="demo-alice",article="2.01",incident=`incident_${counter}`){return cmd(editor,"case.open",{respondentType:type,respondentId:id,article,conductReference:incident,conductAt:now,allegations:"Specific manually reviewed allegations",evidence:"Receipt and counter-evidence summary",counterEvidence:"No automatic presumption"});}
 async function decided(severity=1,article="2.01") {const c=await opened("member",alice.id,article);await cmd(alice,"case.acknowledge",{id:c.id});now+=3*day;const d=await cmd(judge,"case.decide",{id:c.id,severity,elementsEstablished:true,assetScope:"all_assets",allAssetsConfirmed:true,scopeReasons:"Specific test necessity after independent proportionality review",findings:"Reasoned manual findings after response opportunity",evidence:"Reliable element-by-element evidence"});await cmd(alice,"case.acknowledge",{id:c.id,stage:"decision"});return {c,d};}
 beforeEach(async()=>{db=new TestD1();now=initial;counter=0;
  for(const [id,role] of [["admin","administrator"],["editor","operator"],["reviewer","operator"],["judge","operator"],["appeal","operator"]]) db.db.prepare("INSERT INTO bank_customers(id,display_name,username,email,role) VALUES(?,?,?,?,?)").run(id,id,id,`${id}@example.test`,role);
  admin=actor("admin");editor=actor("editor");reviewer=actor("reviewer");judge=actor("judge");appeal=actor("appeal");alice=actor("demo-alice");bob=actor("demo-bob");
  for(const a of [editor,reviewer,judge,appeal]) for(const permission of permissions) await cmd(admin,"authority.grant",{actorId:a.id,permission,evidence:"Explicit isolated acceptance-test authorization"});
  await funded();
 });
 afterEach(()=>db?.db.close());
 it("T02 keeps a deployed draft powerless, requires exact independent approval and future effective time",async()=>{
  const d=await cmd(editor,"rule.draft",{layer:"JUEP",title:"Formation",content:"Complete test policy",config:juep});
  await expect(cmd(editor,"rule.approve",{id:d.id,termsHash:d.termsHash,confirm:true})).rejects.toMatchObject({code:"REVIEWER_CONFLICT"});
  await expect(form()).rejects.toMatchObject({code:"EFFECTIVE_POLICY_REQUIRED"});
  await cmd(reviewer,"rule.approve",{id:d.id,termsHash:d.termsHash,confirm:true});
  await expect(cmd(editor,"rule.publish",{id:d.id,termsHash:"changed",confirm:true,effectiveAt:now,publicLocation:"https://example.test/rules"})).rejects.toThrow();
  await cmd(editor,"rule.publish",{id:d.id,termsHash:d.termsHash,confirm:true,effectiveAt:now+60,publicLocation:"https://example.test/rules"});
  expect(await effectiveRule(db.env(),"JUEP",now)).toBeNull();now+=60;expect((await effectiveRule(db.env(),"JUEP",now))!.id).toBe(d.id);
 });
 it("T01/T02 conserves exact formation once and preserves all legacy capital",async()=>{
  await publish("JUEP",juep);const before=await bankComponent(db.env(),now),p=balance("demo-alice-transaction"),k=balance("joese-capital");
  const policy=await effectiveRule(db.env(),"JUEP",now),input={companyId:"ACME",name:"ACME",amountCents:500000,ruleId:policy!.id,termsHash:policy!.terms_hash,consent:true,operationId:"formation_replay"};
  await expect(cmd(alice,"formation.settle",{...input,amountCents:600000})).rejects.toThrow();
  const first=await cmd(alice,"formation.settle",input,"formation_key");expect(await cmd(alice,"formation.settle",input,"formation_key")).toEqual(first);
  expect(balance("demo-alice-transaction")).toBe(p-500000);expect(balance("joese-capital")).toBe(k+100000);expect(balance("company:ACME:operating")).toBe(400000);
  const after=await bankComponent(db.env(),now);expect(after.metrics.globalCurrencyCents).toBe(before.metrics.globalCurrencyCents);expect(after.metrics.marketPostedMoneyCents).toBe(before.metrics.marketPostedMoneyCents-100000);
  expect(row("SELECT COUNT(*) AS n FROM v2_formation_receipts").n).toBe(1);expect((await reconciliation(db.env())).unbalanced_transactions).toBe(0);
 });
 it("T03/T05 pays genuine capital wages after independent review and employee consent, not revenue",async()=>{
  await publish("JUEP",juep);await form();const c0=balance("company:ACME:operating"),b0=balance("demo-bob-transaction");
  const w=await cmd(alice,"work.offer",{companyId:"ACME",employeeId:bob.id,sourceType:"operating_capital",amountCents:20000,startsAt:now,endsAt:now+3600,dueAt:now+7200,description:"A defined deliverable and fixed payment"});
  await cmd(reviewer,"work.approve",{id:w.id,evidence:"Genuine work, fixed budget and no interest conflict"});
  await expect(cmd(alice,"work.accept",{id:w.id,termsHash:w.termsHash,consent:true})).rejects.toThrow();
  await cmd(bob,"work.accept",{id:w.id,termsHash:w.termsHash,consent:true});expect(row("SELECT committed_cents FROM company_spending_balances WHERE company_id='ACME'").committed_cents).toBe(20000);
  await expect(cmd(alice,"work.pay",{id:w.id,evidence:"Not completed"})).rejects.toThrow();now+=3600;
  const paid=await cmd(alice,"work.pay",{id:w.id,evidence:"Delivered and accepted"},"pay_once");await cmd(alice,"work.pay",{id:w.id,evidence:"Delivered and accepted"},"pay_once");
  expect(paid.state).toBe("paid");expect(balance("company:ACME:operating")).toBe(c0-20000);expect(balance("demo-bob-transaction")).toBe(b0+20000);
  const report=await companyReport(db.env(),"ACME",alice.id);expect(report.totalRevenueCents).toBe(0);expect(report.wagesCents).toBe(20000);expect(report.lockedCapitalCents).toBe(100000);
  expect(row("SELECT occurred_at FROM economy_income_events WHERE category='employee_wage'").occurred_at).toBe(now);
 });
 it("T05 rejects new wages that would consume an approved refund commitment",async()=>{
  await publish("JUEP",juep);await form();db.db.prepare("INSERT INTO company_cash_commitments(id,company_id,kind,source_reference,amount_cents,created_at) VALUES('owed','ACME','refund','receipt',390000,?)").run(now);
  const w=await cmd(alice,"work.offer",{companyId:"ACME",employeeId:bob.id,sourceType:"operating_capital",amountCents:20000,startsAt:now,endsAt:now+1,dueAt:now+2,description:"Work budget"});
  await expect(cmd(reviewer,"work.approve",{id:w.id,evidence:"Cash review"})).rejects.toThrow(/cannot fund/);expect(balance("company:ACME:operating")).toBe(400000);
 });
 it("T07/T08 links B2B consent, invoice, operating payment and once-only original-company refund",async()=>{
  await publish("JUEP",juep);await form("BUY",alice);await form("SELL",bob);const b=balance("company:BUY:operating"),s=balance("company:SELL:operating");
  const contract=await cmd(alice,"contract.offer",{buyerCompanyId:"BUY",sellerCompanyId:"SELL",side:"buyer",kind:"one_time",amountCents:30000,title:"Project",terms:"Specified delivery and original-company full refund",startsAt:now,endsAt:now+day,milestones:[]});
  await expect(cmd(bob,"contract.accept",{id:contract.id,side:"seller",termsHash:"stale",consent:true})).rejects.toThrow();
  await cmd(bob,"contract.accept",{id:contract.id,side:"seller",termsHash:contract.termsHash,consent:true});const inv=await cmd(bob,"invoice.issue",{contractId:contract.id,dueAt:now,evidence:"Completed service"});
  await expect(cmd(alice,"invoice.pay",{id:inv.id})).rejects.toThrow();await cmd(alice,"invoice.accept",{id:inv.id,termsHash:contract.termsHash,consent:true});await cmd(alice,"invoice.pay",{id:inv.id});
  expect(balance("company:BUY:operating")).toBe(b-30000);expect(balance("company:SELL:operating")).toBe(s+30000);expect((await companyReport(db.env(),"SELL",bob.id)).totalRevenueCents).toBe(30000);
  await cmd(bob,"invoice.refund",{id:inv.id,reason:"Original service cancelled"});await cmd(bob,"invoice.refund",{id:inv.id,reason:"Original service cancelled"});
  expect(balance("company:BUY:operating")).toBe(b);expect(balance("company:SELL:operating")).toBe(s);expect((await companyReport(db.env(),"SELL",bob.id)).refundsCents).toBe(30000);
 });
 it("T07 recurring company invoices never stack missed outage periods",async()=>{
  await publish("JUEP",juep);await form("BUY",alice);await form("SELL",bob);
  const c=await cmd(alice,"contract.offer",{buyerCompanyId:"BUY",sellerCompanyId:"SELL",side:"buyer",kind:"subscription",intervalDays:1,amountCents:30000,title:"Daily delivery",terms:"Current period only with delivery evidence",startsAt:now,endsAt:now+30*day,milestones:[]});
  await cmd(bob,"contract.accept",{id:c.id,side:"seller",termsHash:c.termsHash,consent:true});now+=8*day;
  const inv=await cmd(bob,"invoice.issue",{contractId:c.id,dueAt:now,evidence:"Current period delivery"});expect(row("SELECT period_key FROM business_invoices WHERE id=?",inv.id).period_key).toBe("8");
  await expect(cmd(bob,"invoice.issue",{contractId:c.id,dueAt:now,evidence:"Duplicate"})).rejects.toThrow();expect(row("SELECT COUNT(*) AS n FROM business_invoices").n).toBe(1);
 });
 it("T09 conserves acquisition consideration, company cash and capital; rejects stale cash",async()=>{
  await publish("JUEP",juep);await form();const r=await effectiveRule(db.env(),"JUEP",now),a=balance("demo-alice-transaction"),b=balance("demo-bob-transaction");
  const terms={companyId:"ACME",ruleId:r!.id,quoteHash:"consented_snapshot",priceCents:300000,operationId:"acq_ledger",snapshot:{operatingCents:400000,lockedCapitalCents:100000,committedCents:0,liabilitiesCents:0,contingentLiabilitiesCents:0},sellers:[{customerId:alice.id,amountCents:300000}]};
  await expect(cmd(bob,"acquisition.settle",{...terms,snapshot:{...terms.snapshot,operatingCents:399999}})).rejects.toMatchObject({code:"ACQUISITION_SNAPSHOT_CHANGED"});
  await cmd(bob,"acquisition.settle",terms,"acq_once");await cmd(bob,"acquisition.settle",terms,"acq_once");expect(balance("demo-bob-transaction")).toBe(b-300000);expect(balance("demo-alice-transaction")).toBe(a+300000);
  expect(balance("company:ACME:operating")).toBe(400000);expect(row("SELECT customer_id FROM economy_company_roles WHERE company_id='ACME'").customer_id).toBe(bob.id);
 });
 it("T16 good-faith reports alone never impose a penalty; notice, full response and independent judge are required",async()=>{
  await lawReady();await cmd(bob,"report.submit",{subject:"Review request",body:"Observed issue",evidence:"Receipt reference"});expect(row("SELECT COUNT(*) AS n FROM financial_restrictions").n).toBe(0);
  const c=await opened();const decision={id:c.id,severity:1,elementsEstablished:true,assetScope:"all_assets",allAssetsConfirmed:true,scopeReasons:"Specific test necessity after independent proportionality review",findings:"Reasoned findings",evidence:"Element evidence"};
  await expect(cmd(judge,"case.decide",decision)).rejects.toThrow();await cmd(alice,"case.acknowledge",{id:c.id});
  await expect(cmd(judge,"case.decide",decision)).rejects.toThrow();now+=3*day;
  await expect(cmd(editor,"case.decide",decision)).rejects.toMatchObject({code:"REVIEWER_CONFLICT"});await cmd(judge,"case.decide",decision);
  expect(row("SELECT COUNT(*) AS n FROM fine_payments").n).toBe(0);expect(row("SELECT COUNT(*) AS n FROM financial_restrictions").n).toBe(0);
 });
 it("T16/T17 stays appealed fines and records the independent reasoned result without collecting",async()=>{
  await lawReady();const {d}=await decided();await expect(cmd(editor,"fine.collect",{id:`${d.id}:fine`})).rejects.toMatchObject({code:"FINE_STAYED"});
  const a=await cmd(alice,"case.appeal",{decisionId:d.id,grounds:"Material counter-evidence"});now+=8*day;
  await expect(cmd(editor,"fine.collect",{id:`${d.id}:fine`})).rejects.toMatchObject({code:"FINE_STAYED"});
  await expect(cmd(judge,"appeal.review",{id:a.id,outcome:"overturn",reasons:"My own decision"})).rejects.toMatchObject({code:"REVIEWER_CONFLICT"});
  await cmd(appeal,"appeal.review",{id:a.id,outcome:"overturn",reasons:"Evidence disproves the required element"});expect(row("SELECT state FROM financial_bill_items WHERE id=?",`${d.id}:fine`).state).toBe("overturned");expect(row("SELECT COUNT(*) AS n FROM fine_payments").n).toBe(0);
 });
 it("T17 partial fines never overdraw and an overturned payment remains an attributed funded refund",async()=>{
  await lawReady();const {d}=await decided(4,"2.03");now+=7*day;await cmd(editor,"case.finalize",{id:d.id});const before=balance("demo-alice-transaction");
  const result=await cmd(editor,"fine.collect",{id:`${d.id}:fine`});expect(result.unpaidCents).toBeGreaterThanOrEqual(0);expect(balance("demo-alice-transaction")).toBeGreaterThanOrEqual(0);
  const paid=before-balance("demo-alice-transaction"),a=await cmd(alice,"case.appeal",{decisionId:d.id,grounds:"Late discovered exculpatory receipt",extensionReason:"Evidence received late"});
  await cmd(appeal,"appeal.review",{id:a.id,outcome:"overturn",reasons:"No violation"});const refund=row("SELECT * FROM fine_refunds");expect(refund.amount_cents).toBe(paid);expect(refund.state).toBe("pending");
  await cmd(editor,"fine.refund",{id:refund.id});await cmd(editor,"fine.refund",{id:refund.id});expect(balance("demo-alice-transaction")).toBe(before);expect(row("SELECT state FROM bank_cash_commitments WHERE source_type='fine_refund'").state).toBe("settled");
 });
 it("T18/T19/T20 caps investigatory holds, prevents case-ID reset, and expires without a cleanup job",async()=>{
  await lawReady();const c=await opened();await cmd(editor,"case.hold",{id:c.id,scope:"cash",amountCents:10000,expiresAt:now+36*3600,reasons:"Exact protective need"});
  await expect(cmd(editor,"case.hold",{id:c.id,scope:"cash",amountCents:10000,expiresAt:now+7*day+1,reasons:"Excess"})).rejects.toThrow();
  await expect(opened("member",alice.id,"2.01",row("SELECT conduct_reference FROM financial_cases WHERE id=?",c.id).conduct_reference)).rejects.toThrow();
  expect((await activeRestrictions({e:db.env(),now},"member",alice.id))).toHaveLength(1);now+=36*3600;expect((await activeRestrictions({e:db.env(),now},"member",alice.id))).toHaveLength(0);
 });
 it("T20 credits the union of actual protective elapsed time once against punitive freezing",async()=>{
  await lawReady();const c=await opened();await cmd(editor,"case.hold",{id:c.id,scope:"all_assets",expiresAt:now+12*3600,reasons:"Protective asset evidence"});await cmd(alice,"case.acknowledge",{id:c.id});now+=3*day;
  const d=await cmd(judge,"case.decide",{id:c.id,severity:1,elementsEstablished:true,assetScope:"all_assets",allAssetsConfirmed:true,scopeReasons:"Specific test necessity after independent proportionality review",findings:"Specific harm and intent",evidence:"Reviewed evidence"});await cmd(alice,"case.acknowledge",{id:c.id,stage:"decision"});now+=7*day;
  await cmd(editor,"case.finalize",{id:d.id});const r=row("SELECT * FROM financial_restrictions WHERE decision_id=?",d.id);expect(r.expires_at-r.starts_at).toBe(24*3600);now+=24*3600;expect((await activeRestrictions({e:db.env(),now},"member",alice.id))).toHaveLength(0);
 });
 it("T21 exposes only party cases, redacts evidence from collection-only staff, and records access",async()=>{
  await lawReady();const c=await opened();await cmd(alice,"case.acknowledge",{id:c.id});now+=3*day;await cmd(judge,"case.decide",{id:c.id,severity:1,elementsEstablished:true,assetScope:"instrument",assetId:"asset_JOE",scopeReasons:"Private scope evidence",findings:"Private findings",evidence:"Confidential testimony"});expect((await memberV2(db.env(),bob)).cases).toHaveLength(0);expect((await memberV2(db.env(),alice)).cases[0].id).toBe(c.id);
  for(const permission of permissions) await cmd(admin,"authority.revoke",{actorId:reviewer.id,permission,evidence:"Scope reduction"});await cmd(admin,"authority.grant",{actorId:reviewer.id,permission:"fine.collect",evidence:"Collection only"});
  const v=await consoleV2(db.env(),reviewer);expect(v.cases[0].evidence_summary).toBeUndefined();expect(v.cases[0].entries).toHaveLength(0);expect(v.cases[0].decisions[0].evidence).toBeUndefined();expect(v.cases[0].decisions[0].scope_json).toBeUndefined();expect(row("SELECT COUNT(*) AS n FROM governance_access_log WHERE actor_id=?",reviewer.id).n).toBeGreaterThan(0);
 });
 it("T22 counts suspended member cash and holds once, and reports unclassified money as unavailable",async()=>{
  const before=await bankComponent(db.env(),now);db.db.prepare("UPDATE bank_customers SET status='frozen' WHERE id=?").run(alice.id);const after=await bankComponent(db.env(),now);
  expect(after.metrics.globalCurrencyCents).toBe(before.metrics.globalCurrencyCents);expect(after.metrics.marketPostedMoneyCents).toBe(before.metrics.marketPostedMoneyCents);expect(after.metrics.memberCount).toBe(1);
  db.db.exec("INSERT INTO bank_accounts(id,account_kind,posted_cents) VALUES('unclassified','internal_clearing',123)");expect((await bankComponent(db.env(),now)).metrics.globalCurrencyCents).toBeNull();
 });
 it("rate scheduling applies once at the due check, records actual time and a health heartbeat",async()=>{
  const before=balance("economy-reserve");const d=await cmd(editor,"rate.schedule",{policyVersion:1,effectiveLocal:"2026-11-16T12:05",deltaPpm:50,explanation:"Reviewed rate change"});
  now=wallToSeconds("2026-11-16T12:04");await runEconomyJobs(db.env(),now);expect(row("SELECT state FROM bank_rate_operations WHERE id=?",d.id).state).toBe("pending");
  now=wallToSeconds("2026-11-16T12:05")+4;await runEconomyJobs(db.env(),now);await runEconomyJobs(db.env(),now+10);expect(row("SELECT actual_effective_at FROM bank_rate_operations WHERE id=?",d.id).actual_effective_at).toBe(now);
  expect(row("SELECT rate_ppm FROM economy_runtime").rate_ppm).toBe(10050);expect(row("SELECT COUNT(*) AS n FROM economy_rate_history").n).toBe(2);expect(row("SELECT completed_at FROM economy_scheduler_health").completed_at).toBeGreaterThan(0);expect(balance("economy-reserve")).toBe(before);
 });
 it("canceling a queued rate cancels dependent operations instead of silently rebasing their terms",async()=>{
  const first=await cmd(editor,"rate.schedule",{policyVersion:1,effectiveLocal:"2026-11-16T12:05",deltaPpm:50,explanation:"First"});const second=await cmd(editor,"rate.schedule",{policyVersion:1,effectiveLocal:"2026-11-16T13:05",deltaPpm:50,explanation:"Dependent"});
  const cancelled=await cmd(editor,"rate.cancel",{id:first.id});expect(cancelled.canceledOperationIds).toEqual(expect.arrayContaining([first.id,second.id]));now+=day;await runEconomyJobs(db.env(),now);expect(row("SELECT rate_ppm FROM economy_runtime").rate_ppm).toBe(10000);
 });
 it("T06 discovers old income weeks after a multi-week outage without falsifying receipt dates",async()=>{
  await cmd(editor,"income.record",{customerId:alice.id,basisComplete:true,category:"realized_stock_gain",reference:"historic_sale",gainCents:160000,occurredAt:now,evidence:{basis:"known"}});
  now+=28*day;await cmd(editor,"income.checkpoint",{completeThrough:now,reference:"historical_exchange_cutoff"});await runEconomyJobs(db.env(),now);
  expect(row("SELECT week_key FROM weekly_tax_assessments WHERE taxable_cents=160000").week_key).toBe("2026-11-16");expect(row("SELECT assessed_cents FROM weekly_tax_assessments WHERE taxable_cents=160000").assessed_cents).toBe(3200);
 });
 it("T11/T12 rejects fiscal spending of opening reserves without received income and approvals",async()=>{
  await publish("JUEP",juep);await form();const proposal=await cmd(editor,"fiscal.propose",{purpose:"procurement",recipientId:"ACME",periodKey:"2026-11",programKey:"procurement_unique",amountCents:10000,evidence:"Genuine project delivery and need"});
  expect((await fiscalCapacity({e:db.env()})).eligibleCents).toBe(0);await expect(cmd(reviewer,"fiscal.approve",{id:proposal.id})).rejects.toMatchObject({code:"FISCAL_FUNDING_REQUIRED"});
  await expect(cmd(editor,"fiscal.approve",{id:proposal.id})).rejects.toMatchObject({code:"REVIEWER_CONFLICT"});
 });
 it("T13 rejects UBI that was not separately made effective",async()=>{
  await publish("JUEP",juep);await expect(cmd(editor,"fiscal.propose",{purpose:"ubi",recipientId:alice.id,periodKey:"2026-11-16",programKey:"ubi_unique",amountCents:20000,evidence:"Needs additional approval"})).rejects.toThrow(/UBI/);
 });
 it("T24 replays funded fixed work across 24 periods without changing total currency or K",async()=>{
  await publish("JUEP",juep);await form();const before=(await bankComponent(db.env(),now)).metrics.globalCurrencyCents,k=balance("joese-capital");
  for(let i=0;i<24;i++){const w=await cmd(alice,"work.offer",{companyId:"ACME",employeeId:bob.id,sourceType:"operating_capital",amountCents:100,startsAt:now,endsAt:now+1,dueAt:now+2,description:`Completed test task ${i}`});await cmd(reviewer,"work.approve",{id:w.id,evidence:"Genuine funded period"});await cmd(bob,"work.accept",{id:w.id,termsHash:w.termsHash,consent:true});now+=7*day;await cmd(alice,"work.pay",{id:w.id,evidence:"Completed at actual receipt time"},`long_pay_${i}`);await cmd(alice,"work.pay",{id:w.id,evidence:"Completed at actual receipt time"},`long_pay_${i}`);expect((await bankComponent(db.env(),now)).metrics.globalCurrencyCents).toBe(before);}
  expect(balance("joese-capital")).toBe(k);expect(row("SELECT COUNT(*) AS n FROM company_work_agreements WHERE state='paid'").n).toBe(24);expect((await reconciliation(db.env())).unbalanced_transactions).toBe(0);
 });
 it("T11/T12 funds procurement from actually received tax once, retains acceptance and refunds the reserve",async()=>{
  await publish("JUEP",juep);await form();
  await cmd(editor,"income.record",{customerId:bob.id,category:"realized_stock_gain",reference:"fiscal_tax_sale",gainCents:160000,basisComplete:true,occurredAt:now});now+=8*day;
  await cmd(editor,"income.checkpoint",{completeThrough:now,reference:"fiscal_cutoff"});const tax=await cmd(editor,"tax.assess",{customerId:bob.id,week:"2026-11-16"});await cmd(editor,"tax.collect",{id:tax.id});
  expect((await fiscalCapacity({e:db.env()})).eligibleCents).toBe(3200);
  const b=await cmd(editor,"fiscal.propose",{purpose:"procurement",recipientId:"ACME",periodKey:"delivery_1",programKey:"funded_procurement",amountCents:2000,evidence:"An actual project delivery with explicit agreed quote"});
  await cmd(reviewer,"fiscal.approve",{id:b.id});expect((await fiscalCapacity({e:db.env()})).eligibleCents).toBe(1200);
  await cmd(judge,"fiscal.pay",{id:b.id,acceptanceEvidence:"Project delivered, inspected and accepted"});
  expect(row("SELECT acceptance_evidence FROM fiscal_budgets WHERE id=?",b.id).acceptance_evidence).toContain("inspected");expect((await companyReport(db.env(),"ACME",alice.id)).totalRevenueCents).toBe(2000);
  await cmd(alice,"fiscal.refund",{id:b.id,reason:"Original project returned"});await cmd(alice,"fiscal.refund",{id:b.id,reason:"Original project returned"});
  expect(balance("company:ACME:operating")).toBe(400000);expect((await fiscalCapacity({e:db.env()})).eligibleCents).toBe(3200);
 });
 it("T13 prefunds all approved UBI weeks, deduplicates entitlement and pays only a due installment",async()=>{
  await publish("JUEP",{...juep,features:{...juep.features,ubi:true},ubiWeeklyCents:100,ubiCommitmentWeeks:2,ubiTaxClassification:"exempt",ubiEligibilityCriteria:"Exactly one reviewed linked test member"});
  db.db.prepare("UPDATE bank_customers SET joe_auth_user_id='linked_alice' WHERE id=?").run(alice.id);await cmd(editor,"member.eligibility",{customerId:alice.id,subject:"linked_alice",evidence:"Unique identity reviewed"});
  await cmd(editor,"income.record",{customerId:bob.id,category:"realized_stock_gain",reference:"ubi_funded_tax",gainCents:160000,basisComplete:true,occurredAt:now});now+=8*day;await cmd(editor,"income.checkpoint",{completeThrough:now,reference:"ubi_cutoff"});const tax=await cmd(editor,"tax.assess",{customerId:bob.id,week:"2026-11-16"});await cmd(editor,"tax.collect",{id:tax.id});
  const b=await cmd(editor,"fiscal.propose",{purpose:"ubi",recipientId:alice.id,periodKey:"2026-11-23",programKey:"ubi_alice_reviewed",amountCents:200,taxClassification:"exempt",evidence:"Two reviewed weekly commitments"});await cmd(reviewer,"fiscal.approve",{id:b.id});
  expect(row("SELECT SUM(amount_cents) AS n FROM bank_cash_commitments WHERE state='active'").n).toBe(200);
  await expect(cmd(editor,"fiscal.propose",{purpose:"ubi",recipientId:alice.id,periodKey:"2026-11-30",programKey:"different_name_same_entitlement",amountCents:200,taxClassification:"exempt",evidence:"Cannot pay a covered week twice"})).rejects.toMatchObject({code:"DUPLICATE_ENTITLEMENT"});
  const before=balance("demo-alice-transaction");
  await cmd(judge,"fiscal.pay",{id:b.id});expect(balance("demo-alice-transaction")).toBe(before+100);expect((await cmd(judge,"fiscal.pay",{id:b.id})).state).toBe("pending");
  now+=7*day;await cmd(judge,"fiscal.pay",{id:b.id});expect(balance("demo-alice-transaction")).toBe(before+200);expect(row("SELECT COUNT(*) AS n FROM fiscal_payment_lines WHERE state='paid'").n).toBe(2);
  expect(row("SELECT SUM(amount_cents) AS n FROM bank_cash_commitments WHERE state='active'").n).toBeNull();
 });
 it("T14 classifies X without moving money, blocks unresolved owners and returns proven system funds once",async()=>{
  await publish("JUEP",juep);
  // A balanced, isolated historical issuer receipt; the source remains distinguishable from a fee.
  db.db.exec("INSERT INTO ledger_transactions(id,transaction_type,business_reference,description,created_at) VALUES('issuer_receipt','exchange_payment','issuer_receipt','Test issuer proceeds',1);INSERT INTO ledger_lines(id,transaction_id,account_id,amount_cents) VALUES('issuer_debit','issuer_receipt','demo-alice-transaction',-1000),('issuer_credit','issuer_receipt','joese-clearing',1000);UPDATE ledger_transactions SET state='posted' WHERE id='issuer_receipt';");
  const total=(await bankComponent(db.env(),now)).metrics.globalCurrencyCents;
  await expect(cmd(editor,"clearing.classify",{ledgerLineId:"issuer_credit",category:"issuer_proceeds",ownerType:"company",ownerId:"does_not_exist",amountCents:1,protectedCents:0,evidence:"An unproven owner cannot be invented"})).rejects.toThrow();
  const a=await cmd(editor,"clearing.classify",{ledgerLineId:"issuer_credit",category:"issuer_proceeds",ownerType:"system",amountCents:700,protectedCents:0,evidence:"Accepted issuer offering terms establish system ownership"});
  const unknown=await cmd(editor,"clearing.classify",{ledgerLineId:"issuer_credit",category:"unknown_ownership",ownerType:"unknown",amountCents:300,protectedCents:300,evidence:"Ownership unresolved"});
  await expect(cmd(editor,"clearing.propose_return",{id:unknown.id,amountCents:100,evidence:"No owner proof"})).rejects.toThrow();expect(balance("joese-clearing")).toBe(1000);
  const r=await cmd(editor,"clearing.propose_return",{id:a.id,amountCents:700,evidence:"Specific funded system return"});await expect(cmd(editor,"clearing.approve_return",{id:r.id})).rejects.toMatchObject({code:"REVIEWER_CONFLICT"});
  await cmd(reviewer,"clearing.approve_return",{id:r.id});await cmd(reviewer,"clearing.approve_return",{id:r.id});expect(balance("joese-clearing")).toBe(300);expect((await bankComponent(db.env(),now)).metrics.globalCurrencyCents).toBe(total);
 });
 it("T17 returns restitution to the proven original victim once and records an overturned transfer as a correction",async()=>{
  await lawReady();const wire=await createWire(db.env(),alice.id,"restitution_wire",bob.id,10000,"Original fictional payment");await resolveWire(db.env(),bob.id,"restitution_accept",(wire as any).data.id,"accept");
  now=Math.max(now,Math.floor(Date.now()/1000)+1);const c=await opened("member",bob.id);await cmd(bob,"case.acknowledge",{id:c.id});now+=3*day;
  const d=await cmd(judge,"case.decide",{id:c.id,severity:1,elementsEstablished:true,assetScope:"all_assets",allAssetsConfirmed:true,scopeReasons:"Specific test necessity after independent proportionality review",findings:"Proven original uncompensated loss",evidence:"Original receipt and all elements"});await cmd(bob,"case.acknowledge",{id:c.id,stage:"decision"});now+=7*day;await cmd(editor,"case.finalize",{id:d.id});
  const line=row("SELECT l.id FROM ledger_lines l JOIN ledger_transactions t ON t.id=l.transaction_id WHERE l.account_id='demo-bob-transaction' AND l.amount_cents=10000 AND t.transaction_type!='demo_opening'");
  const r=await cmd(judge,"restitution.order",{decisionId:d.id,recipientType:"member",recipientId:alice.id,originalLineId:line.id,amountCents:10000,reasons:"Exact proven loss; no previous refund"});const before=balance("demo-alice-transaction");
  await expect(cmd(judge,"restitution.order",{decisionId:d.id,recipientType:"member",recipientId:alice.id,originalLineId:line.id,amountCents:1,reasons:"Duplicate recovery"})).rejects.toThrow();
  // Asset freezing is not silently bypassed; an independent exception authorizes this exact original-party obligation.
  const restriction=row("SELECT id FROM financial_restrictions WHERE decision_id=?",d.id);await cmd(editor,"restriction.exception",{id:restriction.id,sourceReference:r.id,amountCents:10000,expiresAt:now+3600,evidence:"Exact victim restitution, independently supervised"});
  await cmd(editor,"restitution.pay",{id:r.id});await cmd(editor,"restitution.pay",{id:r.id});expect(balance("demo-alice-transaction")).toBe(before+10000);
  const a=await cmd(bob,"case.appeal",{decisionId:d.id,grounds:"Late evidence overturns underlying findings",extensionReason:"Newly available material evidence"});await cmd(appeal,"appeal.review",{id:a.id,outcome:"overturn",reasons:"Material error found"});
  expect(row("SELECT amount_cents FROM restitution_orders WHERE correction_of=?",r.id).amount_cents).toBe(10000);expect(row("SELECT COUNT(*) AS n FROM fine_payments").n).toBe(0);
 });

 it("T03 splits a J$200 capital pool at accepted 60/40 weights into J$120/J$80 without revenue",async()=>{
  await publish("JUEP",juep);await form();
  for(const [id,weight] of [[alice.id,6000],[bob.id,4000]] as const) db.db.prepare("INSERT INTO company_employee_agreements(id,company_id,employee_id,version,allocation_bps,terms_hash,accepted_at,state) VALUES(?,'ACME',?,1,?,'accepted_weights',?,'accepted')").run(`employee_${id}`,id,weight,now);
  const offered=await cmd(alice,"work.pool",{companyId:"ACME",sourceType:"operating_capital",amountCents:20000,startsAt:now,endsAt:now+1,dueAt:now+2,description:"Real joint project with independently approved fixed pool"});
  const offers=db.db.prepare("SELECT * FROM company_work_agreements ORDER BY amount_cents DESC").all() as any[];expect(offers.map((w)=>w.amount_cents)).toEqual([12000,8000]);
  for(const w of offers){await cmd(reviewer,"work.approve",{id:w.id,evidence:"Independent owner-pay and genuine-work budget review"});await cmd(w.employee_id===alice.id?alice:bob,"work.accept",{id:w.id,termsHash:w.terms_hash,consent:true});}
  const a=balance("demo-alice-transaction"),b=balance("demo-bob-transaction");now+=1;for(const w of offers) await cmd(alice,"work.pay",{id:w.id,evidence:"Completed genuine work"});
  expect(balance("demo-alice-transaction")-a).toBe(12000);expect(balance("demo-bob-transaction")-b).toBe(8000);expect(balance("company:ACME:operating")).toBe(380000);expect((await companyReport(db.env(),"ACME",alice.id)).totalRevenueCents).toBe(0);
  expect(offered.offers).toHaveLength(2);
 });

 it("T19/T20 preserves an explicit instrument scope, ignores unrelated holds and credits no late release time",async()=>{
  await lawReady();const c=await opened();const hold=await cmd(editor,"case.hold",{id:c.id,scope:"trading",assetId:"asset_OTHER",expiresAt:now+12*3600,reasons:"Only another instrument is provisionally restricted"});await cmd(alice,"case.acknowledge",{id:c.id});now+=3*day;
  await cmd(editor,"restriction.release",{id:hold.id,evidence:"Administrative cleanup after actual expiry"});
  const input={id:c.id,severity:1,elementsEstablished:true,findings:"Manual findings and proportionality",evidence:"Specific receipt"};await expect(cmd(judge,"case.decide",input)).rejects.toThrow();
  const d=await cmd(judge,"case.decide",{...input,assetScope:"instrument",assetId:"asset_JOE",scopeReasons:"Only the instrument implicated by the findings"});await cmd(alice,"case.acknowledge",{id:c.id,stage:"decision"});now+=7*day;await cmd(editor,"case.finalize",{id:d.id});
  const r=row("SELECT * FROM financial_restrictions WHERE decision_id=?",d.id);expect(r.asset_id).toBe("asset_JOE");expect(r.expires_at-r.starts_at).toBe(36*3600);
 });
 it("T16/T20 extends response time and allows only a favorable independently recorded scope correction",async()=>{
  await lawReady();const c=await opened();await cmd(alice,"case.acknowledge",{id:c.id});const notice=now;
  await cmd(editor,"case.extend_response",{id:c.id,until:now+5*day,reasons:"Additional time for access to material evidence"});now+=3*day;
  const terms={id:c.id,severity:1,elementsEstablished:true,assetScope:"all_assets",allAssetsConfirmed:true,scopeReasons:"Express original broad necessity findings",findings:"Manual reasons",evidence:"Element evidence"};await expect(cmd(judge,"case.decide",terms)).rejects.toThrow();now=notice+5*day;
  const d=await cmd(judge,"case.decide",terms);await cmd(alice,"case.acknowledge",{id:c.id,stage:"decision"});const deadline=now+7*day;
  await cmd(reviewer,"case.narrow_scope",{decisionId:d.id,assetScope:"instrument",assetId:"asset_JOE",reasons:"Favorable review confines the restriction to the relevant instrument"});
  await expect(cmd(reviewer,"case.narrow_scope",{decisionId:d.id,assetScope:"all_assets",reasons:"Cannot expand again"})).rejects.toThrow();now=deadline;await cmd(editor,"case.finalize",{id:d.id});
  const r=row("SELECT * FROM financial_restrictions WHERE decision_id=? AND released_at IS NULL",d.id);expect(r.starts_at).toBe(deadline);expect(r.asset_id).toBe("asset_JOE");expect(JSON.parse(row("SELECT original_scope_json FROM financial_decisions WHERE id=?",d.id).original_scope_json).type).toBe("all_assets");
 });
 it("T24 reconciles a fixed population across formation, issuer receipts, wages, B2B refunds, taxes, procurement and outages",async()=>{
  await publish("JUEP",juep);const total=(await bankComponent(db.env(),now)).metrics.globalCurrencyCents;await form("BUY",alice);await form("SELL",bob);
  const contract=await cmd(alice,"contract.offer",{buyerCompanyId:"BUY",sellerCompanyId:"SELL",side:"buyer",kind:"subscription",intervalDays:7,amountCents:300,title:"Weekly project",terms:"Current delivered period only; original-company full refunds",startsAt:now,endsAt:now+180*day,milestones:[]});await cmd(bob,"contract.accept",{id:contract.id,side:"seller",termsHash:contract.termsHash,consent:true});
  for(let i=0;i<12;i++) {
    const week=calendar(now).weekKey;
    await command(db.env(),alice,`replay_issuer_${i}`,"test_only_issuer_receipt",{},async(c)=>{post(c,"issuer","exchange_issuer_receipt","Isolated issuer-clearing cash leg",[{account:"demo-alice-transaction",amount:-100},{account:"joese-clearing",amount:100}]);return {state:"posted"};},now);
    const inv=await cmd(bob,"invoice.issue",{contractId:contract.id,dueAt:now,evidence:`Actual current-period delivery ${i}`});await cmd(alice,"invoice.accept",{id:inv.id,termsHash:contract.termsHash,consent:true});await cmd(alice,"invoice.pay",{id:inv.id});
    const w=await cmd(alice,"work.offer",{companyId:"BUY",employeeId:bob.id,sourceType:"operating_capital",amountCents:200,startsAt:now,endsAt:now+3600,dueAt:now+7200,description:`Genuine period work ${i}`});await cmd(reviewer,"work.approve",{id:w.id,evidence:"Independent fixed-work review"});await cmd(bob,"work.accept",{id:w.id,termsHash:w.termsHash,consent:true});now+=3600;await cmd(alice,"work.pay",{id:w.id,evidence:"Actually completed and paid now"});
    await cmd(editor,"income.record",{customerId:bob.id,category:"realized_stock_gain",reference:`replay_realized_${i}`,gainCents:160000,basisComplete:true,occurredAt:now,evidence:{basis:"Isolated trusted exchange gain fixture"}});
    now+=7*day;await cmd(editor,"income.checkpoint",{completeThrough:now,reference:`replay_cutoff_${i}`});const tax=await cmd(editor,"tax.assess",{customerId:bob.id,week});await cmd(editor,"tax.collect",{id:tax.id});
    const budget=await cmd(editor,"fiscal.propose",{purpose:"procurement",recipientId:"SELL",periodKey:week,programKey:`replay_procurement_${i}`,amountCents:1000,evidence:"Actual received tax and a genuine accepted project"});await cmd(reviewer,"fiscal.approve",{id:budget.id});await cmd(judge,"fiscal.pay",{id:budget.id,acceptanceEvidence:"Delivery independently accepted"});
    if(i%3===0)await cmd(bob,"invoice.refund",{id:inv.id,reason:"Attributed original-period service refund"});
    if(i%4===0){now+=7*day;await cmd(editor,"income.checkpoint",{completeThrough:now,reference:`replay_outage_cutoff_${i}`});await runEconomyJobs(db.env(),now);}
    expect((await bankComponent(db.env(),now)).metrics.globalCurrencyCents).toBe(total);expect((await reconciliation(db.env())).projection_mismatches).toBe(0);
  }
  expect(balance("joese-capital")).toBe(200000);expect(row("SELECT COUNT(*) AS n FROM fiscal_budgets WHERE state='paid'").n).toBe(12);expect((await reconciliation(db.env())).unbalanced_transactions).toBe(0);
 });

 it("T10 discloses contingent assessments separately and uses only final unpaid fines as company liabilities",async()=>{
  await publish("JUEP",juep);await form();await lawReady();const c=await opened("company","ACME","3.06");await cmd(alice,"case.acknowledge",{id:c.id});now+=3*day;
  const d=await cmd(judge,"case.decide",{id:c.id,severity:1,elementsEstablished:true,findings:"Manual company finding",evidence:"Reliable contract evidence"});
  let report=await companyReport(db.env(),"ACME",alice.id);expect(report.liabilitiesCents).toBe(0);expect(report.contingentLiabilitiesCents).toBe(10000);
  await cmd(alice,"case.acknowledge",{id:c.id,stage:"decision"});now+=7*day;await cmd(editor,"case.finalize",{id:d.id});
  report=await companyReport(db.env(),"ACME",alice.id);expect(report.liabilitiesCents).toBe(10000);expect(report.contingentLiabilitiesCents).toBe(0);
  await cmd(alice,"case.appeal",{decisionId:d.id,grounds:"New evidence",extensionReason:"Late receipt discovered"});report=await companyReport(db.env(),"ACME",alice.id);expect(report.liabilitiesCents).toBe(0);expect(report.contingentLiabilitiesCents).toBe(10000);
 });

});
