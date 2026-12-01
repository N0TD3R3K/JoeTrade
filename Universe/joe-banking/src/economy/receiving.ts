import type { Customer, Env } from "../env";
import { sha256 } from "../http";
import { seconds } from "../../../shared/economy/runtime";
import { account, add, all, one, fail, str, integer, internalAccount, post, requireManager, operator, type Context, type Input, type Row } from "./core";
import { assertNotRestricted, assertRefundRecoverable } from "./enforcement";
import { companyCommitment } from "./business";
import { companyPaymentAuthority, paymentExceptions } from "./restrictions";

export const receivingInstalled = async (e: Env) => Boolean(await one(e,"SELECT 1 FROM sqlite_master WHERE type='table' AND name='bank_receiving_accounts'"));
const publicReceiver = (r: Row) => ({ id:r.id,kind:r.kind,companyId:r.company_id,accountNumber:r.account_number,name:r.display_name,handle:r.handle,description:r.description ?? "",state:r.state });
export async function receiver(e:Env,id:number) {
  const r=await one(e,"SELECT * FROM receiving_directory WHERE id=? AND state='active'",id);
  if(!r) fail("This receiving account is unavailable. Check the account number with the company.","RECEIVER_UNAVAILABLE",404);
  return r;
}
export async function lookupReceivers(e:Env,query:string) {
  const text=query.trim(), normalized=text.replace(/[ -]/g,"").toUpperCase();
  if(text.length<2 || text.length>180) fail("Enter a company name, @handle or full receiving account number.","INVALID_FIELD",400);
  // The numeric part is the immutable routing ID: use its primary key rather
  // than transforming every account number in the directory on every keypress.
  const number=/^(JBC|JBB)(\d{10,15})$/.exec(normalized);
  if(number) return (await all(e,"SELECT * FROM receiving_directory WHERE id=? AND kind=? AND state='active'",Number(number[2]),number[1]==="JBC"?"company":"bank")).map(publicReceiver);
  const exact=await all(e,"SELECT * FROM receiving_directory WHERE state='active' AND handle=? COLLATE NOCASE ORDER BY id LIMIT 8",text.replace(/^@/,""));
  if(exact.length) return exact.map(publicReceiver);
  // Wildcards in company names are literal; no unrelated account details are disclosed.
  const escaped=text.replace(/[\\%_]/g,"\\$&");
  const handle=text.replace(/^@/,"").replace(/[\\%_]/g,"\\$&");
  return (await all(e,"SELECT * FROM receiving_directory WHERE state='active' AND (display_name LIKE ? ESCAPE '\\' OR handle LIKE ? ESCAPE '\\') ORDER BY display_name,id LIMIT 8",`%${escaped}%`,`${handle}%`)).map(publicReceiver);
}
export async function publicPaymentLink(e:Env,id:string,now=seconds()) {
  const link=await one(e,"SELECT * FROM company_payment_links WHERE id=? AND state='active' AND (expires_at IS NULL OR expires_at>?)",id,now);
  if(!link) fail("This payment link is expired or unavailable. Ask the company for a current link.","PAYMENT_LINK_UNAVAILABLE",404);
  return {id:link.id,title:link.title,terms:link.terms,amountCents:link.amount_cents,termsHash:link.terms_hash,expiresAt:link.expires_at,receiver:publicReceiver(await receiver(e,link.receiving_id))};
}
export async function previewDirectPayment(e:Env,actor:Customer,b:Input,now=seconds()) {
  await account(e,actor.id);
  let request:Row|null=null;
  if(b.requestId!=null){
    request=await one(e,"SELECT * FROM delegated_payment_requests WHERE id=? AND customer_id=?",str(b.requestId),actor.id);
    if(!request || request.expires_at<=now)fail("This payment request is expired or unavailable for your account.","PAYMENT_REQUEST_UNAVAILABLE",404);
    if(await one(e,"SELECT 1 FROM direct_payments WHERE delegated_request_id=?",request.id))fail("This payment request has already been paid. Keep the original receipt.","PAYMENT_REQUEST_PAID");
    if(b.linkId || b.kind==="owner_funding" || (b.receivingId!=null&&b.receivingId!==request.receiving_id) || (b.amountCents!=null&&b.amountCents!==request.amount_cents) || (b.description!=null&&b.description!==request.description) || (b.reference!=null&&b.reference!==request.reference))fail("The source app's payment request cannot be changed.","TERMS_CHANGED");
    b={receivingId:request.receiving_id,amountCents:request.amount_cents,description:request.description,reference:request.reference};
  }
  let target:Row,amount:number,description:string,terms="",linkId:string|null=null;
  if(b.reference!=null && (typeof b.reference!=="string" || b.reference.trim().length>180))fail("Keep the original order or bank reference within 180 characters.","INVALID_FIELD",400);
  const reference=typeof b.reference === "string" ? b.reference.trim() : "";
  if(typeof b.linkId === "string" && b.linkId) {
    const link=await publicPaymentLink(e,b.linkId,now);target=await receiver(e,link.receiver.id);amount=link.amountCents;description=link.title;terms=link.terms;linkId=link.id;
    if(b.amountCents!=null && b.amountCents!==amount) fail("A fixed-price payment link cannot be changed.","TERMS_CHANGED");
  } else {
    target=await receiver(e,integer(b.receivingId,"receiving account",1));
    amount=integer(b.amountCents,"payment",1);description=str(b.description,"service or payment purpose",500);
  }
  const kind=b.kind === "owner_funding" ? "owner_funding" : target.kind === "bank" ? "bank_manual" : "service";
  if(kind === "owner_funding") {
    if(linkId || target.kind!=="company" || !await one(e,"SELECT 1 FROM private_company_profiles WHERE company_id=? AND owner_id=?",target.company_id,actor.id)) fail("Only the private-company owner may add personal operating funds through this action.","OWNER_REQUIRED",403);
    await requireManager({e,actor,now} as Context,target.company_id);
  }
  if(target.kind === "bank") {
    if(!reference) fail("Include the loan, tax, service or support reference for the bank's manual review.");
    if(!await one(e,"SELECT 1 FROM bank_reserve_initializations WHERE singleton=1")) fail("Bank receiving is unavailable until the reserve is initialized.","RESERVE_REQUIRED");
  }
  const baseHash=await sha256(JSON.stringify({payer:actor.id,receiver:publicReceiver(target),amount,description,reference,kind,linkId,terms}));
  if(request && request.terms_hash!==baseHash)fail("Receiving account details changed. Ask the source app for a new request.","TERMS_CHANGED");
  const termsHash=request?await sha256(`${baseHash}:${request.id}`):baseHash;
  return {receiver:publicReceiver(target),amountCents:amount,description,reference,kind,linkId,terms,termsHash,requestId:request?.id??null,sourceApp:request?.source_app??null,
    notice:target.kind === "bank" ? "Manual bank payment: money is reserved for review. This does not automatically settle a loan, tax bill or subscription. Keep the receipt." : kind === "owner_funding" ? "Your personal cash becomes company operating cash. It is not service revenue, a stock purchase or an automatic right to withdraw company funds." : "One-time company service payment. The company receives operating cash immediately; retain your receipt and agreed service/refund terms."};
}
export async function receivingAction(c:Context,action:string,b:Input):Promise<unknown> {
  if(action === "private.create") {
    await account(c.e,c.actor.id);await assertNotRestricted(c,"member",c.actor.id,"corporate");
    const name=str(b.name,"company name",120),handle=str(b.handle,"public company handle",40).toLowerCase(),description=str(b.description,"public company description",1200);
    if(!/^[a-z][a-z0-9-]{2,39}$/.test(handle) || /^(joe-?bank(ing)?|bank|admin|support|system)$/.test(handle)) fail("Choose a 3–40 character public handle starting with a letter; use letters, numbers and hyphens.");
    if(/\bjoe\s*bank(?:ing)?\b/i.test(name)) fail("Choose a company name distinct from Joe Banking.");
    if(b.consent!==true) fail("Confirm that this creates a separate zero-balance company account without a listing or new J$.","CONSENT_REQUIRED");
    if(await one(c.e,"SELECT 1 FROM economy_companies WHERE display_name=? COLLATE NOCASE",name)) fail("A company with this name already exists. Use a distinct business name.");
    if(await one(c.e,"SELECT 1 FROM private_company_profiles WHERE handle=? COLLATE NOCASE",handle)) fail("This public company handle is already in use.");
    const id=`private_${c.id}`;
    add(c,"INSERT INTO economy_companies(id,exchange_asset_id,state,display_name) VALUES(?,?,'active',?)",id,id,name);
    internalAccount(c,`company:${id}:operating`,"company_operating",id);
    add(c,"INSERT INTO economy_company_roles(company_id,customer_id,role) VALUES(?,?,'manager')",id,c.actor.id);
    add(c,"INSERT INTO private_company_profiles(company_id,owner_id,handle,description,created_at) VALUES(?,?,?,?,?)",id,c.actor.id,handle,description,c.now);
    return {id,state:"created",reason:"Your private company is ready with a zero-balance operating account. No shares, listing, frozen capital or new currency were created."};
  }
  if(action === "paylink.create") {
    const companyId=str(b.companyId);await requireManager(c,companyId);
    const receiving=await one(c.e,"SELECT id FROM bank_receiving_accounts WHERE company_id=?",companyId);
    if(!receiving) fail("Initialize the company's receiving account first.");
    const title=str(b.title,"service name",180),terms=str(b.terms,"service, delivery and refund terms",4000),amount=integer(b.amountCents,"fixed service price",1),expires=b.expiresAt==null?null:integer(b.expiresAt,"link expiry",c.now+60);
    const id=crypto.randomUUID().replaceAll("-",""),hash=await sha256(JSON.stringify({companyId,title,terms,amount,expires}));
    add(c,"INSERT INTO company_payment_links(id,company_id,receiving_id,title,terms,amount_cents,terms_hash,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?)",id,companyId,receiving.id,title,terms,amount,hash,c.actor.id,c.now,expires);
    return {id,state:"created",url:`${c.e.APP_ORIGIN}/pay/${id}`};
  }
  if(action === "paylink.disable") {
    const link=await one(c.e,"SELECT * FROM company_payment_links WHERE id=?",str(b.id));if(!link)fail("Select an existing payment link.");await requireManager(c,link.company_id);
    if(link.state === "active")add(c,"UPDATE company_payment_links SET state='disabled' WHERE id=?",link.id);
    return {id:link.id,state:"disabled"};
  }
  if(action === "direct.pay") {
    const preview=await previewDirectPayment(c.e,c.actor,b,c.now);
    if(b.consent!==true || b.termsHash!==preview.termsHash) fail("Review the exact receiving account, amount and purpose before confirming.","TERMS_CHANGED");
    const payer=await account(c.e,c.actor.id);
    if(payer.available_cents<preview.amountCents) fail("Available cash does not cover this payment and existing holds.","INSUFFICIENT_FUNDS");
    const destination=preview.receiver.kind === "bank" ? "economy-reserve" : `company:${preview.receiver.companyId}:operating`;
    const ledger=post(c,"receiving-payment","receiving_payment",`${preview.receiver.name}: ${preview.description}`,[{account:payer.id,amount:-preview.amountCents},{account:destination,amount:preview.amountCents}]);
    add(c,"INSERT INTO direct_payments(id,payer_id,receiving_id,company_id,kind,amount_cents,description,reference,terms_hash,payment_link_id,ledger_id,created_at,delegated_request_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",c.id,c.actor.id,preview.receiver.id,preview.receiver.companyId,preview.kind,preview.amountCents,preview.description,preview.reference,preview.termsHash,preview.linkId,ledger,c.now,preview.requestId);
    return {id:c.id,state:"paid",amountCents:preview.amountCents,accountNumber:preview.receiver.accountNumber,recipient:preview.receiver.name,kind:preview.kind,reason:preview.receiver.kind === "bank" ? "The bank received your payment for manual review. Your loan or bill is not automatically marked paid. Keep this receipt." : "Payment completed into the company's operating account. Keep this receipt."};
  }
  if(action === "direct.bank_review") {
    operator(c.actor);await assertNotRestricted(c,"member",c.actor.id,"administrative");
    const payment=await one(c.e,"SELECT id FROM direct_payments WHERE id=? AND kind='bank_manual'",str(b.id));if(!payment)fail("Select a manual bank receipt.");
    add(c,"INSERT INTO bank_payment_reviews(id,payment_id,reviewed_by,note,created_at) VALUES(?,?,?,?,?)",c.id,payment.id,c.actor.id,str(b.note,"review note and original receipt reference",4000),c.now);
    return {id:payment.id,state:"reviewed",reason:"Review note recorded. Cash remains protected; no debt was silently marked paid."};
  }
  if(action === "direct.refund") {
    const payment=await one(c.e,"SELECT * FROM direct_payments WHERE id=?",str(b.id));if(!payment)fail("Select the original payment.");
    if(payment.kind === "owner_funding")fail("Owner operating contributions are not customer purchases. Capital withdrawals or liquidation require their own approved terms.");
    const source=`${payment.id}:refund`;
    if(payment.kind === "bank_manual") {operator(c.actor);await assertNotRestricted(c,"member",c.actor.id,"administrative");}
    else await companyPaymentAuthority(c,payment.company_id,source);
    await assertRefundRecoverable(c,payment.ledger_id);
    const prior=await one(c.e,"SELECT * FROM direct_payment_refunds WHERE payment_id=?",payment.id);
    if(prior?.state === "paid")return {id:prior.id,state:"paid"};
    if(!prior) {
      add(c,"INSERT INTO direct_payment_refunds(id,payment_id,amount_cents,reason,authorized_by,created_at,state) VALUES(?,?,?,?,?,?,'pending')",source,payment.id,payment.amount_cents,str(b.reason,"refund reason",2000),c.actor.id,c.now);
      if(payment.company_id)companyCommitment(c,payment.company_id,"refund",source,payment.amount_cents);
    }
    const payee=await one(c.e,"SELECT a.* FROM account_balances a JOIN bank_customers u ON u.id=a.customer_id WHERE a.customer_id=? AND a.account_kind='transaction' AND u.status='active' AND (u.role='member' OR u.joe_auth_user_id IS NOT NULL)",payment.payer_id);
    const payer=await one(c.e,payment.company_id?"SELECT * FROM company_spending_balances WHERE company_id=?":"SELECT * FROM account_balances WHERE id='economy-reserve'",...(payment.company_id?[payment.company_id]:[]));
    const exceptions=payment.company_id?await paymentExceptions(c,payment.company_id,source,payment.amount_cents):[];
    if(!payee || !payer || payer.available_cents<payment.amount_cents || !exceptions)return {id:source,state:"pending",reason:"The original payer remains owed this refund; funding, recipient access or an exact payment exception is required."};
    post(c,"direct-refund","receiving_refund","Original receiving-account payment refund",[{account:payer.id,amount:-payment.amount_cents},{account:payee.id,amount:payment.amount_cents}],payment.company_id?`refund:${source}`:undefined,undefined,exceptions,undefined,undefined,source);
    return {id:source,state:"paid"};
  }
  fail("Unknown receiving-account action.","NOT_FOUND",404);
}
export async function receivingMemberView(e:Env,actor:Customer) {
  await account(e,actor.id);
  return {bank:publicReceiver((await one(e,"SELECT * FROM receiving_directory WHERE kind='bank'"))!),
    payments:await all(e,"SELECT p.*,d.account_number,d.display_name AS recipient_name,r.state AS refund_state FROM direct_payments p JOIN receiving_directory d ON d.id=p.receiving_id LEFT JOIN direct_payment_refunds r ON r.payment_id=p.id WHERE p.payer_id=? ORDER BY p.created_at DESC,p.id DESC LIMIT 100",actor.id)};
}
export async function receivingCompanyView(e:Env,actor:Customer,companyId:string) {
  if(!await one(e,"SELECT 1 FROM economy_company_roles WHERE company_id=? AND customer_id=?",companyId,actor.id))fail("A company manager is required.","MANAGER_REQUIRED",403);
  return {receiver:publicReceiver((await one(e,"SELECT * FROM receiving_directory WHERE company_id=?",companyId))!),
    canFund:Boolean(await one(e,"SELECT 1 FROM private_company_profiles WHERE company_id=? AND owner_id=?",companyId,actor.id)),
    privateCompany:Boolean(await one(e,"SELECT 1 FROM private_company_profiles WHERE company_id=?",companyId)),
    links:(await all(e,"SELECT * FROM company_payment_links WHERE company_id=? ORDER BY created_at DESC,id",companyId)).map(l=>({...l,url:`${e.APP_ORIGIN}/pay/${l.id}`})),
    payments:await all(e,"SELECT p.*,u.display_name AS payer_name,r.state AS refund_state FROM direct_payments p JOIN bank_customers u ON u.id=p.payer_id LEFT JOIN direct_payment_refunds r ON r.payment_id=p.id WHERE p.company_id=? ORDER BY p.created_at DESC,p.id DESC LIMIT 100",companyId)};
}
export async function bankIncomingView(e:Env,actor:Customer) {
  operator(actor);await assertNotRestricted({e,now:seconds()},"member",actor.id,"administrative");
  const payments=await all(e,"SELECT p.*,u.display_name AS payer_name,r.state AS refund_state FROM direct_payments p JOIN bank_customers u ON u.id=p.payer_id LEFT JOIN direct_payment_refunds r ON r.payment_id=p.id WHERE p.kind='bank_manual' ORDER BY p.created_at DESC,p.id DESC LIMIT 100");
  for(const p of payments)p.reviews=await all(e,"SELECT note,reviewed_by,created_at FROM bank_payment_reviews WHERE payment_id=? ORDER BY created_at,id",p.id);
  return {receiver:publicReceiver((await one(e,"SELECT * FROM receiving_directory WHERE kind='bank'"))!),unallocatedCents:(await one(e,"SELECT amount_cents FROM unallocated_bank_receipts"))!.amount_cents,payments};
}
