import type { Customer, Env } from "../env";
import { isPersonalMember } from "../membership";
import type { CompanyView } from "../../../shared/economy/runtime";
import { ApiError } from "../http";
import { all, one, fail } from "./core";
import { receivingInstalled } from "./receiving";
const tokens = new Map<string, { token: string; expires: number }>();
/** Actor identity is obtained from the Banking session, never a browser query. */
export async function ownershipRequest<T>(e: Env, actor: Customer, registrationId?: string, operation?: { path: string; body?: unknown; key?: string }): Promise<T> {
  if (!isPersonalMember(actor) || actor.status !== "active")
    throw new ApiError(403, "MEMBER_REQUIRED", "Use an active Banking member account.");
  if (!e.JOESE_API_URL)
    throw new ApiError(503, "OWNERSHIP_UNAVAILABLE", "The company ownership service is not configured.");
  const origin = new URL(e.JOESE_API_URL);
  const local = e.ENVIRONMENT === "local" && e.ALLOW_LOCAL_DEMO === "true" &&
    ["localhost", "127.0.0.1"].includes(origin.hostname);
  if (!local && (origin.protocol !== "https:" || !actor.joe_auth_user_id))
    throw new ApiError(503, "IDENTITY_LINK_REQUIRED", "A secure JoeAuth company connection is required.");
  const headers: Record<string, string> = {};
  if (local && (e.JOESE_LOCAL_SERVICE_SECRET?.length ?? 0) >= 32) {
    headers["x-local-service-secret"] = e.JOESE_LOCAL_SERVICE_SECRET!;
  } else {
    const id = e.JOEAUTH_SERVICE_CLIENT_ID, secret = e.JOEAUTH_SERVICE_CLIENT_SECRET;
    if (!id || !secret)
      throw new ApiError(503, "OWNERSHIP_UNAVAILABLE", "Banking's company service identity is not configured.");
    const cacheKey = `${e.JOEAUTH_ISSUER}:${id}`;
    let t = tokens.get(cacheKey);
    if (!t || t.expires <= Date.now() + 30000) {
      let response: Response;
      try {
        response = await fetch(`${e.JOEAUTH_ISSUER}/api/oauth/token`, {
          method: "POST", body: new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: secret, scope: "app:service" }),
          redirect: "manual", signal: AbortSignal.timeout(5000),
        });
      } catch { throw new ApiError(503, "OWNERSHIP_UNAVAILABLE", "Company service authentication is unavailable."); }
      if (!response.ok) throw new ApiError(503, "OWNERSHIP_UNAVAILABLE", "Company service authentication is unavailable.");
      const data = await response.json() as { access_token: string; expires_in: number };
      if (!data.access_token || !Number.isFinite(data.expires_in))
        throw new ApiError(503, "OWNERSHIP_UNAVAILABLE", "Company service authentication returned an invalid response.");
      t = { token: data.access_token, expires: Date.now() + Math.min(data.expires_in, 3600) * 1000 };
      tokens.set(cacheKey, t);
    }
    headers.authorization = `Bearer ${t.token}`;
  }
  if (operation && !/^acquisitions(?:\/[A-Za-z0-9_-]+\/(?:consent|settle|cancel))?$/.test(operation.path)) throw new ApiError(404, "NOT_FOUND", "Unknown company workflow.");
  const url = new URL(operation ? `/internal/banking/${operation.path}` : registrationId ? "/internal/banking/company-registration" : "/internal/banking/companies", origin);
  url.searchParams.set("customerId", actor.id);
  if (actor.joe_auth_user_id) url.searchParams.set("subject", actor.joe_auth_user_id);
  if (registrationId) url.searchParams.set("companyId", registrationId);
  let response: Response;
  try {
    response = await fetch(url, { method: operation?.body === undefined ? "GET" : "POST",
      headers: { ...headers, ...(operation?.body === undefined ? {} : { "content-type": "application/json", "idempotency-key": operation.key ?? "" }) },
      body: operation?.body === undefined ? undefined : JSON.stringify(operation.body), redirect: "manual", signal: AbortSignal.timeout(20000) });
  } catch { throw new ApiError(503, "OWNERSHIP_UNAVAILABLE", "Company ownership could not be reached. No money was moved."); }
  let result: { data: T; error?: { code: string; message: string } };
  try { result = await response.json(); }
  catch { throw new ApiError(503, "OWNERSHIP_UNAVAILABLE", "The ownership service returned an unexpected response."); }
  if (!response.ok) throw new ApiError(response.status >= 500 ? 503 : response.status,
    result.error?.code ?? "OWNERSHIP_UNAVAILABLE", result.error?.message ?? "Company ownership is unavailable.");
  return result.data;
}
export async function memberCompanies(e: Env, actor: Customer,
  report: (e: Env, companyId: string, actorId: string) => Promise<CompanyView["bank"]>,
): Promise<CompanyView[]> {
  const companies = await ownershipRequest<CompanyView[]>(e, actor);
  for (const company of companies) {
    try { company.bank = await report(e, company.id, actor.id); }
    catch (error) {
      company.bank = null;
      company.bankError = error instanceof Error ? error.message : "Company banking is unavailable.";
    }
  }
  return [...await privateCompanyViews(e,actor,report),...companies];
}

async function privateCompanyViews(e:Env,actor:Customer,report:(e:Env,id:string,actorId:string)=>Promise<CompanyView["bank"]>):Promise<CompanyView[]> {
  if(!await receivingInstalled(e))return [];
  const rows=await all(e,"SELECT c.*,p.handle,u.display_name AS owner_name FROM private_company_profiles p JOIN economy_companies c ON c.id=p.company_id JOIN bank_customers u ON u.id=p.owner_id WHERE p.owner_id=? OR EXISTS(SELECT 1 FROM economy_company_roles r WHERE r.company_id=c.id AND r.customer_id=?) ORDER BY c.display_name",actor.id,actor.id);
  return Promise.all(rows.map(async(c)=>({id:c.id,ticker:"PRIVATE",name:c.display_name,companyKind:"private" as const,ownerName:c.owner_name,handle:c.handle,canPublish:false,canManage:Boolean(await one(e,"SELECT 1 FROM economy_company_roles WHERE company_id=? AND customer_id=?",c.id,actor.id)),shareholders:[],marketCapCents:0,weeklyChangePercent:null,bank:await report(e,c.id,actor.id)})));
}
export async function companyWorkspaceIndex(e:Env,actor:Customer,report:(e:Env,id:string,actorId:string)=>Promise<CompanyView["bank"]>) {
  if(actor.role!=="member" || actor.status!=="active")fail("Use an active member identity.","MEMBER_REQUIRED",403);
  try{return {companies:await memberCompanies(e,actor,report),exchangeUnavailable:null};}
  catch(error){if(!(error instanceof ApiError) || error.status<500)throw error;return {companies:await privateCompanyViews(e,actor,report),exchangeUnavailable:error.message};}
}
