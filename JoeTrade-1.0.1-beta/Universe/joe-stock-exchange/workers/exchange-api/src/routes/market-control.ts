import type {Env} from "../env";
import {requireOperator} from "../lib/auth";
import {json,HttpError,readJson} from "../lib/http";
import {marketModel,continueMarketCutover} from "../lib/market-model";
import {bank} from "../lib/banking-client";
import {execute,s} from "../lib/financial-operations";
import {marketTradingStatus,newYorkMarketParts} from "@joese/market-rules";
export async function handleMarketControl(r:Request,u:URL,e:Env) {
  if(u.pathname!=="/v1/console/market-model")return null;
  const user=await requireOperator(r,e);
  if(r.method==="GET") {
    const model=await marketModel(e),health=await e.DB.prepare("SELECT heartbeat_at,bindings_ready,error FROM market_engine_health WHERE singleton=1").first();
    const batches=await e.DB.prepare("SELECT id,tick_key,state,market_revision,lease_expires_at FROM market_batches_v101 ORDER BY market_revision DESC LIMIT 10").all();
    const pending=await e.DB.prepare("SELECT state,COUNT(*) AS n FROM market_fill_intents_v101 WHERE state NOT IN ('complete','failed') GROUP BY state").all();
    return json({model,health,batches:batches.results,pending:pending.results,session:marketTradingStatus(new Date())});
  }
  if(r.method!=="POST")throw new HttpError(405,"METHOD_NOT_ALLOWED","Use a supported market-model operation.");
  const body=await readJson<{action?:string;confirm?:boolean;version?:string}>(r),model=await marketModel(e);
  if(body.action==="continue")return json(await continueMarketCutover(e));
  if(body.action!=="begin"||body.confirm!==true||body.version!=="1.0.1-beta")throw new HttpError(400,"CONSENT_REQUIRED","Review and confirm the market cutover terms.");
  if(model!=="legacy")return json(await continueMarketCutover(e));
  const parts=newYorkMarketParts(new Date());
  if(marketTradingStatus(new Date())!=="closed"||(parts.hour===22&&parts.minute===0))throw new HttpError(409,"CLOSED_SESSION_REQUIRED","Begin cutover after the closing minute or before the next session.");
  const health=await e.DB.prepare("SELECT * FROM market_engine_health WHERE singleton=1").first<{bindings_ready:number;heartbeat_at:number}>();
  if(!health?.bindings_ready||health.heartbeat_at<Math.floor(Date.now()/1000)-180)throw new HttpError(503,"ENGINE_BINDINGS_REQUIRED","The updated engine must report a recent configured Banking service connection before cutover.");
  const banking=await bank<{active:boolean;protocol:string;primaryInventory:boolean}>(e,"/economy/release-readiness");
  if(!banking.active||banking.protocol!=="v101-1"||!banking.primaryInventory)throw new HttpError(503,"BANK_PROTOCOL_REQUIRED","Activate the updated Banking rules and install its complete migration chain first.");
  await execute(e,user.id,r.headers.get("idempotency-key")??"",{route:u.pathname,version:body.version},async()=>({bank:{action:"noop"},statements:[s("UPDATE market_model_runtime SET model='cutover',changed_at=unixepoch(),actor_id=? WHERE singleton=1 AND model='legacy'",user.id)],response:{state:"cutover"}}));
  return json(await continueMarketCutover(e));
}
