/** Internal authority only; no route accepts or serializes these handles. */
import type { Env } from "../env";
import { HttpError } from "./http";
export interface TickChildAuthority {
  readonly parentId:string;
  readonly fillId:string;
  readonly exchangeOperationId:string;
  readonly lockOwner:string;
  readonly leaseToken:string|null;
}
const issued = new WeakSet<object>();
export function acquireFinancialLock(e:Env, operationId:string) {
  return e.DB.prepare("INSERT INTO financial_mutex(id,operation_id) VALUES('market',?)").bind(operationId);
}
export function releaseFinancialLock(e:Env, operationId:string) {
  // A child must never release the parent's lock.
  return e.DB.prepare("DELETE FROM financial_mutex WHERE operation_id=?").bind(operationId);
}
async function ownedIntent(e:Env,parentId:string,fillId:string,operationId:string,now:number) {
  const row=await e.DB.prepare(`SELECT b.market_tick_id AS lock_owner,b.lease_token,i.exchange_operation_id FROM market_batches_v101 b
    JOIN market_fill_intents_v101 i ON i.parent_id=b.id JOIN financial_mutex m ON m.id='market' AND m.operation_id=b.market_tick_id
    WHERE b.id=? AND i.id=? AND b.state='settling' AND b.lease_expires_at>?
      AND i.state IN ('planned','bank_pending','bank_committed')`).bind(parentId,fillId,now)
    .first<{lock_owner:string;lease_token:string|null;exchange_operation_id:string|null}>();
  if(!row || !row.lock_owner.startsWith("tick_v101_") || (row.exchange_operation_id!==null&&row.exchange_operation_id!==operationId))
    throw new HttpError(409,"TICK_AUTHORITY_UNAVAILABLE","The parent tick does not own a current recoverable fill lease.");
  return row;
}
export async function authorizeTickChild(e:Env,parentId:string,fillId:string,exchangeOperationId:string,now=Math.floor(Date.now()/1000)):Promise<TickChildAuthority> {
  if(!/^exchange_[a-f0-9]{64}$/.test(exchangeOperationId))throw new HttpError(400,"INVALID_OPERATION","Use the immutable financial operation reference.");
  const row=await ownedIntent(e,parentId,fillId,exchangeOperationId,now);
  const authority=Object.freeze({parentId,fillId,exchangeOperationId,lockOwner:row.lock_owner,leaseToken:row.lease_token});
  issued.add(authority);return authority;
}
export async function assertTickChild(e:Env,authority:TickChildAuthority,operationId:string,now=Math.floor(Date.now()/1000)) {
  if(!authority || !issued.has(authority) || authority.exchangeOperationId!==operationId)
    throw new HttpError(403,"INTERNAL_TICK_AUTHORITY_REQUIRED","Only the internal tick can authorize its planned settlement child.");
  const row=await ownedIntent(e,authority.parentId,authority.fillId,operationId,now);
  if(row.lock_owner!==authority.lockOwner||row.lease_token!==authority.leaseToken)throw new HttpError(409,"TICK_AUTHORITY_UNAVAILABLE","The tick owner changed.");
}
/** Stage 2 calls only inside the same batch that creates the financial child. */
export async function bindTickChild(e:Env,authority:TickChildAuthority,operationId:string,now=Math.floor(Date.now()/1000)) {
  await assertTickChild(e,authority,operationId,now);
  return e.DB.prepare(`UPDATE market_fill_intents_v101 SET exchange_operation_id=? WHERE id=? AND parent_id=?
    AND (exchange_operation_id IS NULL OR exchange_operation_id=?)`).bind(operationId,authority.fillId,authority.parentId,operationId);
}
export async function guardTickRecovery(e:Env,lockOwner:string) {
  if(!lockOwner.startsWith("tick_v101_"))return;
  const parent=await e.DB.prepare("SELECT id,state FROM market_batches_v101 WHERE market_tick_id=?").bind(lockOwner).first<{id:string;state:string}>();
  if(!parent)throw new HttpError(423,"TICK_RECOVERY_REQUIRED","The tick lock needs explicit reconciliation.");
  const pending=await e.DB.prepare("SELECT 1 FROM market_fill_intents_v101 WHERE parent_id=? AND state NOT IN ('complete','failed') LIMIT 1").bind(parent.id).first();
  if(pending || !["complete","failed"].includes(parent.state))
    throw new HttpError(423,"TICK_RECOVERY_REQUIRED","Recover the parent tick and its financial children before releasing its lock.");
}
/** Run inside the child's write batch, fencing a worker replaced after expiry. */
export function tickLeaseFence(e:Env,a:TickChildAuthority,phase:string) {
  if(!issued.has(a)||!a.leaseToken)throw new HttpError(403,"INTERNAL_TICK_AUTHORITY_REQUIRED","A versioned worker lease is required.");
  return e.DB.prepare("INSERT INTO market_lease_assertions(parent_id,phase,lease_token) VALUES(?,?,?) ON CONFLICT(parent_id,phase) DO UPDATE SET lease_token=excluded.lease_token").bind(a.parentId,phase,a.leaseToken);
}
