import {describe,it,expect} from "vitest";
import {DatabaseSync} from "node:sqlite";
import {readFileSync,readdirSync} from "node:fs";
import {TestD1} from "../../../joe-banking/tests/database";
import {runMinuteMarket} from "../../workers/exchange-api/src/lib/minute-market";
import type {Env} from "../../workers/exchange-api/src/env";
// SQL statements, D1 RPCs and returned rows are distinct from billed rows scanned.
describe("steady quiet minute cost on unseeded memory listings",()=>{
 it.each([12,100,500])("profiles %i listings with bounded database RPCs",async listings=>{
  const memory=new TestD1(false,false);memory.db.close();memory.db=new DatabaseSync(":memory:");
  try{
   const dir=new URL("../../database/migrations/",import.meta.url);for(const f of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort())memory.db.exec(readFileSync(new URL(f,dir),"utf8"));
   memory.db.exec("UPDATE market_model_runtime SET model='v101'");
   const insert=memory.db.prepare("INSERT INTO assets(id,ticker,name,asset_type,description,current_price_cents,open_price_cents,high_price_cents,low_price_cents,close_price_cents,previous_close_cents,hourly_cap,daily_cap,price_model,reference_price_cents) VALUES(?,?,'Memory fixture','stock','No seeds or users',2000,2000,2000,2000,2000,2000,.2,.2,'trade',2000)");
   for(let i=0;i<listings;i++)insert.run(`profile-${i}`,`Q${String.fromCharCode(65+Math.floor(i/26))}${String.fromCharCode(65+i%26)}`);
   const stats={readStatements:0,writeStatements:0,returnedRows:0,batches:0,databaseRpcs:0};let measuring=false;
   const originals=new WeakMap<object,ReturnType<TestD1["prepare"]>>(),sqls=new WeakMap<object,string>();
   const count=(sql:string)=>{if(!measuring)return;if(/^\s*(SELECT|WITH)\b/i.test(sql))stats.readStatements++;else stats.writeStatements++;};
   const wrap=(native:ReturnType<TestD1["prepare"]>,sql:string):any=>{const item={bind:(...v:any[])=>wrap(native.bind(...v),sql),first:async()=>{count(sql);if(measuring)stats.databaseRpcs++;const result=await native.first();if(measuring)stats.returnedRows+=result?1:0;return result;},all:async()=>{count(sql);if(measuring)stats.databaseRpcs++;const result=await native.all();if(measuring)stats.returnedRows+=result.results.length;return result;},run:async()=>{count(sql);if(measuring)stats.databaseRpcs++;return native.run();}};originals.set(item,native);sqls.set(item,sql);return item;};
   const connection={prepare:(sql:string)=>wrap(memory.prepare(sql),sql),batch:async(items:object[])=>{if(measuring){stats.batches++;stats.databaseRpcs++;}items.forEach(item=>count(sqls.get(item)!));const result=await memory.batch(items.map(item=>originals.get(item)!));if(measuring)result.forEach(r=>{stats.returnedRows+=(r as any).results?.length??0;});return result;}} as unknown as D1Database;
   const e={DB:connection,BANKING_MODE:"connected"} as Env;
   await runMinuteMarket(e,new Date("2026-11-30T19:01:00Z"));measuring=true;const start=performance.now();
   expect((await runMinuteMarket(e,new Date("2026-11-30T19:02:00Z"))).status).toBe("complete");
   expect(stats.databaseRpcs).toBeLessThan(50);expect(stats.readStatements).toBeLessThan(35);
   expect(memory.db.prepare("SELECT COUNT(*) AS n FROM price_points").get()?.n).toBe(0);expect(memory.db.prepare("SELECT COUNT(*) AS n FROM market_candles_v101").get()?.n).toBe(0);expect(memory.db.prepare("SELECT COUNT(*) AS n FROM users").get()?.n).toBe(0);
   console.info("V101_STEADY_MINUTE_COST",JSON.stringify({listings,...stats,elapsedMs:Math.round((performance.now()-start)*100)/100,unit:"SQLite statements, returned rows and D1 RPCs; not Cloudflare billed rows"}));
  }finally{memory.db.close();}
 });
});
