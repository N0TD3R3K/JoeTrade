import { describe, it, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { TestD1 } from "../../../joe-banking/tests/database";
import { runScheduledTick } from "../../workers/market-engine/src/scheduled-tick";

// An in-memory SQL-call baseline, not a Cloudflare rows-billed measurement.
// No reference-data seeds, users, HTTP listeners or persistent database files.
function measuredDatabase(db: TestD1) {
  const stats={readStatements:0,writeStatements:0,returnedRows:0,batches:0};
  type NativeStatement=ReturnType<TestD1["prepare"]>;
  const originals=new WeakMap<object,NativeStatement>();
  const statements=new WeakMap<object,string>();
  const count=(sql:string)=>{if(/^\s*SELECT\b/i.test(sql))stats.readStatements++;else stats.writeStatements++;};
  const wrap=(native:NativeStatement,sql:string):any=>{
    const wrapped={
      bind:(...values:any[])=>wrap(native.bind(...values),sql),
      first:async()=>{count(sql);const result=await native.first();stats.returnedRows+=result?1:0;return result;},
      all:async()=>{count(sql);const result=await native.all();stats.returnedRows+=result.results.length;return result;},
      run:async()=>{count(sql);return native.run();},
    };
    originals.set(wrapped,native);statements.set(wrapped,sql);return wrapped;
  };
  const connection={
    prepare:(sql:string)=>wrap(db.prepare(sql),sql),
    batch:async(items:object[])=>{
      stats.batches++;items.forEach(item=>count(statements.get(item)!));
      return db.batch(items.map(item=>originals.get(item)!));
    },
  } as unknown as D1Database;
  return {connection,stats};
}
describe("unseeded legacy tick SQL baseline before Stage 2 batching",()=>{
  it.each([12,100,500])("profiles %i listings without running a website",async listings=>{
    const db=new TestD1(false,false);db.db.close();db.db=new DatabaseSync(":memory:");
    try{
      const dir=new URL("../../database/migrations/",import.meta.url);
      for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort())db.db.exec(readFileSync(new URL(file,dir),"utf8"));
      const insert=db.db.prepare("INSERT INTO assets(id,ticker,name,asset_type,description,current_price_cents,open_price_cents,high_price_cents,low_price_cents,close_price_cents,previous_close_cents,hourly_cap,daily_cap) VALUES(?,?,?,'stock','Memory-only cost fixture',2000,2000,2000,2000,2000,2000,.1,.2)");
      for(let i=0;i<listings;i++)insert.run(`profile-${i}`,`Q${String.fromCharCode(65+Math.floor(i/26))}${String.fromCharCode(65+i%26)}`,`Profile company ${i}`);
      const {connection,stats}=measuredDatabase(db),start=performance.now();
      const result=await runScheduledTick({DB:connection,BANKING_MODE:"connected",INTERNAL_API_KEY:"memory-only"},new Date("2026-11-30T19:01:00Z"));
      const elapsedMs=Math.round((performance.now()-start)*100)/100;
      expect(result.status).toBe("complete");expect(result.assetCount).toBe(listings);
      expect(db.db.prepare("SELECT COUNT(*) AS n FROM price_points").get()?.n).toBe(listings);
      expect(db.db.prepare("SELECT COUNT(*) AS n FROM users").get()?.n).toBe(0);
      console.info("V101_SQL_BASELINE",JSON.stringify({listings,...stats,elapsedMs,unit:"SQLite statements and rows returned, not D1 billed rows"}));
    }finally{db.db.close();}
  });
});
