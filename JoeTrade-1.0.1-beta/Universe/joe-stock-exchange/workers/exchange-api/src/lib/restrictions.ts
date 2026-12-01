import type { Env } from "../env";
import { bank } from "./banking-client";
import { HttpError } from "./http";
export async function requireTradingPermission(e: Env, customerId: string, assetId: string) {
  const rows = await bank<Array<{ scope: string; asset_id: string | null }>>(e, `/economy/restrictions/${encodeURIComponent(customerId)}`);
  if (rows.some((r) => ["trading", "all_assets"].includes(r.scope) && (!r.asset_id || r.asset_id === assetId)))
    throw new HttpError(423, "TRADING_RESTRICTED", "This asset is covered by an effective restriction. Check your Banking case notice for scope, expiry and appeal rights.");
}

export async function requireCorporatePermission(e:Env,customerId:string) {
 const rows=await bank<Array<{scope:string;asset_id:string|null}>>(e,`/economy/restrictions/${encodeURIComponent(customerId)}`);
 if (rows.some((r)=>r.scope === "corporate"&&!r.asset_id)) throw new HttpError(423,"CORPORATE_RESTRICTED","An effective restriction prevents a new formation. Your existing assets and right to respond remain recorded in Banking.");
}
