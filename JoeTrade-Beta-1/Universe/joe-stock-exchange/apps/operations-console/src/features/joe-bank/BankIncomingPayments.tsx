import { useEffect, useState } from "react";
import { centralRequest } from "../../../../shared/central-client";
import { economyAction, money, nyTime } from "../../../../shared/economy-client";
type Row=Record<string,any>;
export function BankIncomingPayments() {
  const [view,setView]=useState<Row|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
  const load=async()=>{try{setView(await centralRequest("console","/console/economy/bank-incoming"));setError("");}catch(e){setError((e as Error).message);}};
  useEffect(()=>{void load();},[]);
  const run=async(action:string,input:unknown)=>{setBusy(true);setNotice("");try{const r=await economyAction("console",action,input) as Row;setNotice(r.reason??`Recorded: ${r.state}.`);await load();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
  return <section className="bank-panel"><div className="bank-section-header"><h2>Direct payments to Joe Banking</h2><button disabled={busy} onClick={()=>void load()}>Refresh bank receipts</button></div>
    {error&&<p role="alert" className="bank-alert">{error}</p>}{notice&&<p role="status" className="bank-notice">{notice}</p>}
    {!view?<p>Loading bank receiving account…</p>:<><p>Receiving account: <strong>{view.receiver.accountNumber}</strong>. Reserved for manual review: <strong>{money(view.unallocatedCents)}</strong>.</p><p>These fallback payments are not fiscal income and do not automatically repay a loan, settle tax or pay a subscription. Record the original reference, review the normal product's history, and return the original payer's funds when appropriate. A review note does not release protected cash or mark debt paid.</p>
      {!view.payments.length&&<p>No direct bank payments received.</p>}{view.payments.map((p:Row)=><article className="governance-record" key={p.id}><h3>{p.payer_name} · {money(p.amount_cents)}</h3><p>{p.description} · {nyTime(p.created_at)}</p><p>Member reference: {p.reference}</p><small style={{overflowWrap:"anywhere"}}>Receipt {p.id}</small>{p.refund_state&&<p>Refund: {p.refund_state}</p>}{p.reviews.map((r:Row,i:number)=><p key={i}>{nyTime(r.created_at)} · {r.note}</p>)}
      <details className="v2-console-form"><summary>Record a reconciliation note</summary><form className="bank-form" onSubmit={e=>{e.preventDefault();void run("direct.bank_review",{id:p.id,note:new FormData(e.currentTarget).get("note")});}}><label>Review findings and original product reference<textarea name="note" required maxLength={4000}/></label><button disabled={busy}>Record review note</button></form></details>
      {p.refund_state!=="paid"&&<details className="v2-console-form"><summary>Refund the original payer</summary><form className="bank-form" onSubmit={e=>{e.preventDefault();void run("direct.refund",{id:p.id,reason:new FormData(e.currentTarget).get("reason")});}}><label>Reason for returning the original payment<textarea name="reason" required maxLength={2000}/></label><label className="v2-console-consent"><input type="checkbox" required/>I checked the original receipt and confirm this full original-payer refund.</label><button disabled={busy}>Issue or retry refund</button></form></details>}</article>)}
    </>}
  </section>;
}
