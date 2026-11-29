import { describe,it,expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync,readdirSync } from "node:fs";
import { TestD1 } from "./database";
import { bankComponent } from "../src/economy/circulation";
describe("Fresh production beta initialization",()=>{
 it("initializes only the owner-requested reserve and 1.000% rate, with no demo members, loans, grants or effective law",async()=>{
  const db=new TestD1();db.db.close();db.db=new DatabaseSync(":memory:");
  try{
   const dir=new URL("../database/migrations/",import.meta.url);for(const file of readdirSync(dir).filter(f=>f.endsWith(".sql")).sort())db.db.exec(readFileSync(new URL(file,dir),"utf8"));
   const seed=readFileSync(new URL("../database/seed/beta-initial.sql",import.meta.url),"utf8");db.db.exec(seed);
   expect(db.db.prepare("SELECT rate_ppm,rate_version FROM economy_runtime").get()).toMatchObject({rate_ppm:10000,rate_version:1});
   expect((await bankComponent(db.env(),Math.floor(Date.now()/1000))).metrics.globalCurrencyCents).toBe(10000000);
   for(const table of ["economy_companies","private_company_profiles","economy_grants","direct_payments","bank_loan_contracts","rule_versions"])expect(db.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n).toBe(0);
   expect(db.db.prepare("SELECT COUNT(*) AS n FROM bank_customers WHERE status='active'").get()?.n).toBe(0);
   expect(()=>db.db.exec(seed)).toThrow();expect(db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='economy-reserve'").get()?.posted_cents).toBe(10000000);
  }finally{db.db.close();}
 });
 it("refuses to initialize an existing member ledger instead of overwriting it",()=>{
  const db=new TestD1();try{const before=db.db.prepare("SELECT COUNT(*) AS n FROM ledger_transactions").get()?.n;expect(()=>db.db.exec(readFileSync(new URL("../database/seed/beta-initial.sql",import.meta.url),"utf8"))).toThrow();expect(db.db.prepare("SELECT COUNT(*) AS n FROM ledger_transactions").get()?.n).toBe(before);}finally{db.db.close();}
 });
});
