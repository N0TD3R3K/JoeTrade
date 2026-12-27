import type {Customer,Env} from "./env";
import {ApiError,json,readBody,idempotencyKey,sha256} from "./http";
import {authenticateServiceCredential,getTokenInfo,requireScope} from "./transactions/service-auth";
import {delegatedActor,handleDelegated} from "./delegation";
import {summary,rateLimit} from "./banking";
import {all,one,str,fail,type Row} from "./economy/core";
import {economyCommand} from "./economy/routes";
import {appsInstalled,companyAppGrant} from "./economy/app-access";
import {lookupReceivers} from "./economy/receiving";
import {bankingApiV2OpenApi} from "./api-v2-openapi";

function pageCursor(value:string|null):[number,string] {
  if(!value)return [Number.MAX_SAFE_INTEGER,"~"];
  try{if(value.length>600)throw new Error();const c=JSON.parse(atob(value));if(!Array.isArray(c)||c.length!==2||!Number.isSafeInteger(c[0])||c[0]<0||typeof c[1]!=="string"||c[1].length>256)throw new Error();return c as [number,string];}catch{throw new ApiError(400,"INVALID_CURSOR","Use the original nextCursor from the preceding page.");}
}
async function personalHistory(e:Env,actor:Customer,before:string|null,transactionId?:string) {
  const [time,id]=pageCursor(before);
  const rows=await all(e,`SELECT t.id,t.transaction_type AS type,t.description,t.created_at AS occurredAt,SUM(l.amount_cents) AS amountCents
    FROM ledger_transactions t JOIN ledger_lines l ON l.transaction_id=t.id JOIN bank_accounts a ON a.id=l.account_id
    WHERE t.state='posted' AND (a.customer_id=? OR EXISTS(SELECT 1 FROM bank_savings_contracts s WHERE s.account_id=a.id AND s.customer_id=?))
    AND (t.created_at<? OR (t.created_at=? AND t.id<?)) ${transactionId?"AND t.id=?":""}
    GROUP BY t.id ORDER BY t.created_at DESC,t.id DESC LIMIT 51`,actor.id,actor.id,time,time,id,...(transactionId?[transactionId]:[]));
  const items=rows.slice(0,50),last=items.at(-1);return {items,nextCursor:rows.length>50&&last?btoa(JSON.stringify([last.occurredAt,last.id])):null};
}
async function companyHistory(e:Env,company:string,before:string|null,tx?:string) {
  const [time,id]=pageCursor(before);
  const rows=await all(e,`SELECT t.id,t.transaction_type AS type,t.description,t.created_at AS occurredAt,SUM(l.amount_cents) AS amountCents FROM ledger_transactions t JOIN ledger_lines l ON l.transaction_id=t.id JOIN economy_accounts a ON a.account_id=l.account_id
    WHERE t.state='posted' AND a.company_id=? AND (t.created_at<? OR (t.created_at=? AND t.id<?)) ${tx?"AND t.id=?":""} GROUP BY t.id ORDER BY t.created_at DESC,t.id DESC LIMIT 51`,company,time,time,id,...(tx?[tx]:[]));
  const items=rows.slice(0,50),last=items.at(-1);return {items,nextCursor:rows.length>50&&last?btoa(JSON.stringify([last.occurredAt,last.id])):null};
}
export async function handleApiV2(r:Request,e:Env):Promise<Response|null> {
  const u=new URL(r.url);if(!u.pathname.startsWith("/v2/"))return null;
  if(u.pathname==="/v2/openapi.json"&&r.method==="GET")return json({...bankingApiV2OpenApi,servers:[{url:e.APP_ORIGIN+"/v2"}]});
  if(!await appsInstalled(e))throw new ApiError(503,"API_MIGRATION_REQUIRED","Banking API v2 needs its complete database migration chain.");
  const path=u.pathname.slice(3);
  if(path==="/token/info"&&r.method==="GET") {
    const cred=await authenticateServiceCredential(r,e);
    if(!cred)throw new ApiError(401,"COMPANY_TOKEN_REQUIRED","Provide a valid self-maintained Bearer jbk_... token.");
    return json(await getTokenInfo(e,cred));
  }
  if(/^\/payment-requests(?:\/[a-f0-9]{32})?$/.test(path)) {
    const target=new URL(r.url);target.pathname="/v1/delegated"+path;return handleDelegated(new Request(target,r),e);
  }
  const company=/^\/companies\/([^/]+)(?:\/(.*))?$/.exec(path);
  const cancellation=/^\/me\/subscriptions\/([^/]+)\/cancel$/.exec(path);
  let scope:string;
  if(company){const resource=company[2]??"";scope=resource.startsWith("accounts")?"bank:company:accounts:read":resource.startsWith("transactions")||resource.startsWith("refunds")||resource.startsWith("transfers")&&r.method==="GET"?"bank:company:transactions:read":resource==="transfers"||resource.startsWith("payments/")?"bank:company:pay":resource.startsWith("products")||resource.startsWith("checkouts")?"bank:company:products:manage":resource.startsWith("subscriptions")?"bank:company:subscriptions:manage":resource.startsWith("events")||resource.startsWith("receipts")?"bank:company:events:read":r.method==="PATCH"?"bank:company:profile:write":"bank:company:profile:read";}
  else scope=path.startsWith("/me/transactions")?"bank:transactions:read":["/me/companies","/companies"].includes(path)?"bank:companies:read":cancellation?"bank:subscriptions:cancel":path==="/receivers"?"bank:payments:request":"bank:account:read";
  let actor:Customer,sourceClientId:string;
  if(company) {
    // Company API access uses JoeBank's self-maintained Bearer jbk_... tokens only (no JoeAuth).
    const cred=await authenticateServiceCredential(r,e);
    if(!cred)throw new ApiError(401,"COMPANY_TOKEN_REQUIRED","Company API access requires a self-maintained Bearer jbk_... token.");
    const companyId=decodeURIComponent(company[1]);
    if(cred.ownerScope?.ownerType!=="company"||cred.ownerScope.ownerId!==companyId)throw new ApiError(403,"FORBIDDEN","This token does not belong to the requested company.");
    requireScope(cred,scope as any);
    const manager=await one<Customer>(e,"SELECT * FROM bank_customers WHERE id=? AND status='active'",cred.createdByCustomerId??"");
    if(!manager)throw new ApiError(403,"MANAGER_AUTHORITY_LOST","The issuing company manager is unavailable.");
    actor=manager;sourceClientId=cred.credentialId!;
  } else {
    const auth=await delegatedActor(r,e,scope);actor=auth.actor;sourceClientId=auth.sourceClientId;
  }
  await rateLimit(e,`${actor.id}:${sourceClientId}`,"api-v2",60);
  const command=async(action:string,input:Row)=>{
    const key=`app_${await sha256(`${sourceClientId}:${idempotencyKey(r)}`)}`;
    return economyCommand(e,actor,key,action,{...input,...(company?{companyId:decodeURIComponent(company[1]),sourceClientId}:{})},Math.floor(Date.now()/1000),true);
  };
  if(r.method==="GET"&&path==="/me")return json({id:actor.id,joeAuthSubject:actor.joe_auth_user_id,displayName:actor.display_name,handle:actor.username,status:actor.status});
  if(r.method==="GET"&&path==="/me/accounts")return json(await summary(e,actor));
  if(r.method==="GET"&&["/me/companies","/companies"].includes(path))return json(await all(e,"SELECT c.id,c.display_name AS name,c.state FROM economy_companies c JOIN economy_company_roles r ON r.company_id=c.id WHERE r.customer_id=? ORDER BY c.id LIMIT 100",actor.id));
  const personalTx=/^\/me\/transactions(?:\/([^/]+))?$/.exec(path);
  if(r.method==="GET"&&personalTx){const page=await personalHistory(e,actor,u.searchParams.get("before"),personalTx[1]?decodeURIComponent(personalTx[1]):undefined);if(personalTx[1]&&!page.items.length)fail("This transaction is not in your account history.","NOT_FOUND",404);return json(personalTx[1]?page.items[0]:page);}
  if(r.method==="GET"&&path==="/me/subscriptions")return json(await all(e,"SELECT s.id,s.state,s.next_charge_at AS nextChargeAt,s.paid_through AS paidThrough,p.title,p.amount_cents AS amountCents,p.interval_days AS intervalDays FROM company_subscriptions s JOIN checkout_authorizations a ON a.id=s.authorization_id JOIN company_plan_versions p ON p.id=a.plan_version_id WHERE a.customer_id=? ORDER BY s.id LIMIT 100",actor.id));
  if(r.method==="POST"&&cancellation)return json(await command("subscription.cancel",{id:decodeURIComponent(cancellation[1])}));
  if(r.method==="GET"&&path==="/receivers")return json(await lookupReceivers(e,u.searchParams.get("query")??""));
  if(company) {
    const id=decodeURIComponent(company[1]),resource=company[2]??"";await companyAppGrant(e,actor,sourceClientId,id,scope);
    if(r.method==="GET"&&resource==="")return json(await one(e,"SELECT c.id,c.display_name AS name,c.state,p.handle,p.description,a.id AS receivingId FROM economy_companies c LEFT JOIN private_company_profiles p ON p.company_id=c.id LEFT JOIN bank_receiving_accounts a ON a.company_id=c.id WHERE c.id=?",id));
    if(r.method==="PATCH"&&resource==="")return json(await command("v101.apps.profile",await readBody(r)));
    if(r.method==="GET"&&resource==="accounts")return json(await one(e,"SELECT company_id AS companyId,posted_cents AS postedCents,held_cents AS heldCents,committed_cents AS committedCents,spendable_cents AS availableCents FROM company_spending_balances WHERE company_id=?",id));
    const tx=/^transactions(?:\/([^/]+))?$/.exec(resource);
    if(r.method==="GET"&&tx){const page=await companyHistory(e,id,u.searchParams.get("before"),tx[1]?decodeURIComponent(tx[1]):undefined);if(tx[1]&&!page.items.length)fail("This company transaction was not found.","NOT_FOUND",404);return json(tx[1]?page.items[0]:page);}
    if(r.method==="POST"&&resource==="transfers")return json(await command("v101.apps.transfer",await readBody(r)),201);
    if(r.method==="GET"&&resource==="transfers")return json(await all(e,"SELECT id,recipient_kind AS recipientType,recipient_id AS recipientId,amount_cents AS amountCents,state,reference,description,ledger_id AS ledgerId,created_at AS createdAt FROM bank_company_app_transfers WHERE company_id=? AND grant_id IN (SELECT id FROM bank_company_app_grants WHERE source_client_id=? AND granted_by=?) ORDER BY created_at DESC LIMIT 50",id,sourceClientId,actor.id));
    const transfer=/^transfers\/([^/]+)$/.exec(resource);
    if(r.method==="GET"&&transfer){const row=await one(e,"SELECT t.* FROM bank_company_app_transfers t JOIN bank_company_app_grants g ON g.id=t.grant_id WHERE t.id=? AND t.company_id=? AND g.source_client_id=? AND g.granted_by=?",decodeURIComponent(transfer[1]),id,sourceClientId,actor.id);if(!row)fail("This receipt is unavailable to this app.","NOT_FOUND",404);return json(row);}
    if(resource==="products") {
      if(r.method==="GET")return json(await all(e,"SELECT p.id,p.service_id AS serviceId,p.title,p.kind,p.amount_cents AS amountCents,p.interval_days AS intervalDays,p.terms_hash AS termsHash,p.terms FROM company_plan_versions p JOIN company_services s ON s.id=p.service_id WHERE s.company_id=? AND NOT EXISTS(SELECT 1 FROM bank_fixed_plan_replacements r WHERE r.old_plan_id=p.id) ORDER BY p.version DESC LIMIT 100",id));
      if(r.method==="POST")return json(await command("v101.apps.product.create",await readBody(r)),201);
    }
    if(r.method==="POST"&&resource==="checkouts") {
      return json(await command("v101.apps.checkout.create",await readBody(r)),201);
    }
    const checkout=/^checkouts\/([^/]+)$/.exec(resource);
    if(r.method==="GET"&&checkout){const row=await one(e,"SELECT c.id,c.product_id AS productId,c.state,c.expires_at AS expiresAt,c.authorization_id AS authorizationId,o.ledger_transaction_id AS ledgerId FROM bank_api_checkouts c LEFT JOIN commerce_operations o ON o.authorization_id=c.authorization_id AND o.kind='purchase' WHERE c.id=? AND c.company_id=? AND c.source_client_id=?",decodeURIComponent(checkout[1]),id,sourceClientId);if(!row)fail("This checkout belongs to another app or company.","NOT_FOUND",404);return json({...row,state:row.state==='open'&&row.expiresAt<=Math.floor(Date.now()/1000)?"expired":row.state});}
    if(r.method==="POST"&&resource==="subscriptions")return json(await command("v101.apps.subscription.request",await readBody(r)),201);
    const replacement=/^products\/([^/]+)\/replace$/.exec(resource);
    if(r.method==="POST"&&replacement)return json(await command("v101.apps.product.replace",{...await readBody(r),oldPlanId:decodeURIComponent(replacement[1])}));
    if(r.method==="GET"&&resource==="subscriptions")return json(await all(e,"SELECT s.id,s.state,s.next_charge_at AS nextChargeAt,s.paid_through AS paidThrough,a.customer_id AS customerId,p.id AS productId,p.amount_cents AS amountCents FROM company_subscriptions s JOIN checkout_authorizations a ON a.id=s.authorization_id JOIN company_plan_versions p ON p.id=a.plan_version_id JOIN company_services v ON v.id=p.service_id WHERE v.company_id=? ORDER BY s.id LIMIT 100",id));
    const collect=/^subscriptions\/([^/]+)\/collect$/.exec(resource);
    const refund=/^payments\/([^/]+)\/refunds$/.exec(resource),refundStatus=/^refunds\/([^/]+)$/.exec(resource);
    if(r.method==="POST"&&refund){if(Object.keys(await readBody(r)).length)fail("Refunds return the full original payment to its original payer; use an empty body.","INVALID_FIELD",400);return json(await command("v101.apps.refund",{id:decodeURIComponent(refund[1])}));}
    if(r.method==="GET"&&refundStatus){const receipt=await one(e,"SELECT o.id,o.state,o.original_operation_id AS originalPaymentId,o.ledger_transaction_id AS ledgerId FROM commerce_operations o JOIN checkout_authorizations a ON a.id=o.authorization_id JOIN company_plan_versions p ON p.id=a.plan_version_id JOIN company_services s ON s.id=p.service_id WHERE o.id=? AND o.kind='refund' AND s.company_id=?",decodeURIComponent(refundStatus[1]),id);if(!receipt)fail("This refund was not found for the company.","NOT_FOUND",404);return json(receipt);}
    const cancel=/^(subscriptions|checkouts)\/([^/]+)\/cancel$/.exec(resource);
    if(r.method==="POST"&&cancel){if(Object.keys(await readBody(r)).length)fail("Cancellation accepts an empty body; a posted payment is not reversed.","INVALID_FIELD",400);return json(await command(cancel[1]==="subscriptions"?"v101.apps.subscription.cancel":"v101.apps.checkout.cancel",{id:decodeURIComponent(cancel[2])}));}
    if(r.method==="POST"&&collect){const body=await readBody(r);if(Object.keys(body).length)throw new ApiError(400,"TERMS_CHANGED","Collection accepts no amount, price or payer override.");return json(await command("v101.apps.collect",{id:decodeURIComponent(collect[1])}));}
    if(r.method==="GET"&&(resource==="events"||resource==="receipts"))return json(await all(e,"SELECT o.event_id AS id,o.kind,o.payload_json AS payload,o.created_at AS createdAt FROM economy_outbox o WHERE json_extract(o.payload_json,'$.serviceId') IN (SELECT id FROM company_services WHERE company_id=?) ORDER BY o.created_at DESC,o.event_id DESC LIMIT 50",id));
  }
  throw new ApiError(404,"NOT_FOUND","This Banking API v2 endpoint is unavailable.");
}
