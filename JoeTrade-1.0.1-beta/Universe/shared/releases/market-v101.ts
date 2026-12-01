import { whole, type PriceSeries, type CandleV101 } from "./v101";
export function executionGrossCents(priceCents:number,quantityUnits:number,scale:1|100=1) {
  whole(priceCents,"price",1);whole(quantityUnits,"quantity units",1,100_000_000);
  if(scale!==1&&scale!==100)throw new RangeError("Invalid quantity scale.");
  const cents=(BigInt(priceCents)*BigInt(quantityUnits)+BigInt(scale/2|0))/BigInt(scale);
  const value=Number(cents);whole(value,"execution value",1);return value;
}
export function executionFeeCents(grossCents:number) {whole(grossCents,"gross");return Number((BigInt(grossCents)*25n+5000n)/10000n);}
export function buyReservationCents(priceCents:number,quantityUnits:number,scale:1|100=1,priorGrossCents=0,priorFeeCents=0) {
  whole(priceCents,"price",1);whole(quantityUnits,"quantity units",1,100_000_000);whole(priorGrossCents,"previous gross");whole(priorFeeCents,"previous fees");
  if(scale!==1&&scale!==100)throw new RangeError("Invalid quantity scale.");
  // A crypto unit is 0.01 coins. Per-unit ceiling covers every possible
  // cent-rounded partial fill; unused hold is released on each settlement.
  const gross=Number((BigInt(priceCents)+BigInt(scale)-1n)/BigInt(scale)*BigInt(quantityUnits));whole(gross,"maximum reserved gross",1);
  const reserve=gross+Math.max(0,executionFeeCents(priorGrossCents+gross)-priorFeeCents);whole(reserve,"order reservation",1);return reserve;
}

export interface FundedLimitOrder {
  id: string;
  ownerId: string;
  assetId: string;
  side: "buy" | "sell";
  limitPriceCents: number;
  remainingUnits: number;
  acceptedSequence: number;
  eligibleTick: number;
  reservationConfirmed: boolean;
}
export interface IntendedFillV101 {
  buyOrderId: string;
  sellOrderId: string;
  quantityUnits: number;
  executionPriceCents: number;
  buyLimitCents: number;
  sellLimitCents: number;
}
export function parseLimitPriceCents(text: string): number {
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(text.trim())) throw new RangeError("Enter a positive price with up to two decimal places.");
  const [wholePart,fraction=""]=text.trim().split(".");
  const value=Number(BigInt(wholePart)*100n+BigInt(fraction.padEnd(2,"0")));
  return whole(value,"limit price",1);
}
export function validateLimitOrder(order: FundedLimitOrder) {
  if (!order.id || !order.ownerId || !order.assetId || !["buy", "sell"].includes(order.side)) throw new RangeError("Invalid order identity.");
  whole(order.limitPriceCents, "limit price", 1);
  whole(order.remainingUnits, "remaining quantity", 1, 100_000_000);
  whole(order.acceptedSequence, "acceptance sequence", 1);
  whole(order.eligibleTick, "eligible tick");
  return order;
}
/** Pure intended fills only. The Banking/exchange receipt protocol must settle them. */
export function planMinuteFills(orders: readonly FundedLimitOrder[], assetId: string, cutoffSequence: number, tick: number, options?:{band?:ReturnType<typeof dailyPriceBand>;halted?:boolean}) {
  whole(cutoffSequence, "cutoff"); whole(tick, "tick");
  const seen = new Set<string>(), sequences = new Set<number>();
  const eligible = orders.map(o => {
    validateLimitOrder(o);
    if (seen.has(o.id) || sequences.has(o.acceptedSequence)) throw new RangeError("Order IDs and accepted sequences must be unique.");
    seen.add(o.id); sequences.add(o.acceptedSequence); return { ...o };
  }).filter(o => o.assetId === assetId && o.reservationConfirmed && o.acceptedSequence <= cutoffSequence && o.eligibleTick <= tick);
  const bids = eligible.filter(o => o.side === "buy").sort((a,b) => b.limitPriceCents-a.limitPriceCents || a.acceptedSequence-b.acceptedSequence);
  const asks = eligible.filter(o => o.side === "sell").sort((a,b) => a.limitPriceCents-b.limitPriceCents || a.acceptedSequence-b.acceptedSequence);
  const fills: IntendedFillV101[] = [];
  if(options?.halted)return fills;
  for (const bid of bids) for (const ask of asks) {
    if (!bid.remainingUnits) break;
    if (!ask.remainingUnits || ask.limitPriceCents > bid.limitPriceCents || ask.ownerId === bid.ownerId) continue;
    const quantityUnits = Math.min(bid.remainingUnits, ask.remainingUnits);
    const executionPriceCents=bid.acceptedSequence < ask.acceptedSequence ? bid.limitPriceCents : ask.limitPriceCents;
    const halt=limitHaltForExecution(executionPriceCents,options?.band??null);
    fills.push({buyOrderId:bid.id,sellOrderId:ask.id,quantityUnits,
      executionPriceCents,
      buyLimitCents:bid.limitPriceCents,sellLimitCents:ask.limitPriceCents});
    bid.remainingUnits -= quantityUnits; ask.remainingUnits -= quantityUnits;
    if(halt)return fills;
  }
  return fills;
}

export function dailyPriceBand(previousCloseCents: number, firstPublicSession: boolean) {
  whole(previousCloseCents, "previous close", 1);
  if (firstPublicSession) return null;
  return {lowerCents:Number((BigInt(previousCloseCents)*80n+99n)/100n),upperCents:Number(BigInt(previousCloseCents)*120n/100n)};
}
export function limitHaltForExecution(priceCents: number, band: ReturnType<typeof dailyPriceBand>) {
  whole(priceCents, "execution price", 1);
  if (!band) return null;
  if (priceCents < band.lowerCents || priceCents > band.upperCents) throw new RangeError("Execution is outside the daily band.");
  // Low-price zero-width bands cannot be treated as a price movement.
  if (band.lowerCents === band.upperCents) return null;
  return priceCents === band.upperCents ? "limit_up" as const : priceCents === band.lowerCents ? "limit_down" as const : null;
}
function seeded(seed: string) {
  let h=2166136261;
  for (let i=0;i<seed.length;i++) h=Math.imul(h^seed.charCodeAt(i),16777619);
  return ((h>>>0)/4294967295)*2-1;
}
export function indicativeEstimate(input: {
  assetId:string;tickKey:string;lastTradeCents:number;previousEstimateCents:number;
  previousPressure:number;bidDepth:number;askDepth:number;bestBidCents?:number;bestAskCents?:number;
  newsSentiment:number;band:ReturnType<typeof dailyPriceBand>;
}) {
  whole(input.lastTradeCents,"last trade",1);whole(input.previousEstimateCents,"previous estimate",1);
  for (const v of [input.previousPressure,input.bidDepth,input.askDepth,input.newsSentiment]) if (!Number.isFinite(v)) throw new RangeError("Invalid market input.");
  if (input.bidDepth<0||input.askDepth<0) throw new RangeError("Depth cannot be negative.");
  const total=input.bidDepth+input.askDepth, d=total?(input.bidDepth-input.askDepth)/total:0;
  const pressure=.8*Math.max(-1,Math.min(1,input.previousPressure))+.2*d;
  const noise=seeded(`v101:${input.assetId}:${input.tickKey}`);
  const r=Math.max(-.0015,Math.min(.0015,.001*pressure+.0002*noise+.0003*Math.max(-1,Math.min(1,input.newsSentiment))));
  let low=Math.ceil(input.lastTradeCents*.98), high=Math.floor(input.lastTradeCents*1.02);
  if (input.band) {low=Math.max(low,input.band.lowerCents);high=Math.min(high,input.band.upperCents);}
  if (input.bestBidCents!=null) whole(input.bestBidCents,"best bid",1);
  if (input.bestAskCents!=null) whole(input.bestAskCents,"best ask",1);
  if (input.bestBidCents!=null && input.bestAskCents!=null) {
    if(input.bestBidCents>=input.bestAskCents) return {estimateCents:null,pressure,reason:"crossed_book" as const};
    low=Math.max(low,input.bestBidCents);high=Math.min(high,input.bestAskCents);
  }
  return {estimateCents:low>high?null:Math.max(low,Math.min(high,Math.round(input.previousEstimateCents*(1+r)))),pressure,
    reason:low>high?"book_gap" as const:null};
}

export interface MarketHistoryRequest { range:"1D"|"1W"|"1M"|"ALL"; interval:"minute"|"hour"|"day"|"week"|"month"; series:PriceSeries; limit:number }
export function validateMarketHistoryRequest(input: MarketHistoryRequest) {
  if (!["1D","1W","1M","ALL"].includes(input.range) || !["minute","hour","day","week","month"].includes(input.interval) || !["trade","indicative","legacy_quote"].includes(input.series)) throw new RangeError("Invalid history selection.");
  whole(input.limit,"history limit",1,500);
  return input;
}

export interface RecordedTradeV101 {id:string;assetId:string;priceCents:number;quantityUnits:number;effectiveAt:number;sequence:number}
export function tradeCandle(assetId:string,startAt:number,endAt:number,trades:readonly RecordedTradeV101[],previousCloseCents:number|null,complete:boolean,revision:number):CandleV101 {
  whole(startAt,"bucket start");whole(endAt,"bucket end",startAt+1);whole(revision,"revision");
  if(previousCloseCents!==null)whole(previousCloseCents,"previous close",1);
  const seen=new Set<string>();
  const selected=trades.filter(t=>t.assetId===assetId&&t.effectiveAt>=startAt&&t.effectiveAt<endAt).map(t=>{
    if(!t.id||seen.has(t.id))throw new RangeError("Duplicate or missing trade receipt.");seen.add(t.id);
    whole(t.priceCents,"trade price",1);whole(t.quantityUnits,"trade quantity",1);whole(t.effectiveAt,"trade time");whole(t.sequence,"trade sequence",1);
    return t;
  }).sort((a,b)=>a.effectiveAt-b.effectiveAt||a.sequence-b.sequence);
  const prices=selected.map(t=>t.priceCents),volume=selected.reduce((sum,t)=>sum+BigInt(t.quantityUnits),0n);
  if(volume>BigInt(Number.MAX_SAFE_INTEGER))throw new RangeError("Volume exceeds safe precision.");
  return {assetId,series:"trade",startAt,endAt,openCents:prices[0]??previousCloseCents,highCents:prices.length?Math.max(...prices):previousCloseCents,
    lowCents:prices.length?Math.min(...prices):previousCloseCents,closeCents:prices.at(-1)??previousCloseCents,
    volumeUnits:Number(volume),tradeCount:selected.length,carried:!selected.length&&previousCloseCents!==null,complete,revision};
}
