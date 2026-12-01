import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Customer, Env } from "./env";
import { ApiError, idempotencyKey, json, readBody, sha256 } from "./http";
import { summary, rateLimit } from "./banking";
import { account, fail, one, q, type Row } from "./economy/core";
import { lookupReceivers, previewDirectPayment, receivingMemberView } from "./economy/receiving";
import {companyAppScopes} from "./economy/app-access";
const keysets = new Map<string,ReturnType<typeof createRemoteJWKSet>>();
export const delegationScopes = [
 {scope_key:"bank:balance:read",display_name:"Read your Banking balance",description:"Read your own posted, held and available fictional J$ balance."},
 {scope_key:"bank:receipts:read",display_name:"Read your company and bank payment receipts",description:"Read your own receiving-account payment receipts."},
 {scope_key:"bank:payments:request",display_name:"Request a Banking payment confirmation",description:"Find public company accounts and prepare a one-time checkout. You must separately confirm payment in Banking."},
 ...["bank:account:read","bank:transactions:read","bank:companies:read","bank:subscriptions:cancel",...companyAppScopes].map(scope=>({scope_key:scope,display_name:scope,description:scope.startsWith("bank:company:")?"Selected company field/action. A separate native Banking company grant is also required; no generic account or operator authority.":scope==="bank:subscriptions:cancel"?"Cancel your own future fixed-subscription charges; cannot accept a new charge.":"Read only the authorizing member's selected account data through Banking API v2."})),
];
/** Dedicated delegated-token verification; never accepts an ordinary OAuth/app token. */
export async function delegatedActor(r:Request,e:Env,required:string) {
 if(r.headers.has("origin"))throw new ApiError(403,"SERVER_ONLY","Use the source app's server connection.");
 if(!e.JOEAUTH_CLIENT_ID || !e.JOEAUTH_CLIENT_SECRET)throw new ApiError(503,"DELEGATION_NOT_CONFIGURED","Banking delegation is not configured.");
 const token=(r.headers.get("authorization")??"").replace(/^Bearer /,"");
 let payload;
 try {
  let keys=keysets.get(e.JOEAUTH_ISSUER);if(!keys){keys=createRemoteJWKSet(new URL(`${e.JOEAUTH_ISSUER}/.well-known/jwks.json`));keysets.set(e.JOEAUTH_ISSUER,keys);}
  const verified=await jwtVerify(token,keys,{issuer:e.JOEAUTH_ISSUER,audience:[e.JOEAUTH_CLIENT_ID,...(e.JOEAUTH_APP_SLUG?[e.JOEAUTH_APP_SLUG]:[])],algorithms:["EdDSA"],requiredClaims:["sub","iat","exp","jti"],clockTolerance:5});
  payload=verified.payload;const act=payload.act as {sub?:unknown;client_id?:unknown}|undefined;
  if(verified.protectedHeader.typ!=="delegated+jwt" || !verified.protectedHeader.kid || payload.token_type!=="delegated" || typeof payload.aud!=="string" || !payload.sub || typeof payload.jti!=="string" || typeof payload.iat!=="number" || typeof payload.exp!=="number" || payload.iat>Date.now()/1000+5 || payload.exp<=payload.iat || payload.exp-payload.iat>3600 || !act || typeof act.sub!=="string" || !act.sub || (act.client_id!=null && typeof act.client_id!=="string") || (payload.target_client_id!=null && payload.target_client_id!==e.JOEAUTH_CLIENT_ID))throw new Error();
 }catch{throw new ApiError(401,"INVALID_DELEGATION","A valid JoeAuth delegated token for Joe Banking is required.");}
 if(!String(payload.scope??"").split(/\s+/).includes(required))throw new ApiError(403,"INSUFFICIENT_SCOPE",`This action requires ${required}.`);
 // Check revocation, live member status, source blacklist and target scope configuration.
 let live:Record<string,unknown>;
 try {
  const response=await fetch(`${e.JOEAUTH_ISSUER}/api/delegation/introspect`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({client_id:e.JOEAUTH_CLIENT_ID,client_secret:e.JOEAUTH_CLIENT_SECRET,token}),redirect:"manual",signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw new Error();live=await response.json();
 }catch{throw new ApiError(503,"DELEGATION_UNAVAILABLE","JoeAuth authorization could not be rechecked. No money was moved.");}
 if(live.active!==true || live.sub!==payload.sub || live.jti!==payload.jti)throw new ApiError(401,"DELEGATION_REVOKED","This delegated authorization is not active.");
 if(typeof live.scope==="string"&&!live.scope.split(/\s+/).includes(required))throw new ApiError(403,"INSUFFICIENT_SCOPE","This permission was removed from the live JoeAuth grant.");
 const actor=await one<Customer>(e,"SELECT * FROM bank_customers WHERE joe_auth_user_id=? AND (role='member' OR joe_auth_user_id IS NOT NULL) AND status='active'",payload.sub);
 if(!actor)throw new ApiError(403,"ACCOUNT_NOT_LINKED","Open Joe Banking once to link your active JoeAuth account before using this API.");
 const act=payload.act as {sub:string;client_id?:string};
 return {actor,sourceApp:act.sub,sourceClientId:act.client_id??act.sub};
}
export async function paymentRequestView(e:Env,actor:Customer,id:string,now=Math.floor(Date.now()/1000)):Promise<Row> {
 const request=await one(e,"SELECT * FROM delegated_payment_requests WHERE id=? AND customer_id=?",id,actor.id);
 if(!request)fail("This payment request is unavailable for your account.","NOT_FOUND",404);
 const paid=await one(e,"SELECT p.id,r.state AS refund_state FROM direct_payments p LEFT JOIN direct_payment_refunds r ON r.payment_id=p.id WHERE p.delegated_request_id=?",id);
 return {...request,paidReceiptId:paid?.id??null,refundState:paid?.refund_state??null,expired:request.expires_at<=now};
}
export async function handleDelegated(r:Request,e:Env):Promise<Response|null> {
 const u=new URL(r.url);if(!u.pathname.startsWith("/v1/delegated/"))return null;
 const path=u.pathname.slice("/v1/delegated/".length);
 const scope=path==="balance"?"bank:balance:read":path==="receipts"?"bank:receipts:read":"bank:payments:request";
 const {actor,sourceApp,sourceClientId}=await delegatedActor(r,e,scope);
 await rateLimit(e,`${actor.id}:${sourceClientId}`,"delegated",60);
 if(r.method==="GET" && path==="balance")return json(await summary(e,actor));
 if(r.method==="GET" && path==="receipts")return json((await receivingMemberView(e,actor)).payments);
 if(r.method==="GET" && path==="receivers")return json(await lookupReceivers(e,u.searchParams.get("query")??""));
 if(r.method==="GET" && /^payment-requests\/[a-f0-9]{32}$/.test(path)) {
  const request=await paymentRequestView(e,actor,path.split("/")[1]);
  if(request.source_client_id!==sourceClientId)fail("This request is unavailable to this source app.","NOT_FOUND",404);
  return json({id:request.id,state:request.refundState==="paid"?"refunded":request.paidReceiptId?"paid":request.expired?"expired":"awaiting_member_confirmation",receiptId:request.paidReceiptId,refundState:request.refundState,amountCents:request.amount_cents});
 }
 if(r.method==="POST" && path==="payment-requests") {
  const body=await readBody(r),key=idempotencyKey(r);await account(e,actor.id);
  const requestHash=await sha256(JSON.stringify([body.receivingId,body.amountCents,body.description,body.reference??""]));
  const prior=await one(e,"SELECT * FROM delegated_payment_requests WHERE customer_id=? AND source_client_id=? AND request_key=?",actor.id,sourceClientId,key);
  const result=(id:string)=>({id,state:"awaiting_member_confirmation",checkoutUrl:`${e.APP_ORIGIN}/pay/request/${id}`});
  if(prior){if(prior.request_hash!==requestHash)fail("This request key was used with different payment details.","IDEMPOTENCY_CONFLICT");return json(result(prior.id));}
  const preview=await previewDirectPayment(e,actor,{receivingId:body.receivingId,amountCents:body.amountCents,description:body.description,reference:body.reference},Math.floor(Date.now()/1000));
  const id=crypto.randomUUID().replaceAll("-",""),now=Math.floor(Date.now()/1000);
  try{await q(e,"INSERT INTO delegated_payment_requests(id,customer_id,source_app,source_client_id,receiving_id,amount_cents,description,reference,terms_hash,created_at,expires_at,request_key,request_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",id,actor.id,sourceApp,sourceClientId,preview.receiver.id,preview.amountCents,preview.description,preview.reference,preview.termsHash,now,now+600,key,requestHash).run();}
  catch(error){const saved=await one(e,"SELECT id,request_hash FROM delegated_payment_requests WHERE customer_id=? AND source_client_id=? AND request_key=?",actor.id,sourceClientId,key);if(saved?.request_hash===requestHash)return json(result(saved.id));if(saved)fail("This request key was used with different payment details.","IDEMPOTENCY_CONFLICT");throw error;}
  return json(result(id),201);
 }
 fail("Unknown delegated Banking endpoint.","NOT_FOUND",404);
}
