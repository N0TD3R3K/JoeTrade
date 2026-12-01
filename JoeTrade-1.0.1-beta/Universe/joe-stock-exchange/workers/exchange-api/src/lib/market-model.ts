import type {Env} from "../env";
import {execute,s,recover,releaseJobs} from "./financial-operations";
import {HttpError} from "./http";
import {marketTradingStatus} from "@joese/market-rules";
export async function marketModel(e:Pick<Env,"DB">):Promise<"legacy"|"cutover"|"v101"> {
  try{return (await e.DB.prepare("SELECT model FROM market_model_runtime WHERE singleton=1").first<{model:"legacy"|"cutover"|"v101"}>())?.model??"legacy";}
  catch(error){if(/no such table.*market_model_runtime/i.test(String(error)))return "legacy";throw error;}
}
export async function requireOpenModel(e:Env) {
  const model=await marketModel(e);if(model==="cutover")throw new HttpError(423,"MARKET_CUTOVER","The market is releasing old orders before the new rules begin.");return model;
}
export async function continueMarketCutover(e:Env,limit=10) {
  if(await marketModel(e)!=="cutover")return {state:await marketModel(e),remaining:0};
  await recover(e);
  const orders=await e.DB.prepare("SELECT o.*,a.asset_type,u.bank_customer_id FROM orders o JOIN assets a ON a.id=o.asset_id JOIN users u ON u.id=o.user_id WHERE o.status IN ('open','partially_filled') ORDER BY o.id LIMIT ?").bind(Math.min(25,Math.max(1,limit))).all<Record<string,any>>();
  for(const old of orders.results)await execute(e,"market-cutover",`cutover_${old.id}`,{orderId:old.id},async()=>{
    const o=await e.DB.prepare("SELECT * FROM orders WHERE id=? AND status IN ('open','partially_filled')").bind(old.id).first<Record<string,any>>();
    if(!o)return {bank:{action:"noop"},statements:[],response:{id:old.id,state:"resolved"}};
    return {bank:o.side==="buy"?{action:"release",customer_id:old.bank_customer_id,hold_id:o.id}:{action:"noop"},statements:[
      ...(o.side==="sell"?[s("UPDATE holdings SET reserved_quantity=reserved_quantity-? WHERE user_id=? AND asset_id=? AND holding_kind=?",Number(o.remaining_quantity),o.user_id,o.asset_id,old.asset_type==="crypto"?"crypto":"stock")]:[]),
      s("UPDATE orders SET status='cancelled',reserved_cash_cents=0,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('open','partially_filled')",o.id)],response:{id:o.id,state:"canceled"}};
  });
  await releaseJobs(e);
  const count=await e.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE status IN ('open','partially_filled')").first<{n:number}>();
  if(count?.n===0&&marketTradingStatus(new Date())==="closed")await execute(e,"market-cutover","activate_v101_closed_market",{version:"v101"},async()=>({bank:{action:"noop"},statements:[s("UPDATE assets SET price_model='trade',reference_price_cents=current_price_cents,last_trade_price_cents=NULL WHERE active=1"),s("UPDATE market_model_runtime SET model='v101',changed_at=unixepoch() WHERE singleton=1 AND model='cutover'")],response:{state:"v101"}}));
  return {state:await marketModel(e),remaining:count?.n??0};
}
