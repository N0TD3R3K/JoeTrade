import { beforeEach,afterEach,describe,it,expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync,readdirSync } from "node:fs";
import { TestD1 } from "../../../joe-banking/tests/database";
import { runScheduledTick } from "../../workers/market-engine/src/scheduled-tick";
import engine from "../../workers/market-engine/src/index";
import { isScheduledMarketTick,marketTradingStatus,nextScheduledMarketTick,calculateNextPrice } from "@joese/market-rules";
import { newsImpactForAsset } from "../../workers/market-engine/src/news-impact";
class ExchangeDB extends TestD1 {
 constructor(){super();this.db.close();this.db=new DatabaseSync(":memory:");const dir=new URL("../../database/migrations/",import.meta.url);for(const file of readdirSync(dir).filter(f=>f.endsWith(".sql")).sort())this.db.exec(readFileSync(new URL(file,dir),"utf8"));this.db.exec(readFileSync(new URL("../../database/seed/0001_reference_data.sql",import.meta.url),"utf8"));this.db.exec("DELETE FROM news_events");}
}
describe("Minute market engine beta",()=>{
 let db:ExchangeDB;
 const env=()=>({DB:db as unknown as D1Database,BANKING_MODE:"connected",INTERNAL_API_KEY:"isolated-minute-engine-test-secret-000"});
 const asset=()=>db.db.prepare("SELECT * FROM assets WHERE ticker='JOE'").get() as any;
 beforeEach(()=>db=new ExchangeDB());afterEach(()=>db.db.close());
 it("ticks every session minute with a single 22:00 closing tick in winter and summer",()=>{
  for(const date of ["2026-11-29T19:17:00Z","2026-06-01T18:17:00Z","2026-11-30T03:00:00Z","2026-06-02T02:00:00Z"])expect(isScheduledMarketTick(new Date(date))).toBe(true);
  for(const date of ["2026-11-29T18:59:00Z","2026-11-30T03:01:00Z","2026-06-01T17:59:00Z","2026-06-02T02:01:00Z"])expect(isScheduledMarketTick(new Date(date))).toBe(false);
  expect(marketTradingStatus(new Date("2026-11-29T19:00:00Z"))).toBe("open");expect(marketTradingStatus(new Date("2026-11-30T02:59:00Z"))).toBe("open");expect(marketTradingStatus(new Date("2026-11-30T03:00:00Z"))).toBe("closed");
  expect(nextScheduledMarketTick(new Date("2026-11-29T19:17:37Z")).toISOString()).toBe("2026-11-29T19:18:00.000Z");
  expect(nextScheduledMarketTick(new Date("2026-03-07T03:01:00Z")).toISOString()).toBe("2026-03-07T19:00:00.000Z");
  expect(nextScheduledMarketTick(new Date("2026-03-08T03:01:00Z")).toISOString()).toBe("2026-03-08T18:00:00.000Z");
 });
 it("deduplicates by minute and retains the same opening/high/low and hourly anchor across the first hour",async()=>{
  const start=asset().current_price_cents;
  for(let minute=0;minute<60;minute++){
   const when=new Date(Date.UTC(2026,10,29,19,minute));expect((await runScheduledTick(env(),when)).status).toBe("complete");
   const row=asset();expect(row.open_price_cents).toBe(start);expect(row.tick_hour_open_cents).toBe(start);expect(row.current_price_cents).toBeGreaterThanOrEqual(Math.round(start*.88));expect(row.current_price_cents).toBeLessThanOrEqual(Math.round(start*1.12));expect(row.high_price_cents).toBeGreaterThanOrEqual(row.current_price_cents);expect(row.low_price_cents).toBeLessThanOrEqual(row.current_price_cents);
  }
  const before=asset();expect((await runScheduledTick(env(),new Date("2026-11-29T19:59:59Z"))).status).toBe("duplicate");expect(asset().current_price_cents).toBe(before.current_price_cents);
  await runScheduledTick(env(),new Date("2026-11-29T20:00:00Z"));expect(asset().tick_hour_open_cents).toBe(before.current_price_cents);expect(asset().open_price_cents).toBe(start);
 });
 it("closes once a day and does not count each minute as a below-J$1 daily close",async()=>{
  db.db.exec("UPDATE assets SET current_price_cents=50,open_price_cents=50,high_price_cents=50,low_price_cents=50 WHERE ticker='JOE'");
  await runScheduledTick(env(),new Date("2026-11-30T02:59:00Z"));expect(asset().below_one_close_count).toBe(0);
  await runScheduledTick(env(),new Date("2026-11-30T03:00:00Z"));expect(asset().below_one_close_count).toBe(1);
  expect((await runScheduledTick(env(),new Date("2026-11-30T03:00:30Z"))).status).toBe("duplicate");
  expect((await runScheduledTick(env(),new Date("2026-11-30T03:01:00Z"))).status).toBe("ignored");expect(asset().below_one_close_count).toBe(1);
 });
 it("preserves the cumulative hourly cap instead of multiplying it by 60",()=>{
  let price=10000;for(let i=0;i<60;i++)price=calculateNextPrice({currentPriceCents:price,openingPriceCents:10000,hourOpeningPriceCents:10000,ordinaryReturn:.02,marketMood:0,newsImpact:0,demandPressure:0,hourlyCap:.12,dailyCap:.35}).nextPriceCents;expect(price).toBe(11200);
 });
 it("decays ordinary news in minute ticks instead of repeating an hourly impact 60 times",async()=>{
  db.db.exec("INSERT INTO news_events(id,headline,article,category,direction,severity,affected_tickers_json,duration_ticks,status,published_at) VALUES('minute-news','Test','Test','research','bullish','moderate','[\"JOE\"]',3,'published','2026-11-29 19:00:00')");
  const impact=[];for(let minute=0;minute<4;minute++)impact.push((await newsImpactForAsset(env().DB,"JOE",new Date(Date.UTC(2026,10,29,19,minute)))).total);
  expect(impact).toEqual([.015*.6,.015*.25,.015*.15,0]);
  db.db.exec("INSERT INTO news_events(id,headline,article,category,direction,severity,affected_tickers_json,duration_ticks,status,published_at) VALUES('future-news','Future','Future','research','bullish','moderate','[\"JOE\"]',3,'published','2026-11-29 19:05:30')");
  expect((await newsImpactForAsset(env().DB,"JOE",new Date("2026-11-29T19:05:00Z"))).total).toBe(0);
 });
 it("disables production timing overrides and denies an unconfigured manual engine key",async()=>{
  const req=(key?:string)=>new Request("https://engine.invalid/run",{method:"POST",headers:key?{"x-internal-api-key":key}:{},body:JSON.stringify({force:true,scheduledAt:"2026-11-29T12:00:00Z"})});
  expect((await engine.fetch(req(),{...env(),INTERNAL_API_KEY:undefined as any})).status).toBe(401);
  expect((await engine.fetch(req(env().INTERNAL_API_KEY),{...env(),ENVIRONMENT:"production"})).status).toBe(403);
 });
});
