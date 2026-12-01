import { describe,it,expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync,readdirSync } from "node:fs";
import { TestD1 } from "../../../joe-banking/tests/database";
import { authorizeTickChild,assertTickChild,bindTickChild,releaseFinancialLock,guardTickRecovery } from "../../workers/exchange-api/src/lib/tick-authority";
import type { Env } from "../../workers/exchange-api/src/env";
import { runScheduledTick } from "../../workers/market-engine/src/scheduled-tick";
import { beginTick } from "../../workers/market-engine/src/exchange-lock";

class UnseededExchange extends TestD1 {
  constructor(newSchema=true){
    super(false,false);this.db.close();this.db=new DatabaseSync(":memory:");
    const dir=new URL("../../database/migrations/",import.meta.url);
    for(const f of readdirSync(dir).filter(f=>f.endsWith('.sql')&&(newSchema||parseInt(f)<12)).sort())this.db.exec(readFileSync(new URL(f,dir),"utf8"));
  }
}
function fixture(db:UnseededExchange) {
  db.db.exec(`INSERT INTO users(id,email,username,password_hash,password_salt,role,status) VALUES('fixture-trader','fixture@example.test','fixture-trader','NOT_A_LOGIN','NOT_A_LOGIN','member','active');
    INSERT INTO assets(id,ticker,name,asset_type,description,current_price_cents,open_price_cents,high_price_cents,low_price_cents,close_price_cents,previous_close_cents,hourly_cap,daily_cap)
    VALUES('fixture-stock','FXT','Fixture stock','stock','Isolated schema test',2000,2000,2000,2000,2000,2000,.1,.2);
    INSERT INTO orders(id,user_id,asset_id,side,quantity,remaining_quantity,limit_price_cents,status) VALUES('legacy-order','fixture-trader','fixture-stock','buy',1,1,2000,'open');`);
}
function childFixture(db:UnseededExchange) {
  fixture(db);
  db.db.exec(`INSERT INTO orders(id,user_id,asset_id,side,quantity,remaining_quantity,limit_price_cents,status,pricing_model,eligible_tick_key)
      VALUES('new-bid','fixture-trader','fixture-stock','buy',1,1,2010,'open','v101','2026-11-30T14:01'),('new-ask','fixture-trader','fixture-stock','sell',1,1,2005,'open','v101','2026-11-30T14:01');
    INSERT INTO market_ticks(id,tick_key,market_date,market_hour) VALUES('tick_v101_fixture','2026-11-30T14:01','2026-11-30',14);
    INSERT INTO market_batches_v101(id,tick_key,market_tick_id,state,snapshot_max_sequence,market_revision,lease_expires_at) VALUES('batch','2026-11-30T14:01','tick_v101_fixture','settling',2,1,2000);
    INSERT INTO market_fill_intents_v101(id,parent_id,fill_sequence,buy_order_id,sell_order_id,quantity_units,execution_price_cents,idempotency_key,state,evidence_json)
      VALUES('fill','batch',1,'new-bid','new-ask',1,2005,'fixture-fill-key','planned','{}');
    INSERT INTO financial_mutex(id,operation_id) VALUES('market','tick_v101_fixture');`);
}
const operation=`exchange_${"a".repeat(64)}`;
describe("1.0.1-beta unseeded Exchange foundations",()=>{
  it("preserves existing books/prices and creates no accounts or market publications",()=>{
    const db=new UnseededExchange(false);try{
      fixture(db);const users=db.db.prepare("SELECT * FROM users").all(),assets=db.db.prepare("SELECT * FROM assets").all(),orders=db.db.prepare("SELECT * FROM orders").all();
      db.db.exec(readFileSync(new URL("../../database/migrations/0012_v101_market_foundations.sql",import.meta.url),"utf8"));
      expect(db.db.prepare("SELECT * FROM users").all()).toEqual(users);
      const afterAsset=db.db.prepare("SELECT * FROM assets").get()!,afterOrder=db.db.prepare("SELECT * FROM orders").get()!;
      for(const [key,value] of Object.entries(assets[0]))expect(afterAsset[key]).toEqual(value);
      for(const [key,value] of Object.entries(orders[0]))expect(afterOrder[key]).toEqual(value);
      expect(afterAsset.price_model).toBe("legacy_quote");expect(afterOrder.pricing_model).toBe("legacy");
      for(const table of ["market_order_acceptances","market_batches_v101","market_fill_intents_v101","company_public_offerings_v101"])expect(db.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n).toBe(0);
    }finally{db.db.close();}
  });
  it("allocates immutable acceptance sequences only to new-model orders",()=>{
    const db=new UnseededExchange();try{
      childFixture(db);
      expect(db.db.prepare("SELECT order_id,sequence FROM market_order_acceptances ORDER BY sequence").all()).toEqual([{order_id:"new-bid",sequence:1},{order_id:"new-ask",sequence:2}]);
      expect(()=>db.db.exec("UPDATE orders SET limit_price_cents=2100 WHERE id='new-bid'")).toThrow("ORDER_TERMS_IMMUTABLE");
      expect(()=>db.db.exec("DELETE FROM market_order_acceptances")).toThrow("ACCEPTANCE_IMMUTABLE");
      db.db.exec("UPDATE orders SET limit_price_cents=2001 WHERE id='legacy-order'");
    }finally{db.db.close();}
  });
  it("requires an internal branded child authority and the current parent lease",async()=>{
    const db=new UnseededExchange();try{
      childFixture(db);const env={DB:db as unknown as D1Database} as Env;
      const authority=await authorizeTickChild(env,"batch","fill",operation,1000);
      await expect(assertTickChild(env,{...authority},operation,1000)).rejects.toMatchObject({code:"INTERNAL_TICK_AUTHORITY_REQUIRED"});
      await expect(assertTickChild(env,authority,operation,1000)).resolves.toBeUndefined();
      await expect(assertTickChild(env,authority,`exchange_${"b".repeat(64)}`,1000)).rejects.toThrow();
      const bind=await bindTickChild(env,authority,operation,1000);
      await db.batch([db.prepare("INSERT INTO financial_operations(id,actor_id,request_hash,state) VALUES(?,'matcher','hash','planning')").bind(operation),bind as any]);
      await releaseFinancialLock(env,operation).run();
      expect(db.db.prepare("SELECT operation_id FROM financial_mutex").get()?.operation_id).toBe("tick_v101_fixture");
      await expect(guardTickRecovery(env,"tick_v101_fixture")).rejects.toMatchObject({code:"TICK_RECOVERY_REQUIRED"});
      await expect(assertTickChild(env,authority,operation,2000)).rejects.toThrow("lease");
      expect(()=>db.db.exec("UPDATE market_batches_v101 SET state='complete' WHERE id='batch'")).toThrow("TICK_CHILDREN_PENDING");
      expect(()=>db.db.exec("UPDATE market_fill_intents_v101 SET execution_price_cents=2006 WHERE id='fill'")).toThrow("FILL_INTENT_IMMUTABLE");
      expect(()=>db.db.exec("UPDATE market_fill_intents_v101 SET state='complete' WHERE id='fill'")).toThrow("FILL_STATE_CONFLICT");
      db.db.exec("UPDATE market_fill_intents_v101 SET state='bank_pending' WHERE id='fill'; UPDATE market_fill_intents_v101 SET state='bank_committed' WHERE id='fill'; UPDATE market_fill_intents_v101 SET state='complete' WHERE id='fill'; UPDATE market_batches_v101 SET state='complete' WHERE id='batch'");
      await expect(guardTickRecovery(env,"tick_v101_fixture")).resolves.toBeUndefined();
    }finally{db.db.close();}
  });
  it("does not let legacy timeout cleanup steal or restart a versioned parent tick",async()=>{
    const db=new UnseededExchange();try{
      childFixture(db);
      db.db.exec("UPDATE market_ticks SET started_at='2000-01-01 00:00:00' WHERE id='tick_v101_fixture'");
      const env={DB:db as unknown as D1Database,BANKING_MODE:"connected",INTERNAL_API_KEY:"fixture-only"};
      await expect(beginTick(env.DB,"new-legacy-tick","2026-11-30T14:01","2026-11-30",14,0)).resolves.toBeNull();
      await expect(runScheduledTick(env,new Date("2026-11-30T19:02:00Z"))).rejects.toThrow();
      expect(db.db.prepare("SELECT operation_id FROM financial_mutex WHERE id='market'").get()?.operation_id).toBe("tick_v101_fixture");
      expect(db.db.prepare("SELECT status FROM market_ticks WHERE id='tick_v101_fixture'").get()?.status).toBe("running");
      expect(db.db.prepare("SELECT state FROM market_fill_intents_v101 WHERE id='fill'").get()?.state).toBe("planned");
    }finally{db.db.close();}
  });
  it("rejects invalid offering math and fabricated quiet-bar volume",()=>{
    const db=new UnseededExchange();try{
      fixture(db);
      const insert=db.db.prepare("INSERT INTO company_public_offerings_v101(id,bank_company_id,owner_user_id,ticker,state,cash_snapshot_cents,total_shares,public_shares,initial_price_cents,locked_capital_cents,terms_hash) VALUES(?,?,'fixture-trader',?,'draft',500000,1000,?,?,100000,'terms')");
      expect(()=>insert.run("bad","bank-bad","BAD",499,500)).toThrow();
      expect(()=>insert.run("low","bank-low","LOW",500,499)).toThrow();
      insert.run("valid","bank-valid","VLD",500,500);
      const candle=db.db.prepare("INSERT INTO market_candles_v101(asset_id,series,interval_key,start_at,end_at,open_cents,high_cents,low_cents,close_cents,volume_units,trade_count,carried,complete,revision) VALUES('fixture-stock','trade','minute',1,61,?,?,?,?,?,?,?,1,1)");
      expect(()=>candle.run(2000,null,2000,2000,1,1,0)).toThrow();
      expect(()=>candle.run(2000,2000,2000,2000,1,0,1)).toThrow();
      candle.run(2000,2000,2000,2000,0,0,1);
    }finally{db.db.close();}
  });
});
