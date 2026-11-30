import { describe,it,expect } from "vitest";
import { TestD1 } from "./database";
import { ensureJoeAuthMember } from "../src/membership";
import { createSession } from "../src/auth";
import worker from "../src/index";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
const identity={sub:"new-verified-joeauth-user",name:"New Joe",email:"new-member@example.test",email_verified:true};
describe("Automatic JoeAuth membership",()=>{
 it("upgrades existing staff accounts without changing any old balances or giving system operators personal accounts",()=>{
  const db=new DatabaseSync(":memory:");try {
   const dir=new URL("../database/migrations/",import.meta.url);
   for (const file of readdirSync(dir).filter(f=>f.endsWith(".sql")&&parseInt(f)<10).sort()) db.exec(readFileSync(new URL(file,dir),"utf8"));
   db.exec(readFileSync(new URL("../database/seed/local-demo.sql",import.meta.url),"utf8"));
   db.exec("INSERT INTO bank_customers(id,joe_auth_user_id,display_name,username,email,role) VALUES('human','verified-human','Human','human','human@example.test','administrator'),('system',NULL,'System','system','system@example.test','operator')");
   const before=db.prepare("SELECT * FROM bank_accounts ORDER BY id").all();
   db.exec(readFileSync(new URL("0010_staff_personal_membership.sql",dir),"utf8"));
   expect(db.prepare("SELECT * FROM bank_accounts WHERE customer_id IS NULL OR customer_id NOT IN ('human','system') ORDER BY id").all()).toEqual(before);
   expect(db.prepare("SELECT COUNT(*) AS n,SUM(posted_cents) AS cash FROM bank_accounts WHERE customer_id='human'").get()).toMatchObject({n:2,cash:0});
   expect(db.prepare("SELECT COUNT(*) AS n FROM bank_accounts WHERE customer_id='system'").get()?.n).toBe(0);
   expect(db.prepare("SELECT COUNT(*) AS n FROM ledger_transactions").get()?.n).toBe(2);
  }finally {db.close();}
 });
 it.each(["operator", "administrator"])("repairs existing %s personal accounts and reuses an existing session without changing staff authority",async(role)=>{
  const db=new TestD1();try {
   db.db.prepare("INSERT INTO bank_customers(id,joe_auth_user_id,display_name,username,email,role) VALUES('staff',?,'Staff','staff',?,?)").run(identity.sub,identity.email,role);
   const cookie=await createSession(db.env(),"staff","joeauth");
   const response=await worker.fetch(new Request("http://127.0.0.1:4180/v1/me/summary",{headers:{cookie:cookie.split(";")[0]}}),db.env());
   expect(response.status).toBe(200);
   const linked=await ensureJoeAuthMember(db.env(),identity);
   expect(linked.role).toBe(role);
   expect(db.db.prepare("SELECT COUNT(*) AS n,SUM(posted_cents) AS cash FROM bank_accounts WHERE customer_id='staff'").get()).toMatchObject({n:2,cash:0});
   expect(db.db.prepare("SELECT COUNT(*) AS n FROM ledger_transactions").get()?.n).toBe(2);
  } finally { db.db.close(); }
 });
 it("creates member-only zero-balance accounts, reuses them and never issues money",async()=>{
  const db=new TestD1();try{
   const first=await ensureJoeAuthMember(db.env(),{...identity,role:"administrator"} as typeof identity);
   expect(first.role).toBe("member");expect(first.status).toBe("active");
   expect((await ensureJoeAuthMember(db.env(),identity)).id).toBe(first.id);
   expect(db.db.prepare("SELECT COUNT(*) AS n,SUM(posted_cents) AS cash FROM bank_accounts WHERE customer_id=?").get(first.id)).toMatchObject({n:2,cash:0});
   expect(db.db.prepare("SELECT COUNT(*) AS n FROM ledger_transactions").get()?.n).toBe(2);
  }finally{db.db.close();}
 });
 it("handles concurrent first sign-ins without duplicate memberships or accounts",async()=>{
  const db=new TestD1();try{const members=await Promise.all([ensureJoeAuthMember(db.env(),identity),ensureJoeAuthMember(db.env(),identity)]);expect(members[0].id).toBe(members[1].id);expect(db.db.prepare("SELECT COUNT(*) AS n FROM bank_customers WHERE joe_auth_user_id=?").get(identity.sub)?.n).toBe(1);}finally{db.db.close();}
 });
 it("never takes over an existing account using a matching email",async()=>{
  const db=new TestD1();try{await expect(ensureJoeAuthMember(db.env(),{...identity,email:"alice@example.test"})).rejects.toMatchObject({code:"IDENTITY_LINK_REQUIRED"});expect(db.db.prepare("SELECT joe_auth_user_id FROM bank_customers WHERE id='demo-alice'").get()?.joe_auth_user_id).toBeNull();}finally{db.db.close();}
 });
 it("preserves existing restrictions and rejects unverified identities",async()=>{
  const db=new TestD1();try{
   await expect(ensureJoeAuthMember(db.env(),{...identity,email_verified:false})).rejects.toMatchObject({code:"INVALID_IDENTITY"});
   const first=await ensureJoeAuthMember(db.env(),identity);db.db.prepare("UPDATE bank_customers SET status='suspended' WHERE id=?").run(first.id);
   await expect(ensureJoeAuthMember(db.env(),identity)).rejects.toMatchObject({code:"ACCOUNT_UNAVAILABLE"});
  }finally{db.db.close();}
 });
});
