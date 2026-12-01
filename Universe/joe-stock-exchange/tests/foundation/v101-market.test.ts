import { describe,it,expect } from "vitest";
import { parseLimitPriceCents,planMinuteFills,dailyPriceBand,limitHaltForExecution,indicativeEstimate,tradeCandle,validateMarketHistoryRequest,type FundedLimitOrder } from "../../../shared/releases/market-v101";

const order=(id:string,side:"buy"|"sell",price:number,seq:number,quantity=10):FundedLimitOrder=>({id,ownerId:`owner-${id}`,assetId:"test-stock",side,limitPriceCents:price,remainingUnits:quantity,acceptedSequence:seq,eligibleTick:100,reservationConfirmed:true});
describe("1.0.1-beta pure market contracts (no accounts)",()=>{
  it("parses decimal prices exactly and rejects unsafe or ambiguous input",()=>{
    expect(parseLimitPriceCents("20.05")).toBe(2005);expect(parseLimitPriceCents("5")).toBe(500);
    for(const value of ["0","-1","1.001","1e3","NaN","Infinity",""] )expect(()=>parseLimitPriceCents(value)).toThrow();
  });
  it("does not sell J$20.05 shares without an overlapping funded buyer",()=>{
    expect(planMinuteFills([order("ask","sell",2005,1),order("bid","buy",1995,2)],"test-stock",10,100)).toEqual([]);
    expect(planMinuteFills([order("ask","sell",2005,1),{...order("bid","buy",2010,2),reservationConfirmed:false}],"test-stock",10,100)).toEqual([]);
  });
  it.each([[1,2,2005],[2,1,2010]])("uses one resting price inside both limits",(sellSeq,buySeq,price)=>{
    const fills=planMinuteFills([order("ask","sell",2005,sellSeq),order("bid","buy",2010,buySeq)],"test-stock",10,100);
    expect(fills).toEqual([{buyOrderId:"bid",sellOrderId:"ask",quantityUnits:10,executionPriceCents:price,buyLimitCents:2010,sellLimitCents:2005}]);
  });
  it("fills better prices then FIFO without mutating the input book",()=>{
    const book=[order("later","sell",2005,3,2),order("first","sell",2005,1,2),order("better","sell",2000,4,2),order("buyer","buy",2010,2,5)];
    const before=structuredClone(book),fills=planMinuteFills(book,"test-stock",10,100);
    expect(fills.map(f=>[f.sellOrderId,f.quantityUnits])).toEqual([["better",2],["first",2],["later",1]]);expect(book).toEqual(before);
  });
  it("excludes self-trades, after-cutoff orders and later ticks",()=>{
    const bid=order("bid","buy",2100,1),ask={...order("ask","sell",2000,2),ownerId:bid.ownerId};
    expect(planMinuteFills([bid,ask],"test-stock",2,100)).toHaveLength(0);
    expect(planMinuteFills([bid,{...ask,ownerId:"other",eligibleTick:101}],"test-stock",2,100)).toHaveLength(0);
    expect(planMinuteFills([bid,{...ask,ownerId:"other"}],"test-stock",1,100)).toHaveLength(0);
    expect(()=>planMinuteFills([bid,{...ask,acceptedSequence:1}],"test-stock",2,100)).toThrow("unique");
  });
  it("stops the planned book at a real daily limit and preserves first-session exemption",()=>{
    const band=dailyPriceBand(10000,false);
    expect(band).toEqual({lowerCents:8000,upperCents:12000});
    const book=[order("ask","sell",12000,1,1),order("bid","buy",12000,2,4),order("ask2","sell",12000,3,1)];
    expect(planMinuteFills(book,"test-stock",10,100,{band})).toHaveLength(1);
    expect(planMinuteFills(book,"test-stock",10,100,{band,halted:true})).toHaveLength(0);
    expect(planMinuteFills(book,"test-stock",10,100,{band:dailyPriceBand(10000,true)})).toHaveLength(2);
    expect(limitHaltForExecution(8000,band)).toBe("limit_down");
    expect(()=>limitHaltForExecution(12001,band)).toThrow("outside");
    expect(limitHaltForExecution(1,dailyPriceBand(1,false))).toBeNull();
  });
  it("keeps indicative noise reproducible and separate from a printed trade",()=>{
    const input={assetId:"stock",tickKey:"2026-11-30T14:01",lastTradeCents:10000,previousEstimateCents:10000,previousPressure:0,bidDepth:100,askDepth:10,bestBidCents:9900,bestAskCents:10100,newsSentiment:0,band:dailyPriceBand(10000,false)};
    const a=indicativeEstimate(input);expect(indicativeEstimate(input)).toEqual(a);
    expect(a.estimateCents).toBeGreaterThanOrEqual(9900);expect(a.estimateCents).toBeLessThanOrEqual(10100);
    expect(input.lastTradeCents).toBe(10000);
    expect(indicativeEstimate({...input,bestBidCents:10400,bestAskCents:11000})).toMatchObject({estimateCents:null,reason:"book_gap"});
    expect(indicativeEstimate({...input,bestBidCents:10100,bestAskCents:10000}).reason).toBe("crossed_book");
  });
  it("makes actual OHLC from ordered settled trades with separate quiet/unknown bars",()=>{
    const trades=[{id:"b",assetId:"stock",priceCents:2010,quantityUnits:2,effectiveAt:105,sequence:2},{id:"a",assetId:"stock",priceCents:2005,quantityUnits:3,effectiveAt:105,sequence:1},{id:"next",assetId:"stock",priceCents:1000,quantityUnits:5,effectiveAt:160,sequence:3}];
    expect(tradeCandle("stock",100,160,trades,null,true,1)).toMatchObject({series:"trade",openCents:2005,highCents:2010,lowCents:2005,closeCents:2010,volumeUnits:5,tradeCount:2,carried:false});
    expect(tradeCandle("stock",200,260,[],2010,true,2)).toMatchObject({openCents:2010,closeCents:2010,tradeCount:0,volumeUnits:0,carried:true});
    expect(tradeCandle("stock",200,260,[],null,true,2)).toMatchObject({openCents:null,closeCents:null,carried:false});
    expect(()=>tradeCandle("stock",100,160,[trades[0],trades[0]],null,true,1)).toThrow("Duplicate");
  });
  it("bounds history rather than fetching unbounded ALL",()=>{
    expect(validateMarketHistoryRequest({range:"ALL",interval:"month",series:"trade",limit:200}).limit).toBe(200);
    expect(()=>validateMarketHistoryRequest({range:"ALL",interval:"minute",series:"trade",limit:501})).toThrow();
  });
});
