import type { Customer, Env } from "./env";
import { ApiError, sha256 } from "./http";

/** Called only after JoeAuth verifies the user's identity. Never links by email. */
export async function ensureJoeAuthMember(env: Env, profile: {sub:string;email:string;email_verified:boolean;name?:string}):Promise<Customer> {
  if(!profile.sub || profile.email_verified!==true || typeof profile.email!=="string" || !profile.email.trim())
    throw new ApiError(401,"INVALID_IDENTITY","A verified JoeAuth identity is required.");
  const existing=()=>env.DB.prepare("SELECT * FROM bank_customers WHERE joe_auth_user_id=?").bind(profile.sub).first<Customer>();
  let customer=await existing();
  if(customer && !["active","frozen"].includes(customer.status))
    throw new ApiError(403,"ACCOUNT_UNAVAILABLE","This account is suspended or closed.");
  const hash=await sha256(profile.sub),id=`member_${hash.slice(0,32)}`;
  if(!customer){
    const emailOwner=await env.DB.prepare("SELECT joe_auth_user_id FROM bank_customers WHERE email=? COLLATE NOCASE").bind(profile.email.trim()).first<{joe_auth_user_id:string|null}>();
    if(emailOwner && emailOwner.joe_auth_user_id!==profile.sub)throw new ApiError(409,"IDENTITY_LINK_REQUIRED","This email belongs to an existing account. Its identity link needs review.");
    try{
      await env.DB.batch([
        env.DB.prepare("INSERT INTO bank_customers(id,joe_auth_user_id,display_name,username,email,role,status) VALUES(?,?,?,?,?,'member','active') ON CONFLICT(joe_auth_user_id) DO NOTHING").bind(id,profile.sub,(profile.name||"Joe member").slice(0,100),`joe_${hash.slice(0,20)}`,profile.email.trim()),
        ...["transaction","flexible_deposit"].map(kind=>env.DB.prepare("INSERT OR IGNORE INTO bank_accounts(id,customer_id,account_kind) SELECT id||?,id,? FROM bank_customers WHERE joe_auth_user_id=? AND role='member'").bind(`-${kind}`,kind,profile.sub)),
      ]);
    }catch(error){if(!await existing())throw error;}
    customer=await existing();
  }
  if(!customer || !["active","frozen"].includes(customer.status))throw new ApiError(403,"ACCOUNT_UNAVAILABLE","This account is unavailable.");
  return customer;
}
