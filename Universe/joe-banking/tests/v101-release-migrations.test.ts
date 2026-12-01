import {it,expect} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {TestD1} from './database';
import {bankComponent} from '../src/economy/circulation';
const dir=new URL('../database/migrations/',import.meta.url),files=readdirSync(dir).filter(f=>f.endsWith('.sql')).sort(),seed=readFileSync(new URL('../database/seed/beta-initial.sql',import.meta.url),'utf8');
it('fresh release initialization is once-only and leaves new programs inert for review',async()=>{
 const db=new TestD1(true,false);try{db.db.exec(seed);expect((await bankComponent(db.env(),Math.floor(Date.now()/1000))).metrics.globalCurrencyCents).toBe(10000000);expect(db.db.prepare('SELECT policy_id FROM bank_release_runtime').get()?.policy_id).toBeNull();expect(db.db.prepare("SELECT COUNT(*) AS n FROM bank_customers WHERE status='active'").get()?.n).toBe(0);expect(()=>db.db.exec(seed)).toThrow();expect(db.db.prepare("SELECT posted_cents FROM bank_accounts WHERE id='economy-reserve'").get()?.posted_cents).toBe(10000000);}finally{db.db.close();}
});
it('upgrades an existing beta bank through all release migrations without rewriting cash or journals',()=>{
 const db=new DatabaseSync(':memory:');try{db.exec('PRAGMA foreign_keys=ON');for(const f of files.filter(f=>parseInt(f,10)<=10))db.exec(readFileSync(new URL(f,dir),'utf8'));db.exec(seed);
  db.exec("INSERT INTO bank_customers(id,joe_auth_user_id,display_name,username,email,role,status) VALUES('fixture-existing-member','fixture-existing-subject','Existing fixture','fixture.existing','fixture@example.test','member','active'); INSERT INTO bank_accounts(id,customer_id,account_kind) VALUES('fixture-existing-cash','fixture-existing-member','transaction')");
  const accounts=db.prepare('SELECT * FROM bank_accounts ORDER BY id').all(),journal=db.prepare('SELECT * FROM ledger_transactions ORDER BY id').all(),lines=db.prepare('SELECT * FROM ledger_lines ORDER BY id').all();
  for(const f of files.filter(f=>parseInt(f,10)>10)){db.exec('BEGIN');db.exec(readFileSync(new URL(f,dir),'utf8'));db.exec('COMMIT');}
  expect(db.prepare('SELECT * FROM bank_accounts ORDER BY id').all()).toEqual(accounts);expect(db.prepare('SELECT * FROM ledger_transactions ORDER BY id').all()).toEqual(journal);expect(db.prepare('SELECT * FROM ledger_lines ORDER BY id').all()).toEqual(lines);expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
 }finally{db.close();}
});
function exchangeFixture(){
 const db=new DatabaseSync(':memory:'),dir=new URL('../../joe-stock-exchange/database/migrations/',import.meta.url);db.exec('PRAGMA foreign_keys=ON');for(const f of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort())db.exec(readFileSync(new URL(f,dir),'utf8'));return db;
}
const stockSeed=readFileSync(new URL('../../joe-stock-exchange/database/seed/beta-initial.sql',import.meta.url),'utf8');
it('fresh exchange bootstrap accepts only clean reference inventory and cannot repeat',()=>{
 const db=exchangeFixture();try{db.exec(readFileSync(new URL('../../joe-stock-exchange/database/seed/0001_reference_data.sql',import.meta.url),'utf8'));db.exec(stockSeed);expect(db.prepare('SELECT model FROM market_model_runtime').get()?.model).toBe('legacy');expect(()=>db.exec(stockSeed)).toThrow();expect(db.prepare("SELECT COUNT(*) AS n FROM users WHERE id!='usr-joese-issuer'").get()?.n).toBe(0);}finally{db.close();}
});
it('exchange reset seed refuses an existing identity before normalizing market records',()=>{
 const db=exchangeFixture();try{db.exec("INSERT INTO users(id,email,username,password_hash,password_salt,role,status) VALUES('fixture-existing-user','existing@example.test','fixture-existing','SSO_ONLY','SSO_ONLY','member','active')");const before=db.prepare('SELECT * FROM users').all();expect(()=>db.exec(stockSeed)).toThrow();expect(db.prepare('SELECT * FROM users').all()).toEqual(before);expect(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='beta_initialization'").get()?.n).toBe(0);}finally{db.close();}
});
