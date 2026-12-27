import {beforeEach,afterEach,it,expect,vi} from "vitest";
import {generateKeyPair,exportJWK,SignJWT,decodeJwt} from "jose";
import {TestD1} from "./database";
import worker from "../src/index";
import {economyCommand} from "../src/economy/routes";
import {V101_POLICY} from "../../shared/releases/v101";
import {sha256} from "../src/http";
import {companyAppScopes} from "../src/economy/app-access";
import {createServiceCredential,revokeServiceCredential,rotateServiceCredential,sessionAuthContext} from "../src/transactions/service-auth";
import {reserveCapacity} from "../src/economy/release-v101";
import {bankComponent} from "../src/economy/circulation";
import type {Customer,Env} from "../src/env";
import {safeReturnPath} from "../src/auth";
let db:TestD1,e:Env,owner:Customer,peer:Customer,staff:Customer,privateKey:CryptoKey,live=true,liveScope:string|undefined,n=0,companyToken="";
const companyId="fixture-api-company",scopes=["bank:account:read","bank:transactions:read","bank:companies:read","bank:subscriptions:cancel",...companyAppScopes].join(" ");
const now=()=>Math.floor(Date.now()/1000);
function person(id:string,role="member") {db.db.prepare("INSERT INTO bank_customers(id,joe_auth_user_id,display_name,username,email,role,status) VALUES(?,?,?,?,?,?,'active')").run(id,`subject-${id}`,id,id,`${id}@example.test`,role);db.db.prepare("INSERT INTO bank_accounts(id,customer_id,account_kind) VALUES(?,?,'transaction')").run(`${id}:cash`,id);return db.db.prepare("SELECT * FROM bank_customers WHERE id=?").get(id) as unknown as Customer;}
function funds(account:string,amount:number){const id=crypto.randomUUID();db.db.prepare("INSERT INTO ledger_transactions(id,transaction_type,business_reference,description) VALUES(?,'opening_grant',?,'Isolated API fixture')").run(id,id);for(const [a,v]of [["economy-issuance",-amount],[account,amount]] as const)db.db.prepare("INSERT INTO ledger_lines(id,transaction_id,account_id,amount_cents) VALUES(?,?,?,?)").run(crypto.randomUUID(),id,a,v);db.db.prepare("UPDATE ledger_transactions SET state='posted' WHERE id=?").run(id);}
const command=(actor:Customer,action:string,input:Record<string,unknown>,time=now(),internal=false)=>economyCommand(e,actor,`fixture_native_${++n}`,action,input,time,internal) as Promise<any>;
async function token(extra:Record<string,unknown>={},typ="delegated+jwt") {return new SignJWT({token_type:"delegated",act:{sub:"fixture-source-app",client_id:"fixture-source-client"},scope:scopes,...extra}).setProtectedHeader({alg:"EdDSA",kid:"fixture-v101-key",typ}).setIssuer(e.JOEAUTH_ISSUER).setAudience(e.JOEAUTH_CLIENT_ID!).setSubject(owner.joe_auth_user_id!).setIssuedAt().setExpirationTime("10m").setJti(crypto.randomUUID()).sign(privateKey);}
async function call(path:string,body?:unknown,key=crypto.randomUUID(),t?:string) {const authToken=t??(path.startsWith("/companies/")?companyToken:await token());const response=await worker.fetch(new Request(`${e.APP_ORIGIN}/v2${path}`,{method:body===undefined?"GET":"POST",headers:{authorization:`Bearer ${authToken}`,"content-type":"application/json","idempotency-key":key},...(body===undefined?{}:{body:JSON.stringify(body)})}),e);return {status:response.status,...await response.json() as any};}
async function grant(company=companyId){const created=await createServiceCredential(e,sessionAuthContext(owner),{name:"Company API Token",ownerType:"company",ownerId:company,scopes:[...companyAppScopes],maxTransferCents:10000,dailyBudgetCents:15000,expiresAt:now()+30*86400},now());companyToken=created.apiKey;return created;}
async function total(){return (await bankComponent(e,now()) as any).metrics.globalCurrencyCents;}
beforeEach(async()=>{
 db=new TestD1(true,false);e={...db.env(),JOEAUTH_ISSUER:`https://auth-${crypto.randomUUID()}.example.test`,JOEAUTH_CLIENT_ID:"fixture-bank-target",JOEAUTH_CLIENT_SECRET:"fixture-target-secret",APP_ORIGIN:"https://bank.joe-univer.se"};owner=person("fixture-api-owner");peer=person("fixture-api-peer");staff=person("fixture-api-staff","administrator");n=0;live=true;liveScope=undefined;
 const pair=await generateKeyPair("EdDSA");privateKey=pair.privateKey;const jwk={...await exportJWK(pair.publicKey),kid:"fixture-v101-key",alg:"EdDSA",use:"sig"};
 vi.stubGlobal("fetch",vi.fn(async(url:string|URL|Request,init?:RequestInit)=>{if(String(url).endsWith("/.well-known/jwks.json"))return Response.json({keys:[jwk]});if(String(url).endsWith("/api/delegation/introspect")){const payload=decodeJwt(JSON.parse(String(init?.body)).token);return Response.json({active:live,sub:payload.sub,jti:payload.jti,scope:liveScope??payload.scope});}throw Error("Unexpected network request in isolated test");}));
 db.db.prepare("INSERT INTO economy_policy_versions(id,version,state,rules_json,approved_by,approved_at) VALUES('fixture-base',1,'approved',?,'fixture-api-staff',1)").run(JSON.stringify({initialRatePpm:10000,lendingBudgetCents:1000000,openingGrantsEnabled:false,loans:[]}));db.db.exec("UPDATE economy_runtime SET active_policy_id='fixture-base',rate_ppm=10000,rate_version=1");await command(staff,"v101.activate",{confirm:true,rulesHash:await sha256(JSON.stringify(V101_POLICY))});await command(staff,"v101.capital.increase",{confirm:true});
 db.db.exec("INSERT INTO economy_companies(id,exchange_asset_id,state,display_name) VALUES('fixture-api-company','private-api','active','Fixture API Company'); INSERT INTO private_company_profiles(company_id,owner_id,handle,description,created_at) VALUES('fixture-api-company','fixture-api-owner','api-fixture','Isolated company service',1); INSERT INTO economy_company_roles(company_id,customer_id,role) VALUES('fixture-api-company','fixture-api-owner','manager'); INSERT INTO bank_accounts(id,account_kind) VALUES('company:fixture-api-company:operating','internal_clearing'); INSERT INTO economy_accounts(account_id,company_id,purpose) VALUES('company:fixture-api-company:operating','fixture-api-company','company_operating'); INSERT INTO company_services(id,company_id,joe_auth_app_id,state,callback_destination_id,display_name) VALUES('fixture-api-service','fixture-api-company','fixture-service-app','active','fixture-destination','Fixture Service')");
 funds(`${owner.id}:cash`,100000);funds(`${peer.id}:cash`,100000);funds(`company:${companyId}:operating`,100000);
});
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();db.db.close();});
it("checks real delegated signatures, exact scope and live revocation; personal history is private",async()=>{
 expect((await call("/me")).data.id).toBe(owner.id);expect((await call("/me/accounts")).status).toBe(200);
 const history=await call("/me/transactions");expect(history.data.items).toHaveLength(1);const peerTx=db.db.prepare("SELECT transaction_id FROM ledger_lines WHERE account_id=?").get(`${peer.id}:cash`)!.transaction_id;
 expect((await call(`/me/transactions/${peerTx}`)).status).toBe(404);
 expect((await call("/me/accounts",undefined,undefined,await token({scope:"bank:transactions:read"}))).status).toBe(403);
 expect((await call("/me",undefined,undefined,await token({},"JWT"))).status).toBe(401);
 liveScope="bank:transactions:read";expect((await call("/me")).status).toBe(403);liveScope=undefined;live=false;expect((await call("/me")).status).toBe(401);
});
it("uses self-maintained company tokens (no JoeAuth), supports info/rotation/revocation, and rechecks manager authority",async()=>{
 companyToken="";
 // Missing or JoeAuth delegated JWT is rejected on /v2/companies/*
 expect((await call(`/companies/${companyId}/accounts`,undefined,undefined,await token())).status).toBe(401);
 const g=await grant();
 // Self-introspection works locally with zero JoeAuth calls
 vi.mocked(fetch).mockClear();
 const info=await call("/token/info",undefined,undefined,g.apiKey);
 expect(info.status).toBe(200);
 expect(info.data).toMatchObject({id:g.id,ownerType:"company",ownerId:companyId,dailySpentCents:0,dailyRemainingCents:15000});
 expect((await call(`/companies/${companyId}/accounts`)).data.availableCents).toBe(100000);
 expect(fetch).not.toHaveBeenCalled();
 // Rotation immediately revokes old token and issues a working replacement
 const rotated=await rotateServiceCredential(e,sessionAuthContext(owner),g.id,now());
 expect((await call(`/companies/${companyId}/accounts`,undefined,undefined,g.apiKey)).status).toBe(401);
 companyToken=rotated.apiKey;
 expect((await call(`/companies/${companyId}/accounts`)).data.availableCents).toBe(100000);
 // Revoking immediately blocks access
 await revokeServiceCredential(e,sessionAuthContext(owner),rotated.id,now());
 expect((await call(`/companies/${companyId}/accounts`)).status).toBe(401);
 // Removing the issuing manager immediately invalidates their company tokens
 await grant();db.db.exec("DELETE FROM economy_company_roles");
 expect((await call(`/companies/${companyId}/accounts`)).status).toBe(403);
});
it("supports permanent company API tokens with no expiration across calls and rotation",async()=>{
 const perm=await createServiceCredential(e,sessionAuthContext(owner),{name:"Permanent Token",ownerType:"company",ownerId:companyId,scopes:[...companyAppScopes],maxTransferCents:10000,dailyBudgetCents:15000,expiresAt:null},now());
 expect(perm.expiresAt).toBeNull();
 const info=await call("/token/info",undefined,undefined,perm.apiKey);
 expect(info.status).toBe(200);
 expect(info.data.expiresAt).toBeNull();
 const grantRow=db.db.prepare("SELECT expires_at FROM bank_company_app_grants WHERE id=?").get(perm.id) as {expires_at:number};
 expect(grantRow.expires_at).toBeGreaterThan(now()+365*86400*10);
 const rotated=await rotateServiceCredential(e,sessionAuthContext(owner),perm.id,now());
 expect(rotated.expiresAt).toBeNull();
 const rotatedGrant=db.db.prepare("SELECT expires_at FROM bank_company_app_grants WHERE id=?").get(rotated.id) as {expires_at:number};
 expect(rotatedGrant.expires_at).toBeGreaterThan(now()+365*86400*10);
 expect((await call(`/companies/${companyId}/accounts`,undefined,undefined,rotated.apiKey)).status).toBe(200);
});
it("pays once from company cash, enforces per-payment/day budgets and conserves all currency",async()=>{
 await grant();const before=await total(),body={recipient:{type:"member",id:peer.id},amountCents:10000,description:"Agreed service invoice"},key=crypto.randomUUID();
 const first=await call(`/companies/${companyId}/transfers`,body,key);expect(first.status).toBe(201);expect(first.data.state).toBe("posted");expect((await call(`/companies/${companyId}/transfers`,body,key)).data).toEqual(first.data);
 expect((await call(`/companies/${companyId}/transfers`,{...body,amountCents:10001})).status).toBe(400);
 expect((await call(`/companies/${companyId}/transfers`,body)).error.code).toBe("APP_BUDGET_EXCEEDED");expect(await total()).toBe(before);
 expect(db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id=?").get(`${owner.id}:cash`)!.posted_cents).toBe(100000);
});
it("does not turn bank fallback receipts into spendable bank profit or automatic debt settlement",async()=>{
 await grant();const capacity=await reserveCapacity(e),before=await total(),bank=db.db.prepare("SELECT id FROM receiving_directory WHERE kind='bank'").get()!;
 const receipt=await call(`/companies/${companyId}/transfers`,{recipient:{type:"bank",id:String(bank.id)},amountCents:5000,description:"Unresolved bank service",reference:"fixture-review-1"});expect(receipt.status).toBe(201);expect(receipt.data.state).toBe("bank_review");expect((await reserveCapacity(e)).depositFundingCents).toBe(capacity.depositFundingCents);
 await command(staff,"v101.apps.bank-refund",{id:receipt.data.id,confirm:true});expect(await total()).toBe(before);expect(db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id=?").get(`company:${companyId}:operating`)!.posted_cents).toBe(100000);
});
it("creates a durable fixed checkout without charging; native consent creates one mandate and receipt",async()=>{
 await grant();const product=await call(`/companies/${companyId}/products`,{serviceId:"fixture-api-service",title:"Fixture subscription",terms:"Fixed weekly service",kind:"subscription",amountCents:1000,intervalDays:7});expect(product.status).toBe(201);
 const key=crypto.randomUUID(),checkout=await call(`/companies/${companyId}/subscriptions`,{productId:product.data.id},key);expect(checkout.status).toBe(201);expect(checkout.data.debited).toBe(false);expect(checkout.data.checkoutUrl).toContain("https://bank.joe-univer.se/pay/plan/");expect((await call(`/companies/${companyId}/subscriptions`,{productId:product.data.id},key)).data.id).toBe(checkout.data.id);
 const returning=new URL(checkout.data.checkoutUrl);expect(safeReturnPath(returning.pathname+returning.search)).toBe(returning.pathname+returning.search);expect(safeReturnPath("/pay/plan/valid?checkout=valid&redirect=https://outside.example")).toBe("/");
 expect(db.db.prepare("SELECT COUNT(*) AS n FROM commerce_operations").get()!.n).toBe(0);
 await expect(command(peer,"checkout.accept",{planId:product.data.id,termsHash:product.data.termsHash,checkoutId:checkout.data.id,consent:false})).rejects.toMatchObject({code:"CONSENT_REQUIRED"});
 const accepted=await command(peer,"checkout.accept",{planId:product.data.id,termsHash:product.data.termsHash,checkoutId:checkout.data.id,consent:true});expect(db.db.prepare("SELECT state FROM bank_api_checkouts WHERE id=?").get(checkout.data.id)!.state).toBe("accepted");
 expect((await call(`/companies/${companyId}/checkouts/${checkout.data.id}`)).data).toMatchObject({state:"accepted",authorizationId:accepted.id,ledgerId:expect.any(String)});
 const event=db.db.prepare("SELECT payload_json FROM economy_outbox WHERE kind='payment.posted'").get()!;expect(JSON.parse(String(event.payload_json))).toMatchObject({checkoutRequestId:checkout.data.id,subscriptionId:accepted.subscriptionId});
 expect((await call(`/companies/${companyId}/subscriptions/${accepted.subscriptionId}/collect`,{amountCents:1})).status).toBe(400);
 expect((await call(`/companies/${companyId}/subscriptions/${accepted.subscriptionId}/collect`,{})).status).toBe(409);
 const next=await call(`/companies/${companyId}/products`,{serviceId:"fixture-api-service",title:"Updated service",terms:"New fixed weekly service",kind:"subscription",amountCents:1500,intervalDays:7});
 const replaced=await call(`/companies/${companyId}/products/${product.data.id}/replace`,{newPlanId:next.data.id,termsHash:next.data.termsHash,consent:true});expect(replaced.status).toBe(200);expect(db.db.prepare("SELECT state,paid_through FROM company_subscriptions WHERE id=?").get(accepted.subscriptionId)).toMatchObject({state:"canceled",paid_through:expect.any(Number)});
 await expect(command(peer,"checkout.accept",{planId:product.data.id,termsHash:product.data.termsHash,consent:true})).rejects.toThrow();expect(db.db.prepare("SELECT COUNT(*) AS n FROM commerce_operations").get()!.n).toBe(1);
});
it("lets a granted company stop renewals, cancel unpaid checkouts and refund only the original payer within budget",async()=>{
 await grant();const before=await total(),product=await call(`/companies/${companyId}/products`,{serviceId:"fixture-api-service",title:"Fixed access",terms:"Fixed weekly service",kind:"subscription",amountCents:1000,intervalDays:7}),request=await call(`/companies/${companyId}/checkouts`,{productId:product.data.id});
 const accepted=await command(peer,"checkout.accept",{planId:product.data.id,checkoutId:request.data.id,termsHash:product.data.termsHash,consent:true}),paidThrough=db.db.prepare("SELECT paid_through FROM company_subscriptions WHERE id=?").get(accepted.subscriptionId)!.paid_through;
 const canceled=await call(`/companies/${companyId}/subscriptions/${accepted.subscriptionId}/cancel`,{});expect(canceled.data).toMatchObject({state:"canceled",paidThrough});expect(db.db.prepare("SELECT next_charge_at FROM company_subscriptions WHERE id=?").get(accepted.subscriptionId)!.next_charge_at).toBeNull();
 expect((await call(`/companies/${companyId}/payments/${accepted.id}/refunds`,{customerId:owner.id})).status).toBe(400);
 const refund=await call(`/companies/${companyId}/payments/${accepted.id}/refunds`,{});expect(refund.status).toBe(200);expect(refund.data.state).toBe("posted");expect((await call(`/companies/${companyId}/refunds/${encodeURIComponent(refund.data.id)}`)).data.state).toBe("posted");
 expect((await call(`/companies/${companyId}/payments/${accepted.id}/refunds`,{})).data.id).toBe(refund.data.id);expect(db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id=?").get(`${peer.id}:cash`)!.posted_cents).toBe(100000);expect(db.db.prepare("SELECT SUM(amount_cents) AS n FROM bank_company_app_spending").get()!.n).toBe(1000);
 const unpaid=await call(`/companies/${companyId}/checkouts`,{productId:product.data.id});expect((await call(`/companies/${companyId}/checkouts/${unpaid.data.id}/cancel`,{})).data.state).toBe("canceled");await expect(command(peer,"checkout.accept",{planId:product.data.id,checkoutId:unpaid.data.id,termsHash:product.data.termsHash,consent:true})).rejects.toMatchObject({code:"CHECKOUT_UNAVAILABLE"});expect(await total()).toBe(before);
});
