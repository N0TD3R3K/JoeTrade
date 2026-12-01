import type {Env} from "../env";
import type {Asset} from "@joese/contracts";
import {marketModel} from "./market-model";
import {indicativeEstimate,dailyPriceBand} from "../../../../../shared/releases/market-v101";
import {newYorkMarketParts} from "@joese/market-rules";
export async function decorateAssets(e:Env,assets:Asset[]) {
  if(await marketModel(e)!=="v101")return assets;
  const [book,result]=await e.DB.batch<Record<string,any>>([
    e.DB.prepare("SELECT asset_id,MAX(CASE WHEN side='buy' THEN limit_price_cents END) AS bid,MIN(CASE WHEN side='sell' THEN limit_price_cents END) AS ask FROM orders WHERE pricing_model='v101' AND status IN ('open','partially_filled') GROUP BY asset_id"),
    e.DB.prepare("SELECT b.tick_key,b.summary_json,r.quotes_json FROM market_batches_v101 b CROSS JOIN market_indicative_runtime r WHERE b.state='complete' AND r.singleton=1 ORDER BY b.market_revision DESC LIMIT 1")]);
  const depth=new Map(book.results.map(r=>[r.asset_id,r])),meta=result.results[0]?JSON.parse(result.results[0].summary_json):null,quotes=result.results[0]?JSON.parse(result.results[0].quotes_json):{};
  return assets.map(asset=>{
    const current=depth.get(asset.id),saved=quotes[asset.id];
    const first=meta&&asset.firstPublicSession===newYorkMarketParts(new Date(meta.at*1000)).dateKey;
    const fallback=meta?indicativeEstimate({assetId:asset.id,tickKey:result.results[0].tick_key,lastTradeCents:asset.lastTradePriceCents??asset.referencePriceCents??asset.currentPriceCents,previousEstimateCents:asset.lastTradePriceCents??asset.referencePriceCents??asset.currentPriceCents,previousPressure:0,bidDepth:0,askDepth:0,newsSentiment:0,band:asset.type==="stock"?dailyPriceBand(asset.previousCloseCents,Boolean(first)):null}).estimateCents:null;
    const crossed=current?.bid!=null&&current?.ask!=null&&current.bid>=current.ask;
    return {...asset,bestBidCents:current?.bid??null,bestAskCents:current?.ask??null,indicativePriceCents:crossed?null:saved?saved.estimateCents:fallback,quoteAsOf:meta?.at??null};
  });
}
