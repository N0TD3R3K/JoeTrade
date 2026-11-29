import { beforeEach,afterEach,describe,it,expect,vi } from "vitest";
import { generateKeyPair,exportJWK,SignJWT } from "jose";
import { TestD1 } from "./database";
import worker from "../src/index";
import { economyCommand } from "../src/economy/routes";
import { previewDirectPayment,receivingCompanyView } from "../src/economy/receiving";
import { safeReturnPath } from "../src/auth";
import type { Customer,Env } from "../src/env";
describe("JoeAuth delegated Banking API",()=>{
 let db:TestD1,e:Env,alice:Customer,bob:Customer,privateKey:CryptoKey,receiver:number,active:boolean,outage:boolean,seq:number;
 const claims=new Map<string,Record<string,unknown>>();
 const cmd=(action:string,input:Record<string,unknown>,actor=alice)=>economyCommand(e,actor,`delegation_test_${++seq}`,action,input) as Promise<any>;
 const scopes="bank:balance:read bank:receipts:read bank:payments:request";
 async function token(extra:Record<string,unknown>={},typ="delegated+jwt"){
  const payload={iss:e.JOEAUTH_ISSUER,sub:"joeauth-alice",aud:e.JOEAUTH_APP_SLUG,target_client_id:e.JOEAUTH_CLIENT_ID,act:{sub:"example-service",client_id:"ja_source"},scope:scopes,token_type:"delegated",iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+600,jti:crypto.randomUUID(),...extra};
  const value=await new SignJWT(payload).setProtectedHeader({alg:"EdDSA",kid:"delegation-key",typ}).sign(privateKey);claims.set(value,payload);return value;
 }
 const call=(access:string,path:string,body?:unknown,key="delegated_request_once",extra:Record<string,string>={})=>worker.fetch(new Request(`${e.APP_ORIGIN}/v1/delegated/${path}`,{method:body?"POST":"GET",headers:{authorization:`Bearer ${access}`,"content-type":"application/json","idempotency-key":key,...extra},body:body?JSON.stringify(body):undefined}),e);
 beforeEach(async()=>{
  db=new TestD1();e={...db.env(),JOEAUTH_ISSUER:`https://delegation-${crypto.randomUUID()}.test`,JOEAUTH_CLIENT_ID:"ja_bank",JOEAUTH_APP_SLUG:"joe-bank",JOEAUTH_CLIENT_SECRET:"synthetic-bank-secret"};seq=0;active=true;outage=false;claims.clear();
  db.db.exec("UPDATE bank_customers SET joe_auth_user_id='joeauth-alice' WHERE id='demo-alice'");
  alice=db.db.prepare("SELECT * FROM bank_customers WHERE id='demo-alice'").get() as unknown as Customer;bob=db.db.prepare("SELECT * FROM bank_customers WHERE id='demo-bob'").get() as unknown as Customer;
  const keys=await generateKeyPair("EdDSA");privateKey=keys.privateKey;const jwk={...await exportJWK(keys.publicKey),alg:"EdDSA",kid:"delegation-key"};
  vi.stubGlobal("fetch",vi.fn(async(url:string|URL|Request,init?:RequestInit)=>{
   if(String(url).endsWith("/.well-known/jwks.json"))return Response.json({keys:[jwk]});
   if(String(url).endsWith("/api/delegation/introspect")){if(outage)throw new Error("JoeAuth offline");const b=JSON.parse(String(init?.body));expect(b.client_id).toBe(e.JOEAUTH_CLIENT_ID);expect(b.client_secret).toBe(e.JOEAUTH_CLIENT_SECRET);return Response.json(active?{active:true,...claims.get(b.token)}:{active:false});}
   throw new Error("Unexpected external request");
  }));
  const c=await cmd("private.create",{name:"Delegation Test Company",handle:"delegation-test",description:"Fictional service",consent:true});receiver=(await receivingCompanyView(e,alice,c.id)).receiver.id;
 });
 afterEach(()=>{vi.unstubAllGlobals();db.db.close();});
 it("accepts only the intended target and subject, including registered app slugs and client IDs",async()=>{
  expect((await call(await token(),"balance")).status).toBe(200);
  expect((await call(await token({aud:e.JOEAUTH_CLIENT_ID}),"balance")).status).toBe(200);
  for(const extra of [{aud:"other-target"},{target_client_id:"ja_other"},{aud:["joe-bank","other-target"]},{sub:"nonmember"}])expect((await call(await token(extra),"balance")).status).not.toBe(200);
 });
 it("rejects OAuth/app token confusion, bad timestamps and an expired delegated token",async()=>{
  for(const [extra,typ] of [[{token_type:"app"},"JWT"],[{},"JWT"],[{iat:Math.floor(Date.now()/1000)+60},"delegated+jwt"],[{exp:1},"delegated+jwt"],[{act:{}},"delegated+jwt"]] as [Record<string,unknown>,string][])expect((await call(await token(extra,typ),"balance")).status).toBe(401);
 });
 it("enforces per-action scopes, exact active membership and server-only transport",async()=>{
  const t=await token({scope:"bank:balance:read"});expect((await call(t,"balance")).status).toBe(200);expect((await call(t,"receipts")).status).toBe(403);
  expect((await call(t,"balance",undefined,undefined,{origin:"https://app.example.test"})).status).toBe(403);
  db.db.exec("UPDATE bank_customers SET status='suspended' WHERE id='demo-alice'");expect((await call(t,"balance")).status).toBe(403);
 });
 it("rechecks live revocation and fails closed when JoeAuth cannot check the grant",async()=>{
  const t=await token();active=false;expect((await call(t,"balance")).status).toBe(401);active=true;outage=true;expect((await call(t,"balance")).status).toBe(503);
 });
 it("prepares an idempotent fixed checkout at the configured public Bank domain without moving cash",async()=>{
  e.APP_ORIGIN="https://bank.joe-univer.se";const t=await token(),body={receivingId:receiver,amountCents:1000,description:"Agreed design deliverable",reference:"service-order-1"};
  const first=await call(t,"payment-requests",body);expect(first.status).toBe(201);const result=await first.json() as any;
  expect(result.data.checkoutUrl).toMatch(/^https:\/\/bank\.joe-univer\.se\/pay\/request\/[a-f0-9]{32}$/);
  expect(await (await call(t,"payment-requests",body)).json()).toEqual(result);
  expect((await call(t,"payment-requests",{...body,amountCents:2000})).status).toBe(409);
  expect(db.db.prepare("SELECT COUNT(*) AS n FROM direct_payments").get()?.n).toBe(0);
  expect(db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='demo-alice-transaction'").get()?.posted_cents).toBe(1000000);
  expect(safeReturnPath(new URL(result.data.checkoutUrl).pathname)).toBe(new URL(result.data.checkoutUrl).pathname);
 });
 it("requires the exact intended member's review and confirmation and settles a requested payment at most once",async()=>{
  const t=await token(),body={receivingId:receiver,amountCents:1000,description:"Fixed requested service",reference:"one-order"};const response=await call(t,"payment-requests",body);const id=(await response.json() as any).data.id;
  await expect(previewDirectPayment(e,bob,{requestId:id})).rejects.toMatchObject({code:"PAYMENT_REQUEST_UNAVAILABLE"});
  await expect(previewDirectPayment(e,alice,{requestId:id,amountCents:1})).rejects.toMatchObject({code:"TERMS_CHANGED"});
  const quote=await previewDirectPayment(e,alice,{requestId:id});await expect(cmd("direct.pay",{requestId:id,termsHash:quote.termsHash,consent:false})).rejects.toThrow();
  await cmd("direct.pay",{requestId:id,termsHash:quote.termsHash,consent:true});
  await expect(cmd("direct.pay",{requestId:id,termsHash:quote.termsHash,consent:true})).rejects.toMatchObject({code:"PAYMENT_REQUEST_PAID"});
  expect(db.db.prepare("SELECT COUNT(*) AS n FROM direct_payments").get()?.n).toBe(1);
  expect((await (await call(t,`payment-requests/${id}`)).json() as any).data.state).toBe("paid");
  const other=await token({act:{sub:"other-service",client_id:"ja_other_source"}});expect((await call(other,`payment-requests/${id}`)).status).toBe(404);
  const receipt=db.db.prepare("SELECT id FROM direct_payments WHERE delegated_request_id=?").get(id)!.id;
  await cmd("direct.refund",{id:receipt,reason:"Original requested service cancelled"});
  expect((await (await call(t,`payment-requests/${id}`)).json() as any).data.state).toBe("refunded");
 });
 it("does not turn delegated scopes into a Banking session or trusted Exchange settlement authority",async()=>{
  const t=await token();
  for(const path of ["/v1/economy/commands","/internal/joese/operations"]){const response=await worker.fetch(new Request(`${e.APP_ORIGIN}${path}`,{method:"POST",headers:{authorization:`Bearer ${t}`,"content-type":"application/json",origin:e.APP_ORIGIN},body:JSON.stringify({action:"direct.pay",input:{}})}),e);expect(response.status).not.toBe(200);}
 });
 it("expires requests and blocks changed recipient identities rather than silently accepting new terms",async()=>{
  const t=await token(),response=await call(t,"payment-requests",{receivingId:receiver,amountCents:100,description:"Fixed service"});const id=(await response.json() as any).data.id;
  await expect(previewDirectPayment(e,alice,{requestId:id},Math.floor(Date.now()/1000)+601)).rejects.toMatchObject({code:"PAYMENT_REQUEST_UNAVAILABLE"});
  db.db.exec("UPDATE economy_companies SET display_name='Changed business'");await expect(previewDirectPayment(e,alice,{requestId:id})).rejects.toMatchObject({code:"TERMS_CHANGED"});
 });
});
