import type {Env} from "../env";
import type {MarketCandle,MarketHistory} from "@joese/contracts";
import {HttpError,json} from "../lib/http";
import {newYorkMarketParts} from "@joese/market-rules";
import {wallToSeconds} from "../../../../../shared/economy/runtime";
import {validateMarketHistoryRequest} from "../../../../../shared/releases/market-v101";
const shift=(day:string,amount:number)=>{const d=new Date(`${day}T12:00:00Z`);d.setUTCDate(d.getUTCDate()+amount);return d.toISOString().slice(0,10);};
const wall=(day:string,hour:number)=>wallToSeconds(`${day}T${String(hour).padStart(2,'0')}:00`,true);
export async function handleMarketHistory(r:Request,u:URL,e:Env) {
  const match=/^\/v1\/market\/candles\/([A-Z0-9]{1,8})$/i.exec(u.pathname);if(!match||r.method!=="GET")return null;
  const range=u.searchParams.get("range")??"1D",interval=range==="1D"?"minute":range==="1W"?"hour":"day",limit=Number(u.searchParams.get("limit")??500);
  try{validateMarketHistoryRequest({range:range as "1D",interval,series:"trade",limit});}catch(error){throw new HttpError(400,"INVALID_HISTORY_REQUEST",(error as Error).message);}
  if(u.searchParams.has("series")&&u.searchParams.get("series")!=="trade")throw new HttpError(400,"INVALID_SERIES","This endpoint contains settled-trade candles; legacy random quotes are a separate series.");
  const before=u.searchParams.get("before");if(before&&!/^[1-9]\d{0,11}$/.test(before))throw new HttpError(400,"INVALID_CURSOR","Use a valid candle start instant.");
  const a=await e.DB.prepare("SELECT id,ticker,asset_type FROM assets WHERE ticker=?").bind(match[1].toUpperCase()).first<{id:string;ticker:string;asset_type:string}>();if(!a)throw new HttpError(404,"ASSET_NOT_FOUND","That listing was not found.");
  const clock=await e.DB.prepare("SELECT market_revision,summary_json FROM market_batches_v101 WHERE state='complete' ORDER BY market_revision DESC LIMIT 1").first<{market_revision:number;summary_json:string}>();
  const published=clock?Number(JSON.parse(clock.summary_json).at):Math.floor(Date.now()/1000),asOf=before?Math.min(published,Number(before)-60):published,revision=clock?.market_revision??0;
  const result:MarketHistory={assetId:a.id,ticker:a.ticker,series:"trade",range:range as MarketHistory["range"],interval,asOf,revision,quantityScale:a.asset_type==="crypto"?100:1,items:[],nextBefore:null};
  const first=await e.DB.prepare("SELECT MIN(start_at) AS n FROM market_candles_v101 WHERE asset_id=? AND series='trade' AND interval_key=?").bind(a.id,interval).first<{n:number|null}>();
  const etag=`W/"v101-${a.id}-${range}-${revision}-${before??0}-${limit}"`;
  const headers={etag,"cache-control":range==="1D"?"public, max-age=15":"public, max-age=60"};
  if(r.headers.get("if-none-match")===etag)return new Response(null,{status:304,headers});
  if(first?.n==null||asOf<first.n)return json(result,200,headers);
  const part=newYorkMarketParts(new Date(asOf*1000)),day=part.hour<14?shift(part.dateKey,-1):part.dateKey;
  let startDay=shift(day,range==="1D"?0:range==="1W"?-6:range==="1M"?-29:-(limit-1));
  const firstDay=newYorkMarketParts(new Date(first.n*1000)).dateKey;if(firstDay>startDay)startDay=firstDay;
  const from=wall(startDay,14);
  const [rows,previous]=await e.DB.batch<Record<string,any>>([
    e.DB.prepare("SELECT * FROM market_candles_v101 WHERE asset_id=? AND series='trade' AND interval_key=? AND start_at>=? AND start_at<=? ORDER BY start_at LIMIT 501").bind(a.id,interval,from,asOf),
    e.DB.prepare("SELECT close_cents FROM market_candles_v101 WHERE asset_id=? AND series='trade' AND interval_key=? AND start_at<? ORDER BY start_at DESC LIMIT 1").bind(a.id,interval,from)]);
  const recorded=new Map(rows.results.map(row=>[Number(row.start_at),row]));let carry:number|null=previous.results[0]?.close_cents??null;
  for(let date=startDay;date<=day;date=shift(date,1)) {
    const count=interval==="minute"?481:interval==="hour"?8:1;
    for(let index=0;index<count;index++) {
      const start=interval==="day"?wall(date,14):wall(date,14)+(interval==="minute"?60:3600)*index;
      if(start>asOf)break;
      const end=interval==="day"?wall(date,22)+60:interval==="hour"&&index===7?wall(date,22)+60:start+(interval==="minute"?60:3600),raw=recorded.get(start);
      if(raw)carry=raw.close_cents;
      // Unknown leading time is omitted. Quiet bars after a real trade carry
      // its close with zero volume; a quote/reference is never a trade seed.
      if(!raw&&carry===null)continue;
      const item:MarketCandle={assetId:a.id,series:"trade",startAt:start,endAt:end,openCents:raw?.open_cents??carry,highCents:raw?.high_cents??carry,lowCents:raw?.low_cents??carry,closeCents:raw?.close_cents??carry,volumeUnits:Number(raw?.volume_units??0),tradeCount:Number(raw?.trade_count??0),carried:!raw,complete:Boolean(raw?.complete)||asOf+60>=end,revision:Number(raw?.revision??revision)};
      result.items.push(item);
    }
  }
  if(result.items.length>limit)result.items=result.items.slice(-limit);
  if(range==="ALL"&&result.items[0]?.startAt>first.n)result.nextBefore=result.items[0].startAt;
  return json(result,200,headers);
}
