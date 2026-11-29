import { describe,it,expect } from "vitest";
import { TestD1 } from "./database";
import { ensureJoeAuthMember } from "../src/membership";
const identity={sub:"new-verified-joeauth-user",name:"New Joe",email:"new-member@example.test",email_verified:true};
describe("Automatic JoeAuth membership",()=>{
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
