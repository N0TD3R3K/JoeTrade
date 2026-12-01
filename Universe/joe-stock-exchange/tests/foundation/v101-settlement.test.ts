import {describe,it,expect,vi,afterEach} from "vitest";
import {DatabaseSync} from "node:sqlite";
import {readFileSync,readdirSync} from "node:fs";
import {TestD1} from "../../../joe-banking/tests/database";
import bankingWorker from "../../../joe-banking/src/index";
import {economyCommand} from "../../../joe-banking/src/economy/routes";
import {admissionQuote} from "../../../joe-banking/src/economy/release-v101";
import {bankComponent} from "../../../joe-banking/src/economy/circulation";
import {sha256} from "../../../joe-banking/src/http";
import type {Customer} from "../../../joe-banking/src/env";
import type {Env} from "../../workers/exchange-api/src/env";
import {V101_POLICY} from "../../../shared/releases/v101";
import {buyReservationCents} from "../../../shared/releases/market-v101";
import {runMinuteMarket} from "../../workers/exchange-api/src/lib/minute-market";
import {syncPublicAdmissions} from "../../workers/exchange-api/src/lib/public-admissions";
import {runScheduledTick} from "../../workers/market-engine/src/scheduled-tick";
import {handleMarketHistory} from "../../workers/exchange-api/src/routes/market-history";
import {nextScheduledMarketTick,newYorkMarketParts} from "@joese/market-rules";
class ExchangeMemory extends TestD1 {
  rpcCalls=0;
  constructor(){super(false,false);this.db.close();this.db=new DatabaseSync(":memory:");const dir=new URL("../../database/migrations/",import.meta.url);for(const f of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort())this.db.exec(readFileSync(new URL(f,dir),"utf8"));}
  prepare(sql:string):ReturnType<TestD1["prepare"]>{
    const wrap=(native:ReturnType<TestD1["prepare"]>):any=>({bind:(...v:any[])=>wrap(native.bind(...v)),first:async()=>{this.rpcCalls++;return native.first();},all:async()=>{this.rpcCalls++;return native.all();},run:async()=>{this.rpcCalls++;return native.run();},runSync:()=>native.runSync()});return wrap(super.prepare(sql));
  }
  async batch(statements:any[]){this.rpcCalls++;return super.batch(statements);}
}
const secret="memory-service-secret-only-12345678901234567890";
afterEach(()=>vi.unstubAllGlobals());
function person(db:TestD1,id:string,role="member") {
  db.db.prepare("INSERT INTO bank_customers(id,joe_auth_user_id,display_name,username,email,role,status) VALUES(?,?,?,?,?,?,'active')").run(id,`subject-${id}`,id,id,`${id}@example.test`,role);
  db.db.prepare("INSERT INTO bank_accounts(id,customer_id,account_kind) VALUES(?,?,'transaction')").run(`${id}:cash`,id);
  return db.db.prepare("SELECT * FROM bank_customers WHERE id=?").get(id) as unknown as Customer;
}
function grant(db:TestD1,id:string,account:string,amount:number) {
  db.db.prepare("INSERT INTO ledger_transactions(id,transaction_type,business_reference,description) VALUES(?,'opening_grant',?,'Memory-only fixture funds')").run(id,id);
  db.db.prepare("INSERT INTO ledger_lines(id,transaction_id,account_id,amount_cents) VALUES(?,?,?,-?)").run(`${id}:debit`,id,"economy-issuance",amount);
  db.db.prepare("INSERT INTO ledger_lines(id,transaction_id,account_id,amount_cents) VALUES(?,?,?,?)").run(`${id}:credit`,id,account,amount);
  db.db.prepare("UPDATE ledger_transactions SET state='posted' WHERE id=?").run(id);
}
async function setup(scheduledAt?:Date) {
  const bank=new TestD1(true,false),stock=new ExchangeMemory(),staff=person(bank,"fixture-staff","administrator"),buyer=person(bank,"fixture-buyer"),seller=person(bank,"fixture-seller");
  const current=Math.floor(Date.now()/1000);
  bank.db.prepare("INSERT INTO economy_policy_versions(id,version,state,rules_json,approved_by,approved_at) VALUES('fixture-base',1,'approved',?,'fixture-staff',?)").run(JSON.stringify({initialRatePpm:10000,lendingBudgetCents:1000000,loans:[],openingGrantsEnabled:false}),current);
  bank.db.prepare("UPDATE economy_runtime SET active_policy_id='fixture-base',rate_ppm=10000,rate_version=1,rate_checkpoint=?").run(current);
  bank.db.prepare("INSERT INTO economy_rate_history(version,rate_ppm,effective_at) VALUES(1,10000,?)").run(current);
  let n=0;const command=(actor:Customer,action:string,input:Record<string,unknown>)=>economyCommand(bank.env(),actor,`fixture_native_${++n}`,action,input,current) as Promise<any>;
  await command(staff,"v101.activate",{confirm:true,rulesHash:await sha256(JSON.stringify(V101_POLICY))});await command(staff,"v101.capital.increase",{confirm:true});
  grant(bank,"fixture-funds-buyer",`${buyer.id}:cash`,1000000);grant(bank,"fixture-funds-seller",`${seller.id}:cash`,1000000);
  for(const p of [buyer,seller])stock.db.prepare("INSERT INTO users(id,email,username,password_hash,password_salt,role,status,joe_auth_user_id,bank_customer_id) VALUES(?,?,?,'SSO_ONLY','SSO_ONLY','member','active',?,?)").run(p.id,p.email,p.username,p.joe_auth_user_id,p.id);
  stock.db.exec("UPDATE market_model_runtime SET model='v101'");
  const env={...stock.env(),DB:stock as unknown as D1Database,ENVIRONMENT:"local",LOCAL_DEMO:"true",LOCAL_SERVICE_SECRET:secret,BANKING_MODE:"connected",BANKING_API_URL:"http://127.0.0.1:8788",JOEAUTH_ISSUER:"https://auth.example.test",ALLOWED_ORIGINS:"http://127.0.0.1:4173",ENFORCE_TRADING_SCHEDULE:"true"} as unknown as Env;
  const bankEnv={...bank.env(),JOESE_LOCAL_SERVICE_SECRET:secret};
  let loseReply=false,settleRequests=0;
  vi.stubGlobal("fetch",async(input:RequestInfo|URL,init?:RequestInit)=>{
    const req=input instanceof Request?input:new Request(String(input),init),body=req.method==="POST"?await req.clone().json() as Record<string,any>:null;
    const response=await bankingWorker.fetch(req,bankEnv);
    if(body?.action==="settle"){settleRequests++;if(loseReply){loseReply=false;throw new TypeError("Fixture lost reply after committed cash");}}
    return response;
  });
  let tick=scheduledAt??nextScheduledMarketTick(new Date(Date.now()+300000));if(newYorkMarketParts(tick).hour===22)tick=nextScheduledMarketTick(new Date(tick.getTime()+60000));
  const service=async(body:unknown)=>{const r=await bankingWorker.fetch(new Request("http://127.0.0.1:8788/internal/joese/operations",{method:"POST",headers:{"content-type":"application/json","x-local-service-secret":secret},body:JSON.stringify(body)}),bankEnv);const result=await r.json() as any;if(!r.ok)throw new Error(JSON.stringify(result));return result;};
  async function order(id:string,user:string,asset:string,side:string,quantity:number,price:number,eligible=tick.toISOString()) {
    const reserve=side==="buy"?buyReservationCents(price,quantity):0;
    await service(side==="buy"?{id,action:"reserve",customer_id:user,hold_id:id,amount_cents:reserve}:{id,action:"noop"});
    stock.db.prepare("INSERT INTO financial_operations(id,actor_id,request_hash,state,response_json) VALUES(?,?,?,'complete','{}')").run(id,user,id);
    stock.db.prepare("INSERT INTO financial_receipts(operation_id) VALUES(?)").run(id);
    if(side==="sell")stock.db.prepare("UPDATE holdings SET reserved_quantity=reserved_quantity+? WHERE user_id=? AND asset_id=? AND holding_kind='stock'").run(quantity,user,asset);
    stock.db.prepare("INSERT INTO orders(id,user_id,asset_id,side,quantity,remaining_quantity,limit_price_cents,reserved_cash_cents,pricing_model,eligible_tick_key) VALUES(?,?,?,?,?,?,?,?,'v101',?)").run(id,user,asset,side,quantity,quantity,price,reserve,eligible);
  }
  const asset=(id="fixture-stock",price=2000)=>{
    stock.db.prepare("INSERT INTO assets(id,ticker,name,asset_type,description,current_price_cents,open_price_cents,high_price_cents,low_price_cents,close_price_cents,previous_close_cents,hourly_cap,daily_cap,price_model,reference_price_cents) VALUES(?,?,'Fixture stock','stock','Memory-only test',?,?,?,?,?,?,.2,.2,'trade',?)").run(id,id==="fixture-stock"?"FXT":id,price,price,price,price,price,price,price);
    stock.db.prepare("INSERT INTO holdings(id,user_id,asset_id,holding_kind,quantity,average_cost_cents) VALUES(?,? ,?,'stock',100,1000)").run(`${id}:seller`,seller.id,id);return id;
  };
  const money=async()=>(await bankComponent(bank.env(),current)).metrics.globalCurrencyCents;
  return {bank,stock,env,staff,buyer,seller,tick,command,order,asset,money,lose:()=>{loseReply=true;},settleRequests:()=>settleRequests,close:()=>{bank.db.close();stock.db.close();}};
}
describe("minute settlement with a real Banking worker and no servers or demo seeds",()=>{
  it("keeps legacy matching within the parameter limit with many restricted identities",async()=>{
    const f=await setup();try{
      f.stock.db.exec("UPDATE market_model_runtime SET model='legacy'");f.env.ENFORCE_TRADING_SCHEDULE='false';const asset=f.asset();await f.order("fixture-legacy-ask",f.seller.id,asset,"sell",1,2005);await f.order("fixture-legacy-bid",f.buyer.id,asset,"buy",1,2010);
      const originalFetch=globalThis.fetch;vi.stubGlobal('fetch',async(input:RequestInfo|URL,init?:RequestInit)=>String(input instanceof Request?input.url:input).includes('/economy/trading-restrictions')?Response.json({data:Array.from({length:80},(_,i)=>({customerId:`fixture-restricted-${i}`}))}):originalFetch(input,init));
      const prepare=f.stock.prepare.bind(f.stock);f.stock.prepare=(sql:string)=>{const statement=prepare(sql),bind=statement.bind.bind(statement);statement.bind=(...values:any[])=>{expect(values.length).toBeLessThanOrEqual(100);return bind(...values);};return statement;};
      const {matchConnected}=await import('../../workers/exchange-api/src/routes/connected');expect(await matchConnected(f.env,asset,1)).toBe(1);
    }finally{f.close();}
  });
  it("ticks a quiet book without fabricating price prints, volume or currency",async()=>{
    const f=await setup();try{
      const asset=f.asset(),before=await f.money();await runMinuteMarket(f.env,f.tick);
      const result=await runMinuteMarket(f.env,new Date(f.tick.getTime()+60000));expect(result.status).toBe("complete");
      expect(f.stock.db.prepare("SELECT COUNT(*) AS n FROM trades").get()?.n).toBe(0);expect(f.stock.db.prepare("SELECT COUNT(*) AS n FROM market_candles_v101").get()?.n).toBe(0);
      expect(f.stock.db.prepare("SELECT last_trade_price_cents FROM assets WHERE id=?").get(asset)?.last_trade_price_cents).toBeNull();expect(await f.money()).toBe(before);expect(before).toBe(52000000);
    }finally{f.close();}
  });
  it("settles crossing orders at one resting price and returns price-improvement holds",async()=>{
    const f=await setup();try{
      const asset=f.asset(),before=await f.money();await f.order("fixture-ask",f.seller.id,asset,"sell",2,2005);await f.order("fixture-bid",f.buyer.id,asset,"buy",2,2010);
      f.stock.rpcCalls=0;const result=await runMinuteMarket(f.env,f.tick);expect(result.status).toBe("complete");console.info("V101_ONE_FILL_DB_RPCS",f.stock.rpcCalls);expect(f.stock.rpcCalls).toBeLessThanOrEqual(250);
      const trade=f.stock.db.prepare("SELECT * FROM trades").get()!;expect(trade.price_cents).toBe(2005);expect(trade.buyer_price_cents).toBe(2005);expect(trade.seller_price_cents).toBe(2005);expect(trade.spread_cents).toBe(0);
      expect(f.bank.db.prepare("SELECT remaining_cents FROM exchange_holds WHERE id='fixture-bid'").get()?.remaining_cents).toBe(0);
      expect(f.stock.db.prepare("SELECT current_price_cents FROM assets WHERE id=?").get(asset)?.current_price_cents).toBe(2005);
      expect(f.stock.db.prepare("SELECT trade_count,volume_units FROM market_candles_v101").get()).toMatchObject({trade_count:1,volume_units:2});expect(await f.money()).toBe(before);
    }finally{f.close();}
  });
  it("bounds invocation cost while continuing a multi-fill parent safely",async()=>{
    const f=await setup();try{
      const asset=f.asset();for(let i=0;i<9;i++)await f.order(`fixture-split-ask-${i}`,f.seller.id,asset,"sell",1,2000+i);await f.order("fixture-split-bid",f.buyer.id,asset,"buy",9,2010);
      f.stock.rpcCalls=0;let result=await runScheduledTick(f.env as any,f.tick);console.info("V101_MULTI_FILL_DB_RPCS",JSON.stringify({state:result.status,calls:f.stock.rpcCalls}));expect(f.stock.rpcCalls).toBeLessThanOrEqual(250);
      for(let pass=0;result.status==="recovering"&&pass<4;pass++){f.stock.rpcCalls=0;result=await runScheduledTick(f.env as any,f.tick);expect(f.stock.rpcCalls).toBeLessThanOrEqual(250);}
      expect(result.status).toBe("complete");expect(f.stock.db.prepare("SELECT COUNT(*) AS n FROM trades").get()?.n).toBe(9);
    }finally{f.close();}
  });
  it("recovers a closing batch after backlog, preserving orders eligible in the next session",async()=>{
    const f=await setup(new Date("2026-12-01T02:59:00Z"));try{
      const asset=f.asset();await f.order("fixture-close-ask-1",f.seller.id,asset,"sell",1,2000);await f.order("fixture-close-ask-2",f.seller.id,asset,"sell",1,2001);await f.order("fixture-close-bid",f.buyer.id,asset,"buy",3,2010);
      expect((await runMinuteMarket(f.env,f.tick,1)).status).toBe("recovering");expect((await runMinuteMarket(f.env,new Date("2026-12-01T03:00:00Z"),1)).status).toBe("complete");
      const future="2026-12-01T19:00:00.000Z";await f.order("fixture-next-session",f.buyer.id,asset,"buy",1,1900,future);
      const result=await runMinuteMarket(f.env,new Date(future));expect(result).toMatchObject({status:"complete",tickKey:"2026-12-01T03:00:00.000Z"});
      expect(f.stock.db.prepare("SELECT status FROM orders WHERE id='fixture-close-bid'").get()?.status).toBe("cancelled");expect(f.stock.db.prepare("SELECT status FROM orders WHERE id='fixture-next-session'").get()?.status).toBe("open");
      expect(f.bank.db.prepare("SELECT remaining_cents FROM exchange_holds WHERE id='fixture-close-bid'").get()?.remaining_cents).toBe(0);
    }finally{f.close();}
  });
  it("recovers a lost Banking response without a duplicate debit or trade",async()=>{
    const f=await setup();try{
      const asset=f.asset();await f.order("fixture-ask",f.seller.id,asset,"sell",1,2005);await f.order("fixture-bid",f.buyer.id,asset,"buy",1,2010);f.lose();
      await expect(runMinuteMarket(f.env,f.tick)).rejects.toMatchObject({code:"SETTLEMENT_PENDING"});
      const afterCash=f.bank.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='fixture-buyer:cash'").get()?.posted_cents;
      expect(f.stock.db.prepare("SELECT COUNT(*) AS n FROM trades").get()?.n).toBe(0);
      expect((await runMinuteMarket(f.env,f.tick)).status).toBe("complete");
      expect(f.bank.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='fixture-buyer:cash'").get()?.posted_cents).toBe(afterCash);expect(f.stock.db.prepare("SELECT COUNT(*) AS n FROM trades").get()?.n).toBe(1);
      expect(f.bank.db.prepare("SELECT COUNT(*) AS n FROM ledger_transactions WHERE transaction_type='exchange_settlement'").get()?.n).toBe(1);
      expect((await runMinuteMarket(f.env,f.tick)).status).toBe("busy_or_duplicate");
    }finally{f.close();}
  });
  it("recovers committed cash after share-write failure and listing deactivation",async()=>{
    const f=await setup();try{
      const asset=f.asset();await f.order("fixture-recovery-ask",f.seller.id,asset,"sell",1,2005);await f.order("fixture-recovery-bid",f.buyer.id,asset,"buy",2,2010);
      f.stock.db.exec("CREATE TRIGGER fixture_effect_failure BEFORE INSERT ON trades BEGIN SELECT RAISE(ABORT,'fixture_write_failure'); END");
      await expect(runMinuteMarket(f.env,f.tick)).rejects.toMatchObject({code:"SETTLEMENT_PENDING"});
      const cash=f.bank.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='fixture-buyer:cash'").get()?.posted_cents;expect(f.settleRequests()).toBe(1);
      f.stock.db.exec("DROP TRIGGER fixture_effect_failure");f.stock.db.prepare("UPDATE assets SET active=0 WHERE id=?").run(asset);
      expect((await runMinuteMarket(f.env,f.tick)).status).toBe("complete");expect(f.settleRequests()).toBe(1);
      expect(f.stock.db.prepare("SELECT COUNT(*) AS n FROM trades").get()?.n).toBe(1);expect(f.bank.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='fixture-buyer:cash'").get()?.posted_cents).toBe(cash);
      expect(f.stock.db.prepare("SELECT COUNT(*) AS n FROM financial_mutex").get()?.n).toBe(0);expect(f.bank.db.prepare("SELECT COUNT(*) AS n FROM exchange_holds WHERE status='active'").get()?.n).toBe(0);
    }finally{f.close();}
  });
  it("resolves an uncommitted planned fill whose listing is disabled during backlog",async()=>{
    const f=await setup();try{
      const asset=f.asset();await f.order("fixture-disable-ask-1",f.seller.id,asset,"sell",1,2000);await f.order("fixture-disable-ask-2",f.seller.id,asset,"sell",1,2001);await f.order("fixture-disable-bid",f.buyer.id,asset,"buy",3,2010);
      expect((await runMinuteMarket(f.env,f.tick,1)).status).toBe("recovering");f.stock.db.prepare("UPDATE assets SET active=0 WHERE id=?").run(asset);
      expect((await runMinuteMarket(f.env,f.tick)).status).toBe("complete");expect(f.settleRequests()).toBe(1);
      expect(f.stock.db.prepare("SELECT COUNT(*) AS n FROM financial_mutex").get()?.n).toBe(0);expect(f.bank.db.prepare("SELECT COUNT(*) AS n FROM exchange_holds WHERE status='active'").get()?.n).toBe(0);
    }finally{f.close();}
  });
  it("halts at the boundary, cancels all remaining orders and releases unused holds",async()=>{
    const f=await setup();try{
      const asset=f.asset();await f.order("fixture-bid",f.buyer.id,asset,"buy",2,2400);await f.order("fixture-ask",f.seller.id,asset,"sell",1,2390);await f.order("fixture-spare-bid",f.buyer.id,asset,"buy",1,2300);
      expect((await runMinuteMarket(f.env,f.tick)).status).toBe("complete");
      expect(f.stock.db.prepare("SELECT limit_halt_direction,current_price_cents FROM assets WHERE id=?").get(asset)).toMatchObject({limit_halt_direction:"up",current_price_cents:2400});
      expect(f.stock.db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status IN ('open','partially_filled')").get()?.n).toBe(0);
      expect(f.bank.db.prepare("SELECT COUNT(*) AS n FROM exchange_holds WHERE status='active'").get()?.n).toBe(0);
      await runMinuteMarket(f.env,new Date(f.tick.getTime()+60000));const indication=JSON.parse(String(f.stock.db.prepare("SELECT quotes_json FROM market_indicative_runtime").get()!.quotes_json))[asset];expect(indication).toMatchObject({estimateCents:2400,reason:"daily_halt"});
    }finally{f.close();}
  });
  it("publishes a private company once and pays finite primary-sale proceeds to its bank account",async()=>{
    const f=await setup();try{
      f.bank.db.exec("INSERT INTO economy_companies(id,exchange_asset_id,state,display_name) VALUES('fixture-company','private-fixture','active','Fixture Company'); INSERT INTO private_company_profiles(company_id,owner_id,handle,description,created_at) VALUES('fixture-company','fixture-seller','fixture-company','Private fixture company',1); INSERT INTO economy_company_roles(company_id,customer_id,role) VALUES('fixture-company','fixture-seller','manager'); INSERT INTO bank_accounts(id,account_kind) VALUES('company:fixture-company:operating','internal_clearing'); INSERT INTO economy_accounts(account_id,company_id,purpose) VALUES('company:fixture-company:operating','fixture-company','company_operating')");
      grant(f.bank,"fixture-company-cash","company:fixture-company:operating",500000);
      const input={companyId:"fixture-company",ticker:"FCO",totalShares:1000,publicShares:500,initialPriceCents:500};
      const quote=await admissionQuote(f.bank.env(),f.seller,input);await f.command(f.seller,"v101.admission.reserve",{...input,termsHash:quote.termsHash,consent:true});
      const before=await f.money();await syncPublicAdmissions(f.env);await syncPublicAdmissions(f.env);
      const listing=f.stock.db.prepare("SELECT * FROM assets WHERE ticker='FCO'").get()!;
      expect(f.stock.db.prepare("SELECT COUNT(*) AS n FROM company_public_offerings_v101").get()?.n).toBe(1);
      await f.order("fixture-primary-bid",f.buyer.id,String(listing.id),"buy",2,550);
      expect((await runMinuteMarket(f.env,f.tick)).status).toBe("complete");
      expect(f.bank.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='company:fixture-company:operating'").get()?.posted_cents).toBe(400997);
      expect(f.stock.db.prepare("SELECT sold_shares FROM company_public_offerings_v101").get()?.sold_shares).toBe(2);
      expect(f.stock.db.prepare("SELECT SUM(quantity) AS n FROM holdings WHERE asset_id=?").get(String(listing.id))?.n).toBe(1000);expect(await f.money()).toBe(before);
    }finally{f.close();}
  });
  it("carries zero-volume quiet candles and serves real hourly/daily history with caching",async()=>{
    const f=await setup(new Date("2026-11-30T19:00:00Z"));try{
      const asset=f.asset();await f.order("fixture-history-ask",f.seller.id,asset,"sell",1,2005);await f.order("fixture-history-bid",f.buyer.id,asset,"buy",1,2010);await runMinuteMarket(f.env,f.tick);await runMinuteMarket(f.env,new Date(f.tick.getTime()+60000));await runMinuteMarket(f.env,new Date("2026-12-01T03:00:00Z"));
      for(const range of ["1D","1W","1M","ALL"]){const url=new URL(`http://fixture.test/v1/market/candles/FXT?range=${range}`),response=await handleMarketHistory(new Request(url),url,f.env),history=(await response!.json() as any).data;expect(history.series).toBe("trade");expect(history.items.reduce((n:number,c:any)=>n+c.volumeUnits,0)).toBe(1);expect(history.items[0].openCents).toBe(2005);
        if(range==="1D"){expect(history.items).toHaveLength(481);expect(history.items.at(-1)).toMatchObject({volumeUnits:0,tradeCount:0,carried:true,closeCents:2005});}
        const notModified=await handleMarketHistory(new Request(url,{headers:{"if-none-match":response!.headers.get("etag")!}}),url,f.env);expect(notModified!.status).toBe(304);
      }
      expect(f.stock.db.prepare("SELECT COUNT(*) AS n FROM market_candles_v101").get()?.n).toBe(3);
    }finally{f.close();}
  });
  it("takes company credit, admits a finite primary offer and settles the first member resale without new currency",async()=>{
    const f=await setup();try{
      f.bank.db.exec("INSERT INTO economy_companies(id,exchange_asset_id,state,display_name) VALUES('fixture-company','private-fixture','active','Fixture Company'); INSERT INTO private_company_profiles(company_id,owner_id,handle,description,created_at) VALUES('fixture-company','fixture-seller','fixture-company','Private fixture company',1); INSERT INTO economy_company_roles(company_id,customer_id,role) VALUES('fixture-company','fixture-seller','manager'); INSERT INTO bank_accounts(id,account_kind) VALUES('company:fixture-company:operating','internal_clearing'); INSERT INTO economy_accounts(account_id,company_id,purpose) VALUES('company:fixture-company:operating','fixture-company','company_operating')");grant(f.bank,"fixture-limited-company-cash","company:fixture-company:operating",300000);
      const before=await f.money(),application=await f.command(f.seller,"v101.credit.apply",{borrowerKind:"company",companyId:"fixture-company",principalCents:200000,termWeeks:2,purpose:"Fixture company operations and weekly repayment"}),offer=await f.command(f.staff,"v101.credit.offer",{id:application.id});await f.command(f.seller,"v101.credit.accept",{id:offer.id,termsHash:offer.termsHash,consent:true});
      expect(f.bank.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='fixture-seller:cash'").get()?.posted_cents).toBe(1000000);
      const input={companyId:"fixture-company",ticker:"FCO",totalShares:1000,publicShares:500,initialPriceCents:500},quote=await admissionQuote(f.bank.env(),f.seller,input);await f.command(f.seller,"v101.admission.reserve",{...input,termsHash:quote.termsHash,consent:true});await syncPublicAdmissions(f.env);
      const asset=String(f.stock.db.prepare("SELECT id FROM assets WHERE ticker='FCO'").get()!.id);await f.order("fixture-buy-whole-primary",f.buyer.id,asset,"buy",500,500);await runMinuteMarket(f.env,f.tick);
      expect(f.stock.db.prepare("SELECT sold_shares FROM company_public_offerings_v101").get()?.sold_shares).toBe(500);
      await f.order("fixture-first-resale",f.buyer.id,asset,"sell",1,650);await f.order("fixture-first-resale-bid",f.seller.id,asset,"buy",1,700);await runMinuteMarket(f.env,new Date(f.tick.getTime()+60000));
      expect(f.stock.db.prepare("SELECT current_price_cents FROM assets WHERE id=?").get(asset)?.current_price_cents).toBe(650);expect(f.stock.db.prepare("SELECT COUNT(*) AS n FROM trades").get()?.n).toBe(2);expect(await f.money()).toBe(before);
      expect(f.bank.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='company:fixture-company:operating'").get()?.posted_cents).toBe(649375);
    }finally{f.close();}
  });
});
