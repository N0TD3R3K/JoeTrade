import type {Customer,Env} from "../env";
import {sha256} from "../http";
import {calendar} from "../../../shared/economy/runtime";
import {account,add,all,one,fail,integer,str,operator,requireManager,post,outbox,type Context,type Input,type Row} from "./core";
import {commerceAction} from "./commerce";
import {paymentExceptions} from "./restrictions";
export const companyAppScopes=["bank:company:profile:read","bank:company:accounts:read","bank:company:transactions:read","bank:company:pay","bank:company:products:manage","bank:company:subscriptions:manage","bank:company:profile:write","bank:company:events:read"] as const;
export const appsInstalled=(e:Env)=>one(e,"SELECT 1 FROM sqlite_master WHERE type='table' AND name='bank_company_app_grants'");
async function currentManager(e:Env,actor:Customer,companyId:string) {
  if(!await one(e,"SELECT 1 FROM economy_company_roles WHERE company_id=? AND customer_id=?",companyId,actor.id))fail("A current company manager permission is required.","MANAGER_REQUIRED",403);
}
export async function companyAppGrant(e:Env,actor:Customer,client:string,companyId:string,scope:string,at=Math.floor(Date.now()/1000)) {
  await currentManager(e,actor,companyId);
  const grant=await one(e,"SELECT * FROM bank_company_app_grants WHERE company_id=? AND source_client_id=? AND granted_by=? AND state='active' AND expires_at>?",companyId,client,actor.id,at);
  if(!grant||!JSON.parse(grant.scopes_json).includes(scope))fail("Approve this app's exact company permission in Joe Banking, or renew its expired grant.","COMPANY_APP_GRANT_REQUIRED",403);
  return grant;
}
export async function appAccessView(e:Env,actor:Customer,companyId:string) {
  await currentManager(e,actor,companyId);if(!await appsInstalled(e))return {installed:false,scopes:companyAppScopes,grants:[]};
  return {installed:true,scopes:companyAppScopes,grants:await all(e,"SELECT * FROM bank_company_app_grants WHERE company_id=? ORDER BY created_at DESC LIMIT 100",companyId)};
}
export async function appAccessAction(c:Context,action:string,b:Input):Promise<unknown> {
  if(!await appsInstalled(c.e))fail("Install the app-access database migration first.","API_MIGRATION_REQUIRED",503);
  if(action==="v101.apps.grant") {
    const company=str(b.companyId);await requireManager(c,company);
    const client=str(b.clientId,"JoeAuth source client ID",180);if(/\s/.test(client))fail("Use the exact JoeAuth client ID without whitespace.","INVALID_FIELD",400);
    if(b.consent!==true||!Array.isArray(b.scopes)||!b.scopes.length||b.scopes.some(s=>!companyAppScopes.includes(s as any)))fail("Select and approve only supported company permissions.","CONSENT_REQUIRED");
    const scopes=[...new Set(b.scopes as string[])].sort(),spending=scopes.includes("bank:company:pay");
    const maximum=spending?integer(b.maximumTransferCents,"maximum transfer",1):0,daily=spending?integer(b.dailyBudgetCents,"daily budget",maximum):0,expires=integer(b.expiresAt,"grant expiry",c.now+60,c.now+90*86400);
    const terms={companyId:company,clientId:client,scopes,maximumTransferCents:maximum,dailyBudgetCents:daily,expiresAt:expires},hash=await sha256(JSON.stringify(terms));
    add(c,"INSERT INTO bank_company_app_grants(id,company_id,source_client_id,granted_by,scopes_json,maximum_transfer_cents,daily_budget_cents,expires_at,created_at,state,terms_hash) VALUES(?,?,?,?,?,?,?,?,?,'active',?)",c.id,company,client,c.actor.id,JSON.stringify(scopes),maximum,daily,expires,c.now,hash);return {id:c.id,state:"active",termsHash:hash};
  }
  if(action==="v101.apps.revoke") {
    const grant=await one(c.e,"SELECT * FROM bank_company_app_grants WHERE id=?",str(b.id));if(!grant)fail("This grant was not found.","NOT_FOUND",404);
    await currentManager(c.e,c.actor,grant.company_id);
    if(grant.state==='active')add(c,"UPDATE bank_company_app_grants SET state='revoked' WHERE id=?",grant.id);return {id:grant.id,state:"revoked"};
  }
  if(action==="v101.apps.bank-refund") {
    operator(c.actor);const receipt=await one(c.e,"SELECT * FROM bank_company_app_transfers WHERE id=? AND state='bank_review'",str(b.id));
    if(!receipt)fail("Select an unresolved company payment to the bank.");
    if(b.confirm!==true)fail("Confirm return to the original paying company.","CONSENT_REQUIRED");
    add(c,"UPDATE bank_program_commitments SET remaining_cents=0,state='consumed' WHERE id=? AND state='reserved'",receipt.commitment_id);
    const ledger=post(c,"app-bank-refund","app_bank_refund","Refund unresolved bank receipt to its original company",[{account:"economy-reserve",amount:-receipt.amount_cents},{account:`company:${receipt.company_id}:operating`,amount:receipt.amount_cents}]);
    add(c,"UPDATE bank_company_app_transfers SET state='refunded',refund_ledger_id=? WHERE id=?",ledger,receipt.id);return {id:receipt.id,state:"refunded",ledgerId:ledger};
  }
  const company=str(b.companyId),client=str(b.sourceClientId),scope=["v101.apps.transfer","v101.apps.refund"].includes(action)?"bank:company:pay":["v101.apps.product.create","v101.apps.checkout.create","v101.apps.product.replace","v101.apps.checkout.cancel"].includes(action)?"bank:company:products:manage":["v101.apps.collect","v101.apps.subscription.request","v101.apps.subscription.cancel"].includes(action)?"bank:company:subscriptions:manage":"bank:company:profile:write";
  const grant=await companyAppGrant(c.e,c.actor,client,company,scope,c.now);await requireManager(c,company);
  if(action==="v101.apps.refund") {
    const original=await one(c.e,"SELECT o.id,p.amount_cents FROM commerce_operations o JOIN checkout_authorizations a ON a.id=o.authorization_id JOIN company_plan_versions p ON p.id=a.plan_version_id JOIN company_services s ON s.id=p.service_id WHERE o.id=? AND o.kind!='refund' AND o.state='posted' AND s.company_id=?",str(b.id),company);
    if(!original)fail("Select an original settled service payment to this company.","NOT_FOUND",404);
    const existing=await one(c.e,"SELECT id,state FROM commerce_operations WHERE original_operation_id=? AND kind='refund' AND state='posted'",original.id);if(existing)return existing;
    const spent=await one(c.e,"SELECT COALESCE(SUM(amount_cents),0) AS n FROM bank_company_app_spending WHERE grant_id=? AND day_key=?",grant.id,calendar(c.now).dateKey);
    if(original.amount_cents>grant.maximum_transfer_cents||spent!.n+original.amount_cents>grant.daily_budget_cents)fail("The full original refund exceeds this app's payment budget.","APP_BUDGET_EXCEEDED");
    const result=await commerceAction(c,"payment.refund",{id:original.id}) as Row;
    // Do not leave app-created, unfunded future obligations outside its grant.
    // The native review flow can preserve owed refunds when payment is blocked.
    if(result.state!=="posted")fail("This refund needs native company review; the app has not scheduled a later debit.","REFUND_REQUIRES_NATIVE_REVIEW");
    add(c,"INSERT INTO bank_company_app_spending(id,grant_id,amount_cents,day_key,occurred_at,ledger_id) VALUES(?,?,?,?,?,?)",c.id,grant.id,original.amount_cents,calendar(c.now).dateKey,c.now,`${c.id}:refund`);
    return {...result,ledgerId:`${c.id}:refund`,amountCents:original.amount_cents};
  }
  if(action==="v101.apps.checkout.cancel") {
    const checkout=await one(c.e,"SELECT * FROM bank_api_checkouts WHERE id=? AND company_id=? AND source_client_id=?",str(b.id),company,client);
    if(!checkout)fail("This checkout was not found for your app and company.","NOT_FOUND",404);
    if(checkout.state==='accepted')fail("This payment is already posted; use the native company's refund process.","PAYMENT_ALREADY_POSTED");
    if(checkout.state==='open')add(c,"UPDATE bank_api_checkouts SET state='canceled' WHERE id=?",checkout.id);
    return {id:checkout.id,state:"canceled",debited:false};
  }
  if(action==="v101.apps.subscription.cancel") {
    const sub=await one(c.e,"SELECT s.*,a.customer_id,v.id AS service_id FROM company_subscriptions s JOIN checkout_authorizations a ON a.id=s.authorization_id JOIN company_plan_versions p ON p.id=a.plan_version_id JOIN company_services v ON v.id=p.service_id WHERE s.id=? AND v.company_id=?",str(b.id),company);
    if(!sub)fail("This subscription was not found for your company.","NOT_FOUND",404);
    if(sub.state==='canceled')return {id:sub.id,state:"canceled",paidThrough:sub.paid_through};
    add(c,"UPDATE company_subscriptions SET state='canceled',canceled_at=?,next_charge_at=NULL,version=version+1 WHERE id=?",c.now,sub.id);
    add(c,"INSERT OR IGNORE INTO bank_release_notices(id,customer_id,kind,reference,message,created_at) VALUES(?,?,'billing.merchant-canceled',?,?,?)",c.id,sub.customer_id,sub.id,"The company ended future subscription charges. Your already-paid service remains valid through its paid-through date.",c.now);
    await outbox(c,"subscription.canceled",{subscriptionId:sub.id,customerId:sub.customer_id,serviceId:sub.service_id,paidThrough:sub.paid_through,merchantCanceled:true});
    return {id:sub.id,state:"canceled",paidThrough:sub.paid_through};
  }
  if(action==="v101.apps.transfer") {
    const amount=integer(b.amountCents,"company payment",1,grant.maximum_transfer_cents),day=calendar(c.now).dateKey;
    const spent=await one(c.e,"SELECT COALESCE(SUM(amount_cents),0) AS n FROM bank_company_app_spending WHERE grant_id=? AND day_key=?",grant.id,day);
    if(spent!.n+amount>grant.daily_budget_cents)fail("This app's daily spending budget is exhausted.","APP_BUDGET_EXCEEDED");
    const source=await one(c.e,"SELECT * FROM company_spending_balances WHERE company_id=?",company);if(!source||source.spendable_cents<amount)fail("Company disposable cash does not cover this payment.","INSUFFICIENT_FUNDS");
    const recipient=b.recipient as Input|undefined;if(!recipient||typeof recipient!=="object")fail("Choose a stable verified recipient.","INVALID_FIELD",400);
    let target:string,kind:string,id=str(recipient.id,"recipient ID"),funding:string|null=null;
    if(recipient.type==="member") {kind="member";target=(await account(c.e,id)).id;}
    else {
      kind=recipient.type==="bank"?"bank":recipient.type==="company"?"company":fail("Choose a member, company or bank recipient.","INVALID_FIELD",400);
      const receiving=await one(c.e,"SELECT * FROM receiving_directory WHERE id=? AND kind=? AND state='active'",integer(Number(id),"receiving ID",1),kind);
      if(!receiving||receiving.company_id===company)fail("Choose a different active receiving account.");
      target=kind==="bank"?"economy-reserve":`company:${receiving.company_id}:operating`;
      if(kind==="bank") {
        if(!await one(c.e,"SELECT 1 FROM bank_reserve_initializations WHERE singleton=1"))fail("Initialize the bank reserve before sending fallback bank payments.","RESERVE_REQUIRED");
        if(typeof b.reference!=="string"||!b.reference.trim())fail("A bank reference is required; this does not automatically pay a loan, tax or invoice.");
        funding=`${c.id}:bank-review`;
        const policy=await one(c.e,"SELECT policy_id FROM bank_release_runtime WHERE singleton=1");
        add(c,"INSERT INTO bank_program_commitments(id,policy_id,kind,source_reference,original_cents,remaining_cents,state) VALUES(?,?,'other',?,?,?,'reserved')",funding,policy!.policy_id,c.id,amount,amount);
      }
    }
    const exceptions=await paymentExceptions(c,company,c.id,amount);if(!exceptions)fail("An exact legitimate-payment exception is required.","ACTION_RESTRICTED",423);
    const description=str(b.description,"payment description",500),reference=typeof b.reference==="string"?b.reference.slice(0,180):"";
    const ledger=post(c,"app-company-transfer","app_company_transfer",description,[{account:`company:${company}:operating`,amount:-amount},{account:target,amount}],undefined,undefined,exceptions);
    add(c,"INSERT INTO bank_company_app_spending(id,grant_id,amount_cents,day_key,occurred_at,ledger_id) VALUES(?,?,?,?,?,?)",c.id,grant.id,amount,day,c.now,ledger);
    add(c,"INSERT INTO bank_company_app_transfers(id,grant_id,company_id,recipient_kind,recipient_id,amount_cents,reference,description,state,ledger_id,commitment_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",c.id,grant.id,company,kind,id,amount,reference,description,kind==="bank"?"bank_review":"posted",ledger,funding,c.now);
    return {id:c.id,state:kind==="bank"?"bank_review":"posted",amountCents:amount,ledgerId:ledger,notice:kind==="bank"?"Manual bank review required; no loan, tax or subscription is automatically settled.":"Company transfer recorded; product/payroll/invoice settlement is separate."};
  }
  if(action==="v101.apps.product.create") {
    if(!await one(c.e,"SELECT 1 FROM company_services WHERE id=? AND company_id=? AND state='active'",str(b.serviceId),company))fail("Choose an approved service owned by this company.","FORBIDDEN",403);
    return commerceAction(c,"plan.create",b);
  }
  if(action==="v101.apps.checkout.create"||action==="v101.apps.subscription.request") {
    const product=await one(c.e,"SELECT p.* FROM company_plan_versions p JOIN company_services s ON s.id=p.service_id WHERE p.id=? AND s.company_id=? AND s.state='active' AND NOT EXISTS(SELECT 1 FROM bank_fixed_plan_replacements r WHERE r.old_plan_id=p.id)",str(b.productId),company);
    if(!product||(action.endsWith("subscription.request")&&product.kind!=="subscription"))fail("Select a current fixed product of this company.","NOT_FOUND",404);
    if(Object.keys(b).some(k=>!["companyId","sourceClientId","productId"].includes(k)))fail("A checkout uses immutable fixed product terms; no price or payer override.","TERMS_CHANGED");
    add(c,"INSERT INTO bank_api_checkouts(id,company_id,source_client_id,product_id,created_at,expires_at,state) VALUES(?,?,?,?,?,?,'open')",c.id,company,client,product.id,c.now,c.now+3600);
    return {id:c.id,productId:product.id,state:"awaiting_member_confirmation",checkoutUrl:`${c.e.APP_ORIGIN}/pay/plan/${encodeURIComponent(product.id)}?checkout=${encodeURIComponent(c.id)}`,debited:false,expiresAt:c.now+3600};
  }
  if(action==="v101.apps.product.replace") {
    if(!await one(c.e,"SELECT 1 FROM company_plan_versions p JOIN company_services s ON s.id=p.service_id WHERE p.id=? AND s.company_id=?",str(b.oldPlanId),company))fail("The old product does not belong to this granted company.","NOT_FOUND",404);
    return (await import("./release-v101")).releaseAction(c,"v101.billing.replace",{oldPlanId:b.oldPlanId,newPlanId:b.newPlanId,termsHash:b.termsHash,consent:b.consent});
  }
  if(action==="v101.apps.collect") {
    const sub=await one(c.e,"SELECT s.id FROM company_subscriptions s JOIN checkout_authorizations a ON a.id=s.authorization_id JOIN company_plan_versions p ON p.id=a.plan_version_id JOIN company_services v ON v.id=p.service_id WHERE s.id=? AND v.company_id=?",str(b.id),company);
    if(!sub)fail("This subscription was not found for the company.","NOT_FOUND",404);
    // Existing immutable terms, period key, due time, customer consent and cash
    // guards govern collection. Apps cannot supply an amount or another payer.
    if(Object.keys(b).some(k=>!["id","companyId","sourceClientId"].includes(k)))fail("Collection uses accepted fixed terms; no amount or payer override is allowed.","TERMS_CHANGED");
    return commerceAction(c,"subscription.renew",{id:sub.id});
  }
  if(action==="v101.apps.profile") {
    if(Object.keys(b).some(k=>!["companyId","sourceClientId","description"].includes(k)))fail("Only the public description can be changed through this scope.","INVALID_FIELD",400);
    add(c,"UPDATE private_company_profiles SET description=? WHERE company_id=?",str(b.description,"company description",1200),company);return {id:company,state:"updated"};
  }
  fail("Unknown app action.","NOT_FOUND",404);
}
