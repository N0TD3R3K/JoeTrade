import type { Customer, Env } from "./env";
import { ApiError, sha256 } from "./http";

/** Staff privileges do not remove a verified person's personal membership. */
export function isPersonalMember(customer: {role:string;joe_auth_user_id?:string|null}) {
  return customer.role === "member" || Boolean(customer.joe_auth_user_id);
}

export async function ensurePersonalAccounts(env: Env, customer: Customer) {
  if (!isPersonalMember(customer) || !["active", "frozen"].includes(customer.status)) return;
  const existing = await env.DB.prepare("SELECT COUNT(*) AS n FROM bank_accounts WHERE customer_id=? AND account_kind IN ('transaction','flexible_deposit')").bind(customer.id).first<{n:number}>();
  if (existing?.n === 2) return;
  await env.DB.batch(["transaction", "flexible_deposit"].map(kind =>
    env.DB.prepare("INSERT OR IGNORE INTO bank_accounts(id,customer_id,account_kind) VALUES(?,?,?)")
      .bind(`${customer.id}-${kind}`, customer.id, kind),
  ));
}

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
      ]);
    }catch(error){if(!await existing())throw error;}
    customer=await existing();
  }
  if(!customer || !["active","frozen"].includes(customer.status))throw new ApiError(403,"ACCOUNT_UNAVAILABLE","This account is unavailable.");
  await ensurePersonalAccounts(env, customer);
  return customer;
}
