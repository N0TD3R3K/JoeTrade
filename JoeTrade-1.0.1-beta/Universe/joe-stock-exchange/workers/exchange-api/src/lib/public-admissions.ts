import type {Env} from "../env";
import {bank} from "./banking-client";
import {digest} from "./financial-operations";
import {acquisition} from "./cost-basis";
import {marketModel} from "./market-model";
import {newYorkMarketParts} from "@joese/market-rules";
import {dailyPriceBand} from "../../../../../shared/releases/market-v101";
type Row=Record<string,any>;
async function acknowledge(e:Env,row:Row) {
  const key=`admit_complete_${await digest(row.id)}`;
  await bank(e,"/economy/commands",{actorId:"economy-service",key,action:"v101.admission.complete",input:{id:row.id,assetId:row.asset_id,termsHash:row.terms_hash}});
  const lock=`admission_ack_${row.id}`;
  await e.DB.batch([e.DB.prepare("INSERT INTO financial_mutex(id,operation_id) VALUES('market',?)").bind(lock),e.DB.prepare("UPDATE company_public_offerings_v101 SET state='offering_open' WHERE id=? AND state='publishing'").bind(row.id),e.DB.prepare("UPDATE assets SET active=1 WHERE id=?").bind(row.asset_id),e.DB.prepare("DELETE FROM financial_mutex WHERE operation_id=?").bind(lock)]);
}
export async function reopenPrimaryOrders(e:Env,scheduledAt:Date) {
  const parts=newYorkMarketParts(scheduledAt);if(parts.hour>=22)return;
  const offers=await e.DB.prepare(`SELECT p.*,a.previous_close_cents,a.close_price_cents,a.market_session_date,a.first_public_session,a.limit_halt_session FROM company_public_offerings_v101 p JOIN assets a ON a.id=p.asset_id
    WHERE p.state IN ('offering_open','paused') AND p.sold_shares<p.public_shares AND a.active=1 AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.primary_offering_id=p.id AND o.status IN ('open','partially_filled')) AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.id='primary_'||p.id||'_'||?)`).bind(parts.dateKey).all<Row>();
  const updates:D1PreparedStatement[]=[];
  for(const p of offers.results) {
    if(p.limit_halt_session===parts.dateKey)continue;
    const band=dailyPriceBand(Number(p.market_session_date===parts.dateKey?p.previous_close_cents:p.close_price_cents),!p.first_public_session||p.first_public_session===parts.dateKey);
    if(band&&(p.initial_price_cents<band.lowerCents||p.initial_price_cents>band.upperCents)) {
      if(p.state!=="paused")updates.push(e.DB.prepare("UPDATE company_public_offerings_v101 SET state='paused' WHERE id=?").bind(p.id));continue;
    }
    const quantity=p.public_shares-p.sold_shares,id=`primary_${p.id}_${parts.dateKey}`;
    updates.push(e.DB.prepare("UPDATE holdings SET reserved_quantity=reserved_quantity+? WHERE user_id='usr-joese-issuer' AND asset_id=? AND holding_kind='stock'").bind(quantity,p.asset_id),
      e.DB.prepare("INSERT INTO orders(id,user_id,asset_id,side,quantity,remaining_quantity,limit_price_cents,pricing_model,eligible_tick_key,primary_offering_id) VALUES(?,'usr-joese-issuer',?,'sell',?,?,?,'v101',?,?)").bind(id,p.asset_id,quantity,quantity,p.initial_price_cents,new Date(Math.floor(scheduledAt.getTime()/60000)*60000).toISOString(),p.id),
      e.DB.prepare("UPDATE company_public_offerings_v101 SET state='offering_open' WHERE id=?").bind(p.id));
  }
  if(!updates.length)return;
  const lock=`primary_reopen_${crypto.randomUUID()}`;
  await e.DB.batch([e.DB.prepare("INSERT INTO financial_mutex(id,operation_id) VALUES('market',?)").bind(lock),...updates,e.DB.prepare("DELETE FROM financial_mutex WHERE operation_id=?").bind(lock)]);
}
/** Native Banking consent is the authority; no company/cash identity is supplied by an app. */
export async function syncPublicAdmissions(e:Env,limit=2) {
  if(await marketModel(e)!=="v101")return 0;
  if(await e.DB.prepare("SELECT 1 FROM financial_mutex WHERE id='market'").first())return 0;
  let changed=0;
  const repairing=await e.DB.prepare("SELECT * FROM company_public_offerings_v101 WHERE state='publishing' ORDER BY created_at LIMIT ?").bind(limit).all<Row>();
  for(const row of repairing.results){await acknowledge(e,row);changed++;}
  const pending=await bank<Row[]>(e,"/economy/admissions");
  for(const admission of pending.slice(0,limit)) {
    if(await e.DB.prepare("SELECT 1 FROM company_public_offerings_v101 WHERE id=?").bind(admission.id).first())continue;
    const terms=JSON.parse(admission.terms_json),asset=`asset_${await digest(admission.id)}`;
    const collision=await e.DB.prepare("SELECT id FROM assets WHERE ticker=?").bind(terms.ticker).first<{id:string}>();
    if(collision&&collision.id!==asset)continue; // Still unclaimed; owner may cancel and choose another ticker.
    await bank(e,"/economy/commands",{actorId:"economy-service",key:`admit_claim_${await digest(admission.id)}`,action:"v101.admission.claim",input:{id:admission.id,assetId:asset,termsHash:admission.terms_hash}});
    const existing=await e.DB.prepare("SELECT id,bank_customer_id FROM users WHERE joe_auth_user_id=?").bind(admission.owner_subject).first<{id:string;bank_customer_id:string|null}>();
    if(existing?.bank_customer_id&&existing.bank_customer_id!==admission.owner_id)throw new Error("Admission owner account mapping needs reconciliation");
    const owner=existing?.id??`usr_${await digest(admission.owner_subject)}`,price=Number(terms.initialPriceCents),founder=Number(terms.founderShares),q=Number(terms.publicShares),order=`primary_${await digest(admission.id)}`;
    const statements:D1PreparedStatement[]=[];
    if(!existing)statements.push(e.DB.prepare("INSERT INTO users(id,email,username,password_hash,password_salt,role,status,joe_auth_user_id,bank_customer_id) VALUES(?,?,?,'SSO_ONLY','SSO_ONLY','member','active',?,?)").bind(owner,`${await digest(admission.owner_subject)}@joeauth.invalid`,`member-${(await digest(admission.owner_subject)).slice(0,16)}`,admission.owner_subject,admission.owner_id));
    else if(!existing.bank_customer_id)statements.push(e.DB.prepare("UPDATE users SET bank_customer_id=? WHERE id=? AND bank_customer_id IS NULL").bind(admission.owner_id,owner));
    statements.push(e.DB.prepare("INSERT OR IGNORE INTO users(id,email,username,password_hash,password_salt,role,status) VALUES('usr-joese-issuer','issuer@joese.invalid','joese-issuer','SYSTEM_ONLY','SYSTEM_ONLY','member','active')"));
    statements.push(e.DB.prepare(`INSERT INTO assets(id,ticker,name,asset_type,description,company_details_json,developer_user_id,current_price_cents,open_price_cents,high_price_cents,low_price_cents,close_price_cents,previous_close_cents,ordinary_drift,volatility,hourly_cap,daily_cap,active,price_model,reference_price_cents,bank_company_id)
      VALUES(?,?,?,'stock',?,?,?,?,?,?,?,?,?,0,0,.2,.2,0,'trade',?,?)`).bind(asset,terms.ticker,terms.companyName,terms.description,JSON.stringify({overview:terms.description,developer:admission.owner_name,handle:terms.handle}),owner,price,price,price,price,price,price,price,admission.company_id));
    statements.push(e.DB.prepare("INSERT INTO company_public_offerings_v101(id,bank_company_id,owner_user_id,ticker,asset_id,state,cash_snapshot_cents,total_shares,public_shares,initial_price_cents,locked_capital_cents,terms_hash,capital_operation_id) VALUES(?,?,?,?,?,'publishing',?,?,?,?,100000,?,?)").bind(admission.id,admission.company_id,owner,terms.ticker,asset,terms.cashCents,terms.totalShares,q,price,admission.terms_hash,admission.lock_ledger_id));
    if(founder>0) {
      statements.push(e.DB.prepare("INSERT INTO holdings(id,user_id,asset_id,holding_kind,quantity,frozen_quantity,average_cost_cents) VALUES(?,?,?,'shareholding',?,?,?)").bind(`${admission.id}:founder`,owner,asset,founder,founder,Math.round(100000/founder)));
      const lot=acquisition(owner,asset,"shareholding",founder,100000,`${admission.id}:founder`);
      statements.push(e.DB.prepare(lot.sql).bind(...lot.params));
    }
    statements.push(e.DB.prepare("INSERT INTO holdings(id,user_id,asset_id,holding_kind,quantity,reserved_quantity,average_cost_cents) VALUES(?,'usr-joese-issuer',?,'stock',?,?,?)").bind(`${admission.id}:inventory`,asset,q,q,price));
    statements.push(e.DB.prepare("INSERT INTO orders(id,user_id,asset_id,side,quantity,remaining_quantity,limit_price_cents,pricing_model,eligible_tick_key,primary_offering_id) VALUES(?,'usr-joese-issuer',?,'sell',?,?,?,'v101',strftime('%Y-%m-%dT%H:%M:00.000Z','now','+1 minute'),?)").bind(order,asset,q,q,price,admission.id));
    const lock=`admission_publish_${admission.id}`;
    statements.unshift(e.DB.prepare("INSERT INTO financial_mutex(id,operation_id) VALUES('market',?)").bind(lock));statements.push(e.DB.prepare("DELETE FROM financial_mutex WHERE operation_id=?").bind(lock));
    try{await e.DB.batch(statements);}catch(error){if(!await e.DB.prepare("SELECT 1 FROM company_public_offerings_v101 WHERE id=?").bind(admission.id).first())throw error;}
    await acknowledge(e,{id:admission.id,asset_id:asset,terms_hash:admission.terms_hash});changed++;
  }
  return changed;
}
