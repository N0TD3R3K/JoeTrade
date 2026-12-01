import type {Env} from "../env";
import {newYorkMarketParts,isScheduledMarketTick,nextBelowOneCloseCount,shouldDelistStock} from "@joese/market-rules";
import {planMinuteFills,dailyPriceBand,limitHaltForExecution,indicativeEstimate,tradeCandle,executionGrossCents,type FundedLimitOrder} from "../../../../../shared/releases/market-v101";
import {marketModel,continueMarketCutover} from "./market-model";
import {digest,recover,releaseJobs} from "./financial-operations";
import {authorizeTickChild} from "./tick-authority";
import {matchConnected,haltOrderEffects} from "../routes/connected";
import {bank} from "./banking-client";
import {HttpError} from "./http";
import {wallToSeconds} from "../../../../../shared/economy/runtime";
type Row=Record<string,any>;
interface Snapshot {at:number;tickKey:string;session:string;closing:boolean;news:Row[];eventIds:string[]}
const now=()=>Math.floor(Date.now()/1000);
export function marketBindingsReady(e:Partial<Env>) {
  return Boolean(e.BANKING_API_URL&&(e.ENVIRONMENT==="local"&&e.LOCAL_DEMO==="true"&&e.LOCAL_SERVICE_SECRET||e.BANKING_API_URL.startsWith("https://")&&e.JOEAUTH_ISSUER?.startsWith("https://")&&e.JOEAUTH_SERVICE_CLIENT_ID&&e.JOEAUTH_SERVICE_CLIENT_SECRET));
}
function fence(e:Env,parent:Row,phase:string) {
  return e.DB.prepare("INSERT INTO market_lease_assertions(parent_id,phase,lease_token) VALUES(?,?,?) ON CONFLICT(parent_id,phase) DO UPDATE SET lease_token=excluded.lease_token").bind(parent.id,phase,parent.lease_token);
}
async function renew(e:Env,parent:Row) {
  const result=await e.DB.prepare("UPDATE market_batches_v101 SET lease_expires_at=? WHERE id=? AND lease_token=? AND lease_expires_at>unixepoch() AND state IN ('planning','settling')").bind(now()+120,parent.id,parent.lease_token).run();
  if(result.meta.changes!==1)throw new HttpError(423,"STALE_TICK_LEASE","Another worker owns this tick's recovery lease.");
}
async function reserveParent(e:Env,at:Date):Promise<Row|null> {
  const pending=await e.DB.prepare("SELECT * FROM market_batches_v101 WHERE state IN ('planning','settling') ORDER BY created_at,id LIMIT 1").first<Row>();
  if(pending) {
    const token=crypto.randomUUID();
    const claim=await e.DB.prepare("UPDATE market_batches_v101 SET lease_token=?,lease_expires_at=? WHERE id=? AND lease_expires_at<=unixepoch() AND state IN ('planning','settling')").bind(token,now()+120,pending.id).run();
    return claim.meta.changes===1?{...pending,lease_token:token}:null;
  }
  await recover(e);
  const tickKey=at.toISOString(),id=`tick_v101_${await digest(tickKey)}`,parts=newYorkMarketParts(at);
  const prior=await e.DB.prepare("SELECT * FROM market_batches_v101 WHERE tick_key=?").bind(tickKey).first<Row>();
  if(prior)return null;
  const sequence=await e.DB.prepare("SELECT COALESCE(MAX(sequence),0) AS n FROM market_order_acceptances").first<{n:number}>();
  const previous=await e.DB.prepare("SELECT COALESCE(MAX(market_revision),0)+1 AS n FROM market_batches_v101").first<{n:number}>();
  const parent={id,market_tick_id:id,tick_key:tickKey,snapshot_max_sequence:sequence!.n,market_revision:previous!.n,lease_token:crypto.randomUUID(),state:"planning",snapshot_json:"{}"};
  try{
    await e.DB.batch([
      e.DB.prepare("INSERT INTO market_ticks(id,tick_key,market_date,market_hour,status) VALUES(?,?,?,?,'running')").bind(id,`${parts.dateKey}T${String(parts.hour).padStart(2,'0')}:${String(parts.minute).padStart(2,'0')}:00[America/New_York]`,parts.dateKey,parts.hour),
      e.DB.prepare("INSERT INTO market_batches_v101(id,tick_key,market_tick_id,state,snapshot_max_sequence,market_revision,lease_expires_at,lease_token) VALUES(?,?,?,'planning',?,?,?,?)").bind(id,tickKey,id,sequence!.n,previous!.n,now()+120,parent.lease_token),
      e.DB.prepare("INSERT INTO financial_mutex(id,operation_id) VALUES('market',?)").bind(id)]);
    return parent;
  }catch(error){
    if(await e.DB.prepare("SELECT 1 FROM financial_mutex WHERE id='market'").first())return null;
    if(await e.DB.prepare("SELECT 1 FROM market_batches_v101 WHERE tick_key=?").bind(tickKey).first())return null;throw error;
  }
}
function bandFor(a:Row,session:string) {return a.asset_type==="stock"?dailyPriceBand(Number(a.market_session_date===session?a.previous_close_cents:a.close_price_cents),a.first_public_session===session||Boolean(a.bank_company_id&&!a.first_public_session)):null;}
async function plan(e:Env,parent:Row) {
  const scheduled=new Date(parent.tick_key),parts=newYorkMarketParts(scheduled),at=Math.floor(scheduled.getTime()/1000);
  await e.DB.prepare("UPDATE news_events SET status='published',published_at=COALESCE(published_at,CURRENT_TIMESTAMP),updated_at=CURRENT_TIMESTAMP WHERE status='scheduled' AND unixepoch(publish_at)<=?").bind(at).run();
  const data=await e.DB.batch<Row>([
    e.DB.prepare("SELECT id,ticker,asset_type,current_price_cents,last_trade_price_cents,last_trade_at,reference_price_cents,previous_close_cents,close_price_cents,open_price_cents,high_price_cents,low_price_cents,first_public_session,bank_company_id,limit_halt_session,market_session_date,below_one_close_count FROM assets WHERE active=1 AND price_model='trade' ORDER BY ticker"),
    e.DB.prepare(`SELECT o.id,o.user_id,o.asset_id,o.side,o.limit_price_cents,o.remaining_quantity,o.eligible_tick_key,o.primary_offering_id,a.sequence,u.bank_customer_id,COALESCE(p.owner_user_id,o.user_id) AS beneficial_owner
      FROM orders o JOIN market_order_acceptances a ON a.order_id=o.id JOIN users u ON u.id=o.user_id LEFT JOIN company_public_offerings_v101 p ON p.id=o.primary_offering_id
      WHERE o.pricing_model='v101' AND o.status IN ('open','partially_filled') AND a.sequence<=? AND unixepoch(o.eligible_tick_key)<=unixepoch(?) AND (o.primary_offering_id IS NOT NULL OR EXISTS(SELECT 1 FROM financial_receipts r WHERE r.operation_id=o.id))`).bind(parent.snapshot_max_sequence,parent.tick_key),
    e.DB.prepare("SELECT n.id,n.direction,n.severity,n.affected_tickers_json,n.category,n.duration_ticks,n.published_at FROM news_events n LEFT JOIN rate_market_event_links l ON l.news_event_id=n.id WHERE n.status='published' AND n.published_at IS NOT NULL AND unixepoch(n.published_at)<=? AND ((n.category='monetary_policy' AND l.news_event_id IS NOT NULL AND l.consumed_tick_id IS NULL) OR unixepoch(n.published_at)>=?-240)").bind(at,at),
    e.DB.prepare("SELECT t.event_id,t.asset_id FROM market_event_targets_v101 t JOIN news_events n ON n.id=t.event_id LEFT JOIN rate_market_event_links l ON l.news_event_id=n.id WHERE t.state='applied' AND ((n.category='monetary_policy' AND l.consumed_tick_id IS NULL AND l.news_event_id IS NOT NULL) OR unixepoch(n.published_at)>=?-240)").bind(at)]);
  const assets=data[0].results,orders=data[1].results,news=data[2].results,used=new Set(data[3].results.map(r=>`${r.event_id}:${r.asset_id}`));
  const restrictions=orders.length?await bank<Row[]>(e,"/economy/market-restrictions"):[];
  const snapshot:Snapshot={at,tickKey:parent.tick_key,session:parts.dateKey,closing:parts.hour===22,news:[],eventIds:news.map(n=>n.id)};
  const statements:D1PreparedStatement[]=[];let serial=0;
  for(const a of assets) {
    const scale=a.asset_type==="crypto"?100:1,band=bandFor(a,parts.dateKey);
    const entries:FundedLimitOrder[]=orders.filter(o=>o.asset_id===a.id).filter(o=>!restrictions.some(r=>(!r.assetId||r.assetId===a.id)&&(r.subjectType==="company"?r.subjectId===(a.bank_company_id??a.id):r.subjectId===o.bank_customer_id)))
      .filter(o=>!band||(o.limit_price_cents>=band.lowerCents&&o.limit_price_cents<=band.upperCents))
      .map(o=>({id:o.id,ownerId:o.beneficial_owner,assetId:o.asset_id,side:o.side,limitPriceCents:o.limit_price_cents,remainingUnits:Math.round(o.remaining_quantity*scale),acceptedSequence:o.sequence,eligibleTick:Math.floor(Date.parse(o.eligible_tick_key)/1000),reservationConfirmed:true}));
    const fills=planMinuteFills(entries,a.id,parent.snapshot_max_sequence,at,{band,halted:a.limit_halt_session===parts.dateKey});
    for(const fill of fills) {
      try{executionGrossCents(fill.executionPriceCents,fill.quantityUnits,scale);}catch{continue;}
      serial++;const id=`fill_${await digest(`${parent.id}:${serial}`)}`,key=`minute_${await digest(id)}`,halt=limitHaltForExecution(fill.executionPriceCents,band);
      statements.push(e.DB.prepare("INSERT INTO market_fill_intents_v101(id,parent_id,fill_sequence,buy_order_id,sell_order_id,quantity_units,execution_price_cents,idempotency_key,state,evidence_json) VALUES(?,?,?,?,?,?,?,?,'planned',?)").bind(id,parent.id,serial,fill.buyOrderId,fill.sellOrderId,fill.quantityUnits,fill.executionPriceCents,key,JSON.stringify({assetId:a.id,scale,band,halt,session:parts.dateKey,effectiveAt:at,cutoff:parent.snapshot_max_sequence})));
    }
    for(const n of news) {
      let targets:string[]=[];try{targets=JSON.parse(n.affected_tickers_json);}catch{continue;}
      if(!targets.includes(a.ticker)||used.has(`${n.id}:${a.id}`))continue;
      const text=String(n.published_at).replace(' ','T'),stamp=/(?:Z|[+-]\d{2}:\d{2})$/i.test(text)?text:text+'Z';
      if(!Number.isFinite(Date.parse(stamp)))continue;
      const age=Math.max(0,at-Math.floor(Date.parse(stamp)/1000));
      if(n.category!=="monetary_policy"&&age>Math.min(240,Number(n.duration_ticks)*60))continue;
      snapshot.news.push({eventId:n.id,assetId:a.id,sentiment:n.direction==="bullish"?1:n.direction==="bearish"?-1:0});
    }
  }
  const json=JSON.stringify(snapshot);if(new TextEncoder().encode(json).length>1900000)throw new HttpError(503,"TICK_SNAPSHOT_TOO_LARGE","Reduce snapshot payload before resuming; no bank fills have started.");
  await e.DB.batch([e.DB.prepare("UPDATE market_batches_v101 SET state='settling',snapshot_json=? WHERE id=? AND state='planning' AND lease_token=? AND lease_expires_at>unixepoch()").bind(json,parent.id,parent.lease_token),fence(e,parent,"snapshot"),...statements]);
  parent.state="settling";parent.snapshot_json=json;
}
function cancelDayOrders(e:Env,asset:Row,throughTick?:string):D1PreparedStatement[] {
  const cutoff=throughTick?" AND unixepoch(o.eligible_tick_key)<=unixepoch(?)":"",values=throughTick?[asset.id,throughTick]:[asset.id];
  return [e.DB.prepare(`INSERT OR IGNORE INTO bank_release_jobs(id,customer_id,hold_id) SELECT 'day:'||o.id,u.bank_customer_id,o.id FROM orders o JOIN users u ON u.id=o.user_id WHERE o.asset_id=? AND o.side='buy' AND o.status IN ('open','partially_filled') AND u.bank_customer_id IS NOT NULL${cutoff}`).bind(...values),
    e.DB.prepare(`UPDATE holdings SET reserved_quantity=reserved_quantity-COALESCE((SELECT SUM(o.remaining_quantity) FROM orders o WHERE o.user_id=holdings.user_id AND o.asset_id=holdings.asset_id AND o.side='sell' AND o.status IN ('open','partially_filled')${cutoff}),0) WHERE asset_id=? AND holding_kind=?`).bind(...(throughTick?[throughTick]:[]),asset.id,asset.asset_type==="crypto"?"crypto":"stock"),
    e.DB.prepare(`UPDATE orders AS o SET status='cancelled',reserved_cash_cents=0,updated_at=CURRENT_TIMESTAMP WHERE o.asset_id=? AND o.status IN ('open','partially_filled')${cutoff}`).bind(...values)];
}
async function overdueClosing(e:Env,at:Date):Promise<Date|null>{
  const last=await e.DB.prepare("SELECT tick_key FROM market_batches_v101 WHERE state='complete' ORDER BY market_revision DESC LIMIT 1").first<{tick_key:string}>();
  let key=last?.tick_key;
  if(!key)key=(await e.DB.prepare("SELECT MIN(eligible_tick_key) AS n FROM orders WHERE pricing_model='v101' AND status IN ('open','partially_filled')").first<{n:string|null}>())?.n??undefined;
  if(!key)return null;
  const previous=new Date(key),parts=newYorkMarketParts(previous),close=wallToSeconds(`${parts.dateKey}T22:00`,true)*1000;
  return previous.getTime()<close&&at.getTime()>=close?new Date(close):null;
}
async function publish(e:Env,parent:Row) {
  const snapshot=JSON.parse(parent.snapshot_json) as Snapshot;
  const data=await e.DB.batch<Row>([
    e.DB.prepare("SELECT t.*,i.fill_sequence FROM market_fill_intents_v101 i JOIN financial_operations f ON f.id=i.exchange_operation_id JOIN trades t ON t.id=json_extract(f.response_json,'$.trade') WHERE i.parent_id=? AND i.state='complete' ORDER BY i.fill_sequence").bind(parent.id),
    e.DB.prepare("SELECT asset_id,MAX(CASE WHEN side='buy' THEN limit_price_cents END) AS bid,MIN(CASE WHEN side='sell' THEN limit_price_cents END) AS ask,SUM(CASE WHEN side='buy' THEN remaining_quantity ELSE 0 END) AS bids,SUM(CASE WHEN side='sell' THEN remaining_quantity ELSE 0 END) AS asks FROM orders WHERE pricing_model='v101' AND status IN ('open','partially_filled') GROUP BY asset_id"),
    e.DB.prepare(`SELECT * FROM assets WHERE price_model='trade' AND (active=1
      OR id IN (SELECT asset_id FROM orders WHERE pricing_model='v101' AND status IN ('open','partially_filled'))
      OR id IN (SELECT asset_id FROM trades WHERE model_version='v101' AND tick_key=?)) ORDER BY ticker`).bind(parent.tick_key),
    e.DB.prepare("SELECT quotes_json FROM market_indicative_runtime WHERE singleton=1")]);
  const trades=data[0].results,depth=new Map(data[1].results.map(r=>[r.asset_id,r])),indications:Record<string,unknown>={},statements:D1PreparedStatement[]=[];
  const previous=data[3].results[0]?JSON.parse(data[3].results[0].quotes_json):{};
  for(const a of data[2].results) {
    const fills=trades.filter(t=>t.asset_id===a.id),last=fills.at(-1),lastPrice=last?Number(last.price_cents):a.last_trade_price_cents??a.reference_price_cents??a.current_price_cents;
    // A listing can be disabled while a Banking receipt is being recovered.
    // Finish committed fills, and release every remaining inactive order.
    if(!a.active){statements.push(...cancelDayOrders(e,a));if(!fills.length)continue;}
    const book=depth.get(a.id),old=previous[a.id],sentiment=snapshot.news.filter(n=>n.assetId===a.id).reduce((sum,n)=>sum+n.sentiment,0);
    // Quiet empty books derive their seeded hint from the published clock and
    // last trade on read. Persist only meaningful depth/news/decaying pressure.
    if(book||sentiment||Math.abs(old?.pressure??0)>0.000001)indications[a.id]={...indicativeEstimate({assetId:a.id,tickKey:parent.tick_key,lastTradeCents:lastPrice,previousEstimateCents:old?.estimateCents??lastPrice,previousPressure:old?.pressure??0,bidDepth:Number(book?.bids??0),askDepth:Number(book?.asks??0),bestBidCents:book?.bid??undefined,bestAskCents:book?.ask??undefined,newsSentiment:sentiment,band:bandFor(a,snapshot.session)}),bestBidCents:book?.bid??null,bestAskCents:book?.ask??null};
    if(a.limit_halt_session===snapshot.session)indications[a.id]={estimateCents:lastPrice,pressure:old?.pressure??0,reason:"daily_halt",bestBidCents:book?.bid??null,bestAskCents:book?.ask??null};
    const opening=a.market_session_date!==snapshot.session;
    if(opening&&a.limit_halt_session&&a.limit_halt_session!==snapshot.session)statements.push(e.DB.prepare("UPDATE assets SET limit_halt_session=NULL,limit_halt_direction=NULL,limit_halt_at=NULL WHERE id=?").bind(a.id));
    if(fills.length||opening||snapshot.closing) {
      const high=fills.length?Math.max(...fills.map(t=>t.price_cents)):lastPrice,low=fills.length?Math.min(...fills.map(t=>t.price_cents)):lastPrice;
      const below=snapshot.closing?nextBelowOneCloseCount(Number(a.below_one_close_count??0),lastPrice):Number(a.below_one_close_count??0),delisted=a.asset_type==="stock"&&snapshot.closing&&shouldDelistStock(below);
      statements.push(e.DB.prepare(`UPDATE assets SET current_price_cents=?,last_trade_price_cents=COALESCE(?,last_trade_price_cents),last_trade_at=COALESCE(?,last_trade_at),
        open_price_cents=CASE WHEN ? THEN ? ELSE open_price_cents END,high_price_cents=CASE WHEN ? THEN ? ELSE MAX(high_price_cents,?) END,low_price_cents=CASE WHEN ? THEN ? ELSE MIN(low_price_cents,?) END,
        close_price_cents=CASE WHEN ? THEN ? ELSE close_price_cents END,previous_close_cents=CASE WHEN ? THEN close_price_cents ELSE previous_close_cents END,
        market_session_date=?,first_public_session=CASE WHEN bank_company_id IS NOT NULL AND first_public_session IS NULL THEN ? ELSE first_public_session END,
        below_one_close_count=?,active=CASE WHEN ? THEN 0 ELSE active END,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(lastPrice,last?.price_cents??null,last?snapshot.at:null,opening?1:0,lastPrice,opening?1:0,high,high,opening?1:0,low,low,snapshot.closing?1:0,lastPrice,opening?1:0,snapshot.session,snapshot.session,below,delisted?1:0,a.id));
      if(delisted)statements.push(...cancelDayOrders(e,a));
    }
    if(fills.length) {
      const scale=a.asset_type==="crypto"?100:1;
      const candle=tradeCandle(a.id,snapshot.at,snapshot.at+60,fills.map(t=>({id:t.id,assetId:a.id,priceCents:t.price_cents,quantityUnits:Math.round(t.quantity*scale),effectiveAt:snapshot.at,sequence:Number(t.fill_sequence)})),a.last_trade_price_cents??null,true,parent.market_revision);
      statements.push(e.DB.prepare("INSERT INTO market_candles_v101(asset_id,series,interval_key,start_at,end_at,open_cents,high_cents,low_cents,close_cents,volume_units,trade_count,carried,complete,revision) VALUES(?,'trade','minute',?,?,?,?,?,?,?,?,0,1,?)").bind(a.id,candle.startAt,candle.endAt,candle.openCents,candle.highCents,candle.lowCents,candle.closeCents,candle.volumeUnits,candle.tradeCount,parent.market_revision));
      const hourStart=snapshot.closing?snapshot.at-3600:Math.floor(snapshot.at/3600)*3600,sessionStart=wallToSeconds(`${snapshot.session}T14:00`,true),sessionEnd=wallToSeconds(`${snapshot.session}T22:00`,true)+60;
      for(const rollup of [{interval:"hour",start:hourStart,end:snapshot.closing?sessionEnd:hourStart+3600},{interval:"day",start:sessionStart,end:sessionEnd}])statements.push(e.DB.prepare(`INSERT INTO market_candles_v101(asset_id,series,interval_key,start_at,end_at,open_cents,high_cents,low_cents,close_cents,volume_units,trade_count,carried,complete,revision)
        VALUES(?,'trade',?,?,?,?,?,?,?,?,?,0,?,?) ON CONFLICT(asset_id,series,interval_key,start_at) DO UPDATE SET end_at=MAX(end_at,excluded.end_at),high_cents=MAX(high_cents,excluded.high_cents),low_cents=MIN(low_cents,excluded.low_cents),close_cents=excluded.close_cents,volume_units=volume_units+excluded.volume_units,trade_count=trade_count+excluded.trade_count,complete=excluded.complete,revision=excluded.revision`).bind(a.id,rollup.interval,rollup.start,rollup.end,candle.openCents,candle.highCents,candle.lowCents,candle.closeCents,candle.volumeUnits,candle.tradeCount,snapshot.closing?1:0,parent.market_revision));
    }
    if(snapshot.closing)statements.push(...cancelDayOrders(e,a,parent.tick_key));
  }
  for(const n of snapshot.news)statements.push(e.DB.prepare("INSERT INTO market_event_targets_v101(event_id,asset_id,series,state,consumed_batch_id) VALUES(?,?,'indicative','applied',?) ON CONFLICT(event_id,asset_id,series) DO NOTHING").bind(n.eventId,n.assetId,parent.id));
  for(const id of snapshot.eventIds)statements.push(e.DB.prepare("UPDATE rate_market_event_links SET consumed_tick_id=? WHERE news_event_id=? AND consumed_tick_id IS NULL").bind(parent.market_tick_id,id));
  const quotes=JSON.stringify(indications);
  if(new TextEncoder().encode(quotes).length>1900000)throw new HttpError(503,"INDICATIVE_STATE_TOO_LARGE","The display state needs compaction before publication; settled receipts remain recoverable.");
  statements.push(e.DB.prepare("UPDATE market_indicative_runtime SET revision=?,quotes_json=? WHERE singleton=1").bind(parent.market_revision,quotes));
  const summary=JSON.stringify({revision:parent.market_revision,at:snapshot.at,series:"trade",tradeCount:trades.length,indicativeAssetCount:Object.keys(indications).length});
  await e.DB.batch([fence(e,parent,"publish"),...statements,e.DB.prepare("UPDATE market_batches_v101 SET state='complete',summary_json=? WHERE id=?").bind(summary,parent.id),e.DB.prepare("UPDATE market_ticks SET status='complete',explanation_json=?,completed_at=CURRENT_TIMESTAMP WHERE id=?").bind(summary,parent.market_tick_id),e.DB.prepare("DELETE FROM financial_mutex WHERE operation_id=?").bind(parent.market_tick_id)]);
}
export async function runMinuteMarket(e:Env,scheduledAt:Date,fillBudget=8) {
  const invocationStarted=Date.now();
  let at=new Date(Math.floor(scheduledAt.getTime()/60000)*60000);const mode=await marketModel(e);
  if(mode==="cutover")return {status:"cutover",...await continueMarketCutover(e)};
  if(mode!=="v101")return {status:"legacy"};
  const pending=await e.DB.prepare("SELECT 1 FROM market_batches_v101 WHERE state IN ('planning','settling') LIMIT 1").first();
  if(!pending){const closing=await overdueClosing(e,at);if(closing)at=closing;else if(!isScheduledMarketTick(at))return {status:"ignored"};}
  const parent=await reserveParent(e,at);if(!parent)return {status:"busy_or_duplicate"};
  try{
    if(parent.state==="planning")await plan(e,parent);
    const snapshot=JSON.parse(parent.snapshot_json) as Snapshot;
    const children=await e.DB.prepare("SELECT * FROM market_fill_intents_v101 WHERE parent_id=? AND state NOT IN ('complete','failed') ORDER BY fill_sequence LIMIT ?").bind(parent.id,Math.min(8,Math.max(1,fillBudget))).all<Row>();
    for(const child of children.results) {
      if(Date.now()-invocationStarted>=20000)break;
      await renew(e,parent);
      const operation=`exchange_${await digest(`minute-matcher:${child.idempotency_key}`)}`;
      const authority=await authorizeTickChild(e,parent.id,child.id,operation);
      try{await matchConnected(e,JSON.parse(child.evidence_json).assetId,1,{authority,idempotencyKey:child.idempotency_key,tickKey:parent.tick_key,effectiveAt:snapshot.at,sessionDate:snapshot.session});}
      catch(error){const state=await e.DB.prepare("SELECT state FROM market_fill_intents_v101 WHERE id=?").bind(child.id).first<{state:string}>();if(state?.state!=="failed")throw error;}
    }
    const left=await e.DB.prepare("SELECT COUNT(*) AS n FROM market_fill_intents_v101 WHERE parent_id=? AND state NOT IN ('complete','failed')").bind(parent.id).first<{n:number}>();
    if(left!.n)return {status:"recovering",tickKey:parent.tick_key,remaining:left!.n};
    await renew(e,parent);await publish(e,parent);await releaseJobs(e,2);
    return {status:"complete",tickKey:parent.tick_key,revision:parent.market_revision};
  }finally{
    await e.DB.prepare("UPDATE market_batches_v101 SET lease_expires_at=unixepoch() WHERE id=? AND lease_token=? AND state IN ('planning','settling')").bind(parent.id,parent.lease_token).run();
  }
}
