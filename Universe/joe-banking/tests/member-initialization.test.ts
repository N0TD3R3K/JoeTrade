import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { TestD1 } from "./database";
import { ensureJoeAuthMember } from "../src/membership";
import { economyCommand, economyStatus } from "../src/economy/routes";
import { bankComponent } from "../src/economy/circulation";
import { createWire, resolveWire, reconciliation } from "../src/banking";
import type { Customer } from "../src/env";
import { newYorkWall } from "../../shared/economy/runtime";
import { companyPaymentAuthority } from "../src/economy/restrictions";
import type { Context } from "../src/economy/core";

describe("Console member initialization", () => {
  let db: TestD1, staff: Customer, counter: number;
  const now = Math.floor(Date.now()/1000);
  const cmd = (actor: Customer, action: string, input: Record<string, unknown> = {}, key?: string) =>
    economyCommand(db.env(),actor,key ?? `initialize_test_${++counter}`,action,input,now) as Promise<any>;
  const balance = (id:string) => db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id=?").get(id)?.posted_cents;
  beforeEach(async () => {
    db=new TestD1();counter=0;
    db.db.exec("INSERT INTO bank_customers(id,joe_auth_user_id,display_name,username,email,role) VALUES('staff','verified-staff-subject','Staff','staff','staff@example.test','administrator')");
    staff=await ensureJoeAuthMember(db.env(),{sub:"verified-staff-subject",email:"staff@example.test",email_verified:true});
    const draft=await cmd(staff,"policy.draft",{rules:{designVersion:"economy-v2",initialRatePpm:10000,lendingBudgetCents:0,redistributionBudgetCents:0,openingGrantsEnabled:false,loans:[]}});
    await cmd(staff,"policy.approve",{id:draft.id});await cmd(staff,"reserve.initialize");
  });
  afterEach(() => db.db.close());
  async function member(sub="verified-new-member") {return ensureJoeAuthMember(db.env(),{sub,email:`${sub}@example.test`,email_verified:true});}
  async function enable() {const s=await economyStatus(db.env(),staff);await cmd(staff,"policy.opening-grants.enable",{policyVersion:s.policy!.version});}

  it("requires policy approval, then issues exactly J$10,000 once without reducing reserves",async()=>{
    const user=await member();
    expect((await economyStatus(db.env(),staff)).openingMembers).toContainEqual({id:user.id,name:"Joe member",state:"ready"});
    await expect(cmd(staff,"member.initialize",{customerId:user.id})).rejects.toThrow("disabled");
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM economy_member_eligibility").get()?.n).toBe(0);
    await enable();
    const initial=(await bankComponent(db.env(),now)).metrics.globalCurrencyCents;
    const input={customerId:user.id,amountCents:999999999};
    const first=await cmd(staff,"member.initialize",input,"grant_request_once");
    expect(await cmd(staff,"member.initialize",input,"grant_request_once")).toEqual(first);
    expect((await cmd(staff,"member.initialize",input)).status).toBe("already_initialized");
    expect(balance(`${user.id}-transaction`)).toBe(1000000);
    expect(balance("economy-reserve")).toBe(10000000);
    expect((await bankComponent(db.env(),now)).metrics.globalCurrencyCents).toBe(Number(initial)+1000000);
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM economy_grants").get()?.n).toBe(1);
    expect((await economyStatus(db.env(),staff)).openingMembers).toContainEqual({id:user.id,name:"Joe member",state:"initialized"});
    expect(await reconciliation(db.env())).toEqual({unbalanced_transactions:0,projection_mismatches:0,negative_available_accounts:0});
  });
  it("does not duplicate an opening balance under competing requests",async()=>{
    await enable(); const user=await member();
    const attempts=await Promise.allSettled([cmd(staff,"member.initialize",{customerId:user.id}),cmd(staff,"member.initialize",{customerId:user.id})]);
    expect(attempts.some(a=>a.status==="fulfilled")).toBe(true);
    expect(balance(`${user.id}-transaction`)).toBe(1000000);
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM economy_grants WHERE customer_id=?").get(user.id)?.n).toBe(1);
  });
  it("preserves staff privileges, includes staff money in member totals and allows personal transfers",async()=>{
    await enable();await cmd(staff,"member.initialize",{customerId:staff.id});
    const wire=await createWire(db.env(),staff.id,"staff_wire_request","demo-bob",1234,"Staff personal transfer");
    await resolveWire(db.env(),"demo-bob","staff_wire_accept",String(wire.data.id),"accept");
    expect(balance("staff-transaction")).toBe(998766);
    expect(db.db.prepare("SELECT role FROM bank_customers WHERE id='staff'").get()?.role).toBe("administrator");
    expect((await bankComponent(db.env(),now)).monetaryBuckets.P).toBe(3000000);
  });
  it("requires review for legacy or already funded accounts and denies ordinary members staff commands",async()=>{
    await enable();const user=await member();
    await expect(cmd(user,"member.initialize",{customerId:user.id})).rejects.toMatchObject({code:"OPERATOR_REQUIRED"});
    await expect(cmd(staff,"member.initialize",{customerId:"demo-alice"})).rejects.toThrow("JoeAuth");
    db.db.exec("UPDATE bank_customers SET joe_auth_user_id='legacy-alice' WHERE id='demo-alice'");
    await expect(cmd(staff,"member.initialize",{customerId:"demo-alice"})).rejects.toThrow("reconciliation");
    expect(balance("demo-alice-transaction")).toBe(1000000);
    db.db.prepare("UPDATE bank_customers SET status='suspended' WHERE id=?").run(user.id);
    await expect(cmd(staff,"member.initialize",{customerId:user.id})).rejects.toThrow("unavailable");
  });
  it("enables only opening grants and checks for a stale policy version",async()=>{
    const before=await economyStatus(db.env(),staff);await enable();
    const after=await economyStatus(db.env(),staff);
    expect(after.policy!.rules).toEqual({...before.policy!.rules,openingGrantsEnabled:true});
    expect(after.rateVersion).toBe(before.rateVersion);expect(after.ratePpm).toBe(10000);
    await expect(cmd(staff,"policy.opening-grants.enable",{policyVersion:before.policy!.version})).rejects.toThrow("changed");
  });
  it("keeps a scheduled rate change attached to its approved policy",async()=>{
    const before=await economyStatus(db.env(),staff);
    await cmd(staff,"rate.schedule",{policyVersion:before.policy!.version,effectiveLocal:newYorkWall(now+3600),deltaPpm:-50,explanation:"A scheduled fictional-market adjustment",reasonCategory:"normal_fluctuation"});
    await expect(enable()).rejects.toThrow("pending interest-rate");
    const after=await economyStatus(db.env(),staff);
    expect(after.policy!.id).toBe(before.policy!.id);expect(after.rateOperations[0].state).toBe("pending");
  });
  it("lets staff act as representatives of their own company without granting access to another company",async()=>{
    db.db.exec("INSERT INTO economy_companies(id,exchange_asset_id) VALUES('own-company','own-asset'),('other-company','other-asset'); INSERT INTO economy_company_roles(company_id,customer_id,role) VALUES('own-company','staff','manager')");
    const context:Context={e:db.env(),actor:staff,id:"own_company_payment",now,state:{revision:0,active_policy_id:null,rate_ppm:10000,rate_version:1,rate_checkpoint:now},sql:[]};
    await expect(companyPaymentAuthority(context,"own-company","own-invoice")).resolves.toBeUndefined();
    await expect(companyPaymentAuthority(context,"other-company","other-invoice")).rejects.toThrow();
  });
});
