import type {Customer,Env} from '../env';
import {sha256} from '../http';
import {addCalendarDays,newYorkWall,wallToSeconds} from '../../../shared/economy/runtime';
import {account,add,all,one,fail,str,integer,requireManager,post,income,type Context,type Input} from './core';
import {paymentExceptions} from './restrictions';
const nextWeek=(at:number)=>wallToSeconds(addCalendarDays(newYorkWall(at),7),true);
export const stage4Installed=(e:Env)=>one(e,"SELECT 1 FROM sqlite_master WHERE name='company_weekly_employees' AND type='table'");
async function owner(c:Context,id:string){await requireManager(c,id);const p=await one(c.e,'SELECT owner_id FROM private_company_profiles WHERE company_id=?',id);if(p&&p.owner_id!==c.actor.id)fail('Only the company owner can change its recurring payroll.','OWNER_REQUIRED',403);}
export async function stage4View(e:Env,actor:Customer,company?:string){
 if(!await stage4Installed(e))return {installed:false,employees:[],invitations:[],weeklyCostCents:0,payments:[]};
 if(company)await requireManager({e,actor,now:Math.floor(Date.now()/1000)} as Context,company);
 const employees=company?await all(e,"SELECT s.*,m.display_name,m.username FROM company_weekly_employees s JOIN bank_customers m ON m.id=s.employee_id WHERE s.company_id=? ORDER BY s.created_at DESC LIMIT 200",company):[];
 return {installed:true,employees,weeklyCostCents:company?Number((await one(e,"SELECT COALESCE(SUM(weekly_cents),0) AS n FROM company_weekly_employees WHERE company_id=? AND state='active'",company))?.n??0):0,invitations:await all(e,"SELECT s.*,c.display_name AS company_name FROM company_weekly_employees s JOIN economy_companies c ON c.id=s.company_id WHERE s.employee_id=? AND s.state IN ('invited','active','ended') ORDER BY s.created_at DESC LIMIT 100",actor.id),payments:company?await all(e,"SELECT p.*,s.employee_id FROM company_weekly_payments p JOIN company_weekly_employees s ON s.id=p.schedule_id WHERE s.company_id=? ORDER BY p.due_at DESC LIMIT 100",company):[]};
}
export async function stage4Action(c:Context,action:string,b:Input){
 if(!await stage4Installed(c.e))fail('Install Stage 4 migration 0015 first.','MIGRATION_REQUIRED',503);
 if(action==='stage4.employee.add'){
  const company=str(b.companyId);await owner(c,company);const lookup=str(b.employee),member=await one(c.e,"SELECT id FROM bank_customers WHERE (id=? OR username=? COLLATE NOCASE) AND status='active'",lookup,lookup);if(!member)fail('Choose an active Banking member.');await account(c.e,member.id);
  if(await one(c.e,'SELECT 1 FROM economy_company_roles WHERE company_id=? AND customer_id=?',company,member.id))fail('Owner/manager compensation uses the existing independently reviewed work-agreement flow.');
  if(await one(c.e,"SELECT 1 FROM company_weekly_employees WHERE company_id=? AND employee_id=? AND state IN ('invited','active')",company,member.id))fail('This employee already has an invitation or active wage.');
  const amount=integer(b.weeklyCents,'weekly wage',1),hash=await sha256(JSON.stringify({company,employee:member.id,amount,calendar:'7 New York calendar days',termination:'end of current paid week'}));
  if(b.consent!==true)fail('Confirm the weekly company expense.','CONSENT_REQUIRED');
  add(c,"INSERT INTO company_weekly_employees(id,company_id,employee_id,authorized_by,weekly_cents,terms_hash,state,created_at) VALUES(?,?,?,?,?,?,'invited',?)",c.id,company,member.id,c.actor.id,amount,hash,c.now);return {id:c.id,state:'invited',termsHash:hash};
 }
 if(action==='stage4.company.pay'){
  const company=str(b.companyId);await requireManager(c,company);if(!['member','company'].includes(String(b.recipientKind)))fail('Choose a member or company recipient.','INVALID_FIELD',400);if(b.consent!==true)fail('Confirm this company payment.','CONSENT_REQUIRED');const amount=integer(b.amountCents,'payment',1),description=str(b.description,'payment purpose',500);let target:string,recipient:string,kind:string;
  if(b.recipientKind==='member'){const m=await one(c.e,"SELECT id FROM bank_customers WHERE (id=? OR username=? COLLATE NOCASE) AND status='active'",str(b.recipientId),str(b.recipientId));if(!m)fail('Member not found.');recipient=m.id;target=(await account(c.e,recipient)).id;kind='member';if(await one(c.e,'SELECT 1 FROM economy_company_roles WHERE company_id=? AND customer_id=?',company,recipient))fail('Owner/manager compensation requires the existing reviewed work-payment process.');}
  else {const r=await one(c.e,"SELECT * FROM receiving_directory WHERE id=? AND kind='company' AND state='active'",integer(Number(b.recipientId),'receiving ID',1));if(!r||r.company_id===company)fail('Choose another active company receiving account.');recipient=r.company_id;target=`company:${recipient}:operating`;kind='company';}
  const cash=await one(c.e,'SELECT * FROM company_spending_balances WHERE company_id=?',company);if(!cash||cash.spendable_cents<amount)fail('Insufficient uncommitted company cash.','INSUFFICIENT_FUNDS');const exceptions=await paymentExceptions(c,company,c.id,amount);if(!exceptions)fail('This payment needs supervised review.','ACTION_RESTRICTED',423);
  const ledger=post(c,'company-payment',kind==='member'?'employee_wage':'b2b_payment',description,[{account:cash.id,amount:-amount},{account:target,amount}],undefined,undefined,exceptions);
  if(kind==='member')income(c,recipient,'employee_wage',amount,ledger,{companyId:company,description});
  add(c,'INSERT INTO company_native_payments VALUES(?,?,?,?,?,?,?,?)',c.id,company,kind,recipient,amount,description,ledger,c.now);return {id:c.id,state:'posted',ledgerId:ledger};
 }
 const s=await one(c.e,'SELECT * FROM company_weekly_employees WHERE id=?',str(b.id));if(!s)fail('Employee schedule not found.','NOT_FOUND',404);
 if(action==='stage4.employee.accept'||action==='stage4.employee.decline'){
  if(s.employee_id!==c.actor.id||s.state!=='invited'||b.termsHash!==s.terms_hash||b.consent!==true)fail('The named employee must review and accept these terms.','CONSENT_REQUIRED');
  const previous=await one(c.e,"SELECT MAX(ends_at) AS n FROM company_weekly_employees WHERE company_id=? AND employee_id=? AND state='ended'",s.company_id,s.employee_id),start=Math.max(c.now,previous?.n??0);
  add(c,'UPDATE company_weekly_employees SET state=?,accepted_at=?,next_due=? WHERE id=?',action.endsWith('accept')?'active':'declined',c.now,nextWeek(start),s.id);return {id:s.id,state:action.endsWith('accept')?'active':'declined'};
 }
 if(action==='stage4.employee.stop'){await owner(c,s.company_id);if(s.state==='active')add(c,"UPDATE company_weekly_employees SET state='ended',ends_at=next_due WHERE id=?",s.id);else if(s.state==='invited')add(c,"UPDATE company_weekly_employees SET state='declined' WHERE id=?",s.id);return {id:s.id,state:'ended',notice:'The current agreed week remains payable; future weeks stop.'};}
 if(action!=='stage4.payroll.tick')fail('Unknown Stage 4 operation.');
 await owner(c,s.company_id);if(!s.next_due||s.next_due>c.now||!['active','ended'].includes(s.state)||(s.ends_at&&s.next_due>s.ends_at))return {state:'not_due'};
 const due=s.next_due;if(await one(c.e,'SELECT 1 FROM company_weekly_payments WHERE schedule_id=? AND due_at=?',s.id,due))return {state:'paid'};
 const cash=await one(c.e,'SELECT * FROM company_spending_balances WHERE company_id=?',s.company_id),recipient=await account(c.e,s.employee_id);
 if(await one(c.e,'SELECT 1 FROM economy_company_roles WHERE company_id=? AND customer_id=?',s.company_id,s.employee_id))fail('Manager compensation needs independent review.');
 if(!cash||cash.spendable_cents<s.weekly_cents)fail('Weekly wage remains overdue; company cash is insufficient.','PAYROLL_UNFUNDED');
 const exceptions=await paymentExceptions(c,s.company_id,s.id,s.weekly_cents);if(!exceptions)fail('Weekly wage requires restriction review.','ACTION_RESTRICTED',423);
 const ledger=post(c,'weekly-wage','employee_wage','Agreed weekly company wage',[{account:cash.id,amount:-s.weekly_cents},{account:recipient.id,amount:s.weekly_cents}],undefined,undefined,exceptions);
 income(c,s.employee_id,'employee_wage',s.weekly_cents,ledger,{companyId:s.company_id,scheduleId:s.id,dueAt:due});add(c,'INSERT INTO company_weekly_payments VALUES(?,?,?,?)',s.id,due,s.weekly_cents,ledger);add(c,'UPDATE company_weekly_employees SET next_due=? WHERE id=?',nextWeek(due),s.id);return {state:'paid',ledgerId:ledger,dueAt:due};
}
