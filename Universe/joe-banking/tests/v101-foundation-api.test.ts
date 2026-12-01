import { describe,it,expect } from "vitest";
import { readFileSync,readdirSync } from "node:fs";
import { TestD1 } from "./database";
import worker from "../src/index";
import { createSession } from "../src/auth";
import { V101_POLICY } from "../../shared/releases/v101";

function person(db:TestD1,id:string,role="member") {
  db.db.prepare("INSERT INTO bank_customers(id,joe_auth_user_id,display_name,username,email,role,status) VALUES(?,?,?,?,?,?,'active')").run(id,`subject-${id}`,id,id,`${id}@example.test`,role);
  for(const kind of ["transaction","flexible_deposit"])db.db.prepare("INSERT INTO bank_accounts(id,customer_id,account_kind) VALUES(?,?,?)").run(`${id}-${kind}`,id,kind);
}
async function login(db:TestD1,id:string) {
  const setCookie=await createSession(db.env(),id,"demo"),cookie=setCookie.split(";")[0];
  const response=await worker.fetch(new Request("http://127.0.0.1:4180/v1/auth/session",{headers:{cookie}}),db.env());
  const json=await response.json() as {data:{csrf_token:string}};
  return {cookie,csrf:json.data.csrf_token};
}
async function call(db:TestD1,actor:{cookie:string;csrf:string},path:string,method="GET",body?:unknown,csrf=true) {
  const r=await worker.fetch(new Request(`http://127.0.0.1:4180/v1${path}`,{method,headers:{cookie:actor.cookie,origin:"http://127.0.0.1:4180","content-type":"application/json",...(csrf?{"x-csrf-token":actor.csrf}:{})},body:body===undefined?undefined:JSON.stringify(body)}),db.env());
  return {status:r.status,...await r.json() as {data?:any;error?:{code:string;message:string}}};
}
function journal(db:TestD1,id:string,account:string,amount:number,type="opening_grant") {
  db.db.prepare("INSERT INTO ledger_transactions(id,transaction_type,business_reference,description) VALUES(?,?,?,?)").run(id,type,id,"Isolated schema fixture");
  db.db.prepare("INSERT INTO ledger_lines(id,transaction_id,account_id,amount_cents) VALUES(?,?,?,?)").run(`${id}-out`,id,"economy-issuance",-amount);
  db.db.prepare("INSERT INTO ledger_lines(id,transaction_id,account_id,amount_cents) VALUES(?,?,?,?)").run(`${id}-in`,id,account,amount);
  db.db.prepare("UPDATE ledger_transactions SET state='posted' WHERE id=?").run(id);
}
describe("1.0.1-beta unseeded Banking migration and native API",()=>{
  it("upgrades a populated pre-0011 schema without issuing or modifying money",()=>{
    const db=new TestD1(false,false);try{
      const dir=new URL("../database/migrations/",import.meta.url);
      for(const f of readdirSync(dir).filter(f=>f.endsWith('.sql')&&parseInt(f)>=3&&parseInt(f)<11).sort())db.db.exec(readFileSync(new URL(f,dir),"utf8"));
      person(db,"fixture-owner","administrator");
      db.db.exec("INSERT INTO bank_accounts(id,account_kind) VALUES('economy-issuance','internal_clearing')");
      journal(db,"legacy-cash","fixture-owner-transaction",123456);
      const accounts=db.db.prepare("SELECT * FROM bank_accounts ORDER BY id").all(),ledger=db.db.prepare("SELECT * FROM ledger_transactions ORDER BY id").all();
      db.db.exec(readFileSync(new URL("0011_v101_foundations.sql",dir),"utf8"));
      expect(db.db.prepare("SELECT * FROM bank_accounts ORDER BY id").all()).toEqual(accounts);
      expect(db.db.prepare("SELECT * FROM ledger_transactions ORDER BY id").all()).toEqual(ledger);
      for(const table of ["bank_reserve_capital_events","bank_release_policies","bank_credit_contracts","bank_savings_contracts","bank_contacts"])expect(db.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n).toBe(0);
    }finally{db.db.close();}
  });
  it("requires capital proof, a sequential capital basis and one immutable global target",()=>{
    const db=new TestD1(true,false);try{
      person(db,"fixture-staff","administrator");
      db.db.exec("INSERT INTO bank_accounts(id,account_kind) VALUES('economy-issuance','internal_clearing'),('economy-reserve','internal_clearing')");
      db.db.prepare("INSERT INTO economy_policy_versions(id,version,state,rules_json,approved_by,approved_at) VALUES('legacy-policy',1,'approved','{}','fixture-staff',1)").run();
      journal(db,"legacy-reserve","economy-reserve",10000000,"economy_reserve_initialization");
      db.db.exec("INSERT INTO bank_reserve_initializations(singleton,initial_cents,policy_id,ledger_transaction_id) VALUES(1,10000000,'legacy-policy','legacy-reserve')");
      db.db.prepare("INSERT INTO bank_release_policies(id,release_version,version,state,rules_json,approved_by,approved_at) VALUES('new-policy','1.0.1-beta',1,'approved',?,'fixture-staff',1)").run(JSON.stringify(V101_POLICY));
      const record=db.db.prepare("INSERT INTO bank_reserve_capital_events(id,operation_key,policy_id,prior_capital_cents,amount_cents,target_capital_cents,ledger_id) VALUES(?,?,'new-policy',10000000,40000000,50000000,?)");
      expect(()=>record.run("bad","bad-capital","legacy-reserve")).toThrow("CAPITAL_PROOF_REQUIRED");
      journal(db,"capital-increase","economy-reserve",40000000,"economy_reserve_capital_increase");
      record.run("increase","upgrade-v101","capital-increase");
      expect(()=>record.run("duplicate","another-key","capital-increase")).toThrow();
      expect(()=>db.db.exec("UPDATE bank_reserve_capital_events SET amount_cents=1")).toThrow("IMMUTABLE");
      expect(()=>db.db.exec("DELETE FROM bank_reserve_capital_events")).toThrow("IMMUTABLE");
      expect(db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='economy-reserve'").get()?.posted_cents).toBe(50000000);
    }finally{db.db.close();}
  });
  it("makes released commitments irreversible and enforces the company/member borrower split",()=>{
    const db=new TestD1(true,false);try{
      person(db,"fixture-owner");
      db.db.exec("INSERT INTO bank_release_policies(id,release_version,version,rules_json) VALUES('draft','1.0.1-beta',1,'{}'); INSERT INTO bank_program_commitments(id,policy_id,kind,source_reference,original_cents,remaining_cents,state) VALUES('commit','draft','company_offer','offer-ref',1000,1000,'reserved')");
      db.db.exec("UPDATE bank_program_commitments SET state='released',remaining_cents=0 WHERE id='commit'");
      expect(()=>db.db.exec("UPDATE bank_program_commitments SET state='reserved',remaining_cents=1000 WHERE id='commit'")).toThrow("COMMITMENT_CONFLICT");
      expect(()=>db.db.exec("DELETE FROM bank_program_commitments")).toThrow("IMMUTABLE");
      expect(()=>db.db.exec("INSERT INTO bank_credit_applications(id,borrower_kind,customer_id,requested_by,principal_cents,term_weeks,purpose,state) VALUES('app','company','fixture-owner','fixture-owner',100000,2,'Service work','submitted')")).toThrow();
    }finally{db.db.close();}
  });
  it("serves private saved recipients to a staff member without moving money",async()=>{
    const db=new TestD1(true,false);try{
      expect(db.db.prepare("SELECT COUNT(*) AS n FROM bank_customers").get()?.n).toBe(0);
      person(db,"fixture-owner","administrator");person(db,"fixture-peer");person(db,"fixture-other");
      const owner=await login(db,"fixture-owner"),other=await login(db,"fixture-other");
      const saved=await call(db,owner,"/contacts","POST",{recipientType:"member",recipientId:"fixture-peer",nickname:"Project peer"});
      expect(saved.status).toBe(201);
      expect((await call(db,owner,"/contacts","POST",{recipientType:"member",recipientId:"fixture-peer"})).status).toBe(200);
      expect((await call(db,other,"/contacts")).data.items).toHaveLength(0);
      expect((await call(db,other,`/contacts/${saved.data.id}`,"PATCH",{nickname:"Takeover"})).status).toBe(404);
      expect((await call(db,owner,`/contacts/${saved.data.id}`,"PATCH",{nickname:"Updated"},false)).status).toBe(403);
      expect((await call(db,owner,`/contacts/${saved.data.id}`,"PATCH",{recipientId:"fixture-other"})).error?.code).toBe("CONTACT_IDENTITY_IMMUTABLE");
      expect((await call(db,owner,`/contacts/${saved.data.id}`,"PATCH",{nickname:"Updated"})).status).toBe(200);
      db.db.exec("UPDATE bank_customers SET display_name='Renamed peer',status='closed' WHERE id='fixture-peer'");
      expect((await call(db,owner,"/contacts")).data.items[0]).toMatchObject({name:"Renamed peer",active:false,nickname:"Updated"});
      expect((await call(db,owner,`/contacts/${saved.data.id}`,"DELETE")).status).toBe(200);
      expect(db.db.prepare("SELECT COUNT(*) AS n FROM ledger_transactions").get()?.n).toBe(0);
      expect(db.db.prepare("SELECT SUM(posted_cents) AS total FROM bank_accounts").get()?.total).toBe(0);
    }finally{db.db.close();}
  });
  it("validates recipient type, identity and nickname rather than trusting display text",async()=>{
    const db=new TestD1(true,false);try{
      person(db,"fixture-owner");const owner=await login(db,"fixture-owner");
      expect((await call(db,owner,"/contacts","POST",{recipientType:"member",recipientId:"fixture-owner"})).status).toBe(409);
      expect((await call(db,owner,"/contacts","POST",{recipientType:"company",recipientId:"1"})).status).toBe(409);
      expect((await call(db,owner,"/contacts","POST",{recipientType:"bank",recipientId:"1",nickname:"bad\u0000label"})).status).toBe(400);
      expect((await call(db,owner,"/contacts","POST",{recipientType:"bank",recipientId:"1"})).status).toBe(201);
      expect((await call(db,owner,"/contacts")).data.items[0]).toMatchObject({recipientType:"bank",accountNumber:"JBB-0000000001",active:true});
    }finally{db.db.close();}
  });
  it("finds current company handles and routing numbers without interpreting wildcards",async()=>{
    const db=new TestD1(true,false);try{
      person(db,"fixture-owner");const owner=await login(db,"fixture-owner");
      db.db.exec("INSERT INTO economy_companies(id,exchange_asset_id,state,display_name) VALUES('fixture-company','fixture-private-asset','active','Fixture Workshop'); INSERT INTO private_company_profiles(company_id,owner_id,handle,description,created_at) VALUES('fixture-company','fixture-owner','fixture-workshop','Public service description',1)");
      const lookup=(query:string)=>call(db,owner,`/economy/receiving/lookup?query=${encodeURIComponent(query)}`);
      const exact=await lookup("@FIXTURE-WORKSHOP");expect(exact.status).toBe(200);
      expect(exact.data).toHaveLength(1);expect(exact.data[0].handle).toBe("fixture-workshop");
      expect((await lookup("@fixture-wo")).data).toHaveLength(1);
      expect((await lookup(exact.data[0].accountNumber)).data[0].id).toBe(exact.data[0].id);
      expect((await lookup(exact.data[0].accountNumber.replace("JBC","JBB"))).data).toHaveLength(0);
      expect((await lookup("%_")).data).toHaveLength(0);
      expect((await lookup("JBB0000000001")).data[0].kind).toBe("bank");
    }finally{db.db.close();}
  });
  it("prevents overlapping or unproved savings interest postings",()=>{
    const db=new TestD1(true,false);try{
      person(db,"fixture-owner");
      db.db.exec("INSERT INTO bank_release_policies(id,release_version,version,rules_json) VALUES('draft','1.0.1-beta',1,'{}'); INSERT INTO bank_program_commitments(id,policy_id,kind,source_reference,original_cents,remaining_cents,state) VALUES('interest','draft','deposit_interest','savings-funding',1000,1000,'reserved')");
      db.db.exec("INSERT INTO bank_savings_contracts(id,customer_id,policy_id,kind,state,account_id,principal_cents,terms_json,terms_hash,accepted_at,checkpoint_at,commitment_id) VALUES('savings','fixture-owner','draft','demand','active','fixture-owner-flexible_deposit',10000,'{}','fixture-terms',1000,1000,'interest')");
      const interval=db.db.prepare("INSERT INTO bank_savings_accruals(id,contract_id,from_at,to_at,rate_version,earned_cents,remainder_units,ledger_id) VALUES(?,'savings',?,?,1,?,0,?)");
      interval.run("first",1000,1100,0,null);
      interval.run("second",1100,1200,0,null);
      expect(()=>interval.run("overlap",1099,1201,0,null)).toThrow("ACCRUAL_INTERVAL_OVERLAP");
      expect(()=>interval.run("unproved",1200,1300,1,null)).toThrow();
      db.db.exec("INSERT INTO bank_accounts(id,account_kind) VALUES('economy-issuance','internal_clearing'),('economy-reserve','internal_clearing')");
      journal(db,"interest-funding","economy-reserve",1000);
      journal(db,"unrelated-credit","fixture-owner-flexible_deposit",1);
      expect(()=>interval.run("wrong-funding",1200,1300,1,"unrelated-credit")).toThrow("ACCRUAL_POSTED_PROOF_REQUIRED");
      db.db.exec("UPDATE bank_program_commitments SET remaining_cents=999 WHERE id='interest'; INSERT INTO ledger_transactions(id,transaction_type,business_reference,description) VALUES('interest-proof','flexible_interest','interest-proof','Isolated funded interest'); INSERT INTO ledger_lines(id,transaction_id,account_id,amount_cents) VALUES('interest-out','interest-proof','economy-reserve',-1),('interest-in','interest-proof','fixture-owner-flexible_deposit',1); UPDATE ledger_transactions SET state='posted' WHERE id='interest-proof'");
      interval.run("funded",1200,1300,1,"interest-proof");
      expect(()=>db.db.exec("UPDATE bank_savings_accruals SET to_at=1500 WHERE id='first'")).toThrow("ACCRUAL_IMMUTABLE");
    }finally{db.db.close();}
  });
  it("documents native contacts accurately without promising proposed app-spending endpoints",async()=>{
    const db=new TestD1(true,false);try{
      const result=await call(db,{cookie:"",csrf:""},"/openapi.json");
      expect(result.data.info.version).toBe("1.0.1-beta");
      expect(result.data.paths["/contacts/{id}"].patch.requestBody.content["application/json"].schema.additionalProperties).toBe(false);
      expect(result.data.paths["/contacts"].post.parameters.map((p:any)=>p.name)).toEqual(["X-CSRF-Token"]);
      expect(result.data.components.securitySchemes.bankingSession.name).toBe("__Host-joebank_session");
      expect(result.data.paths["/v2/company-transfers"]).toBeUndefined();
    }finally{db.db.close();}
  });
  it("publishes installed program capabilities without activating policy or issuing capital",async()=>{
    const db=new TestD1(true,false);try{
      const response=await worker.fetch(new Request("http://127.0.0.1:4180/v1/capabilities"),db.env());
      expect((await response.json() as any).data).toMatchObject({targetVersion:"1.0.1-beta",contacts:true,minuteMatching:false,reserveCapitalCommand:true,companyLoans:true,programsActive:false});
      expect(db.db.prepare("SELECT COUNT(*) AS n FROM bank_customers").get()?.n).toBe(0);
      expect(db.db.prepare("SELECT COUNT(*) AS n FROM bank_reserve_capital_events").get()?.n).toBe(0);
    }finally{db.db.close();}
  });
});
