import {useEffect,useRef,useState} from "react";
import {api,money,date,parseCents} from "./api";
import type {ProgramView} from "../../shared/releases/program-view";

export function BankPlanCheckout({id,csrf,onChanged}:{id:string;csrf:string|null;onChanged:()=>Promise<void>}) {
  const [plan,setPlan]=useState<Record<string,any>|null>(null),[error,setError]=useState(""),[consent,setConsent]=useState(false),[busy,setBusy]=useState(false),[posted,setPosted]=useState(false),key=useRef(crypto.randomUUID());
  useEffect(()=>{setPlan(null);setError("");setConsent(false);setPosted(false);key.current=crypto.randomUUID();void api<Record<string,any>>(`/economy/plans/${encodeURIComponent(id)}`).then(setPlan).catch(e=>setError((e as Error).message));},[id]);
  async function accept(){if(!plan)return;setBusy(true);setError("");try{await api("/economy/commands",{csrf,key:key.current,body:{action:"checkout.accept",input:{planId:plan.id,termsHash:plan.terms_hash,consent:true,...(new URLSearchParams(location.search).get("checkout")?{checkoutId:new URLSearchParams(location.search).get("checkout")}: {})}}});setPosted(true);await onChanged();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <section className="panel release-programs"><h2>Review company payment</h2>{error&&<p role="alert">{error}</p>}{posted?<p role="status">Payment recorded. {plan?.kind==="subscription"?"Your fixed subscription is active. You can cancel future renewals in Loans & subscriptions.":"The company has received the one-time payment."}</p>:plan?<><h3>{plan.title}</h3><p>Company: {plan.merchant_name}</p><p><strong>{money(plan.amount_cents)}</strong> {plan.kind==="subscription"?`now and every ${plan.interval_days} calendar days until canceled`:"once"}.</p><p className="plan-terms">{plan.terms}</p><p>This payment uses your disposable Banking balance. A changed price requires a new offer and your fresh approval. Canceling stops future charges and preserves the already-paid service period.</p><label className="consent"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>I accept these exact fixed terms and authorize {plan.kind==="subscription"?"this payment and the scheduled renewals":"this one-time payment"}.</label><button disabled={busy||!consent} onClick={()=>void accept()}>{busy?"Recording…":"Confirm payment"}</button></>:!error?<p>Loading fixed terms…</p>:null}</section>;
}

export function ProgramNotices(){
  const [items,setItems]=useState<ProgramView["notices"]>([]),[error,setError]=useState("");
  useEffect(()=>{void api<ProgramView>("/economy/v101/me").then(v=>setItems(v.notices??[])).catch(e=>setError((e as Error).message));},[]);
  return <section className="panel"><h2>Banking notices</h2>{error&&<p role="alert">{error}</p>}{!items.length&&!error&&<p>No loan, savings, admission or billing notices.</p>}{items.map(n=>{const next=/Replacement: ([a-zA-Z0-9:_-]+)/.exec(n.message)?.[1];return <article className="release-position" key={n.id}><p>{n.message}</p><small>{date(n.created_at)} · New York time</small>{next&&<p><a href={`/pay/plan/${encodeURIComponent(next)}`}>Review the new fixed-price offer</a></p>}</article>;})}</section>;
}

type CompanyToken={id:string;name:string;keyPrefix:string;scopes:string[];maxTransferCents:number;dailyBudgetCents:number;expiresAt:number|null;state:string;createdAt:number;lastUsedAt:number|null};
const TOKEN_SCOPES=[
  {key:"bank:company:profile:read",label:"Read company profile"},
  {key:"bank:company:profile:write",label:"Edit public description"},
  {key:"bank:company:accounts:read",label:"Read company balances"},
  {key:"bank:company:transactions:read",label:"Read company transaction history"},
  {key:"bank:company:pay",label:"Send company payments and refunds"},
  {key:"bank:company:products:manage",label:"Manage products and checkouts"},
  {key:"bank:company:subscriptions:manage",label:"Manage subscriptions"},
  {key:"bank:company:events:read",label:"Read company events"},
  {key:"core:transfers:write",label:"Core transfers API"},
  {key:"core:bills:write",label:"Core billing API"},
  {key:"core:refunds:write",label:"Core refunds API"},
  {key:"gateway:checkout:write",label:"Gateway checkout sessions"},
  {key:"gateway:mandates:charge",label:"Gateway mandate charges"},
  {key:"gateway:webhooks:manage",label:"Gateway webhooks"},
];
export function CompanyAppAccess({companyId,csrf}:{companyId:string;csrf:string|null}){
  const [tokens,setTokens]=useState<CompanyToken[]>([]),[error,setError]=useState(""),[busy,setBusy]=useState(false),[name,setName]=useState(""),[scopes,setScopes]=useState<string[]>(["bank:company:accounts:read"]),[max,setMax]=useState("10.00"),[daily,setDaily]=useState("50.00"),[days,setDays]=useState("30"),[issuedKey,setIssuedKey]=useState<string|null>(null);
  const load=()=>api<CompanyToken[]>(`/core/credentials?ownerType=company&ownerId=${encodeURIComponent(companyId)}`).then(setTokens);
  useEffect(()=>{void load().catch(e=>setError((e as Error).message));},[companyId]);
  const spending=scopes.includes("bank:company:pay")||scopes.includes("core:transfers:write")||scopes.includes("gateway:mandates:charge");
  async function create(e:React.FormEvent){
    e.preventDefault();setBusy(true);setError("");setIssuedKey(null);
    try{
      const created=await api<{apiKey:string}>("/core/credentials",{csrf,body:{ownerType:"company",ownerId:companyId,name:name.trim(),scopes,maxTransferCents:spending?parseCents(max):0,dailyBudgetCents:spending?parseCents(daily):0,expiresAt:Math.floor(Date.now()/1000)+Number(days)*86400}});
      setIssuedKey(created.apiKey);setName("");await load();
    }catch(err){setError((err as Error).message);}finally{setBusy(false);}
  }
  async function action(id:string,kind:"rotate"|"revoke"){
    setBusy(true);setError("");setIssuedKey(null);
    try{
      const res=await api<{apiKey?:string}>(`/core/credentials/${encodeURIComponent(id)}/${kind}`,{csrf,body:{}});
      if(res.apiKey)setIssuedKey(res.apiKey);
      await load();
    }catch(err){setError((err as Error).message);}finally{setBusy(false);}
  }
  return <section className="workspace-card release-programs">
    <h2>Company API tokens</h2>
    <p>Create and manage self-maintained JoeBank API tokens (<code>jbk_live_...</code>) for this company. No JoeAuth delegation is required. Tokens stop working immediately when revoked or if the issuing manager loses company access.</p>
    {error&&<p role="alert">{error}</p>}
    {issuedKey&&<div role="status" className="release-position"><strong>Copy this API token now (shown once):</strong><p><code>{issuedKey}</code></p></div>}
    <form className="economy-form" onSubmit={e=>void create(e)}>
      <label>Token name<input required placeholder="e.g. Joe Shop Backend" value={name} onChange={e=>setName(e.target.value)}/></label>
      <fieldset><legend>Allowed permissions</legend>{TOKEN_SCOPES.map(s=><label className="consent" key={s.key}><input type="checkbox" checked={scopes.includes(s.key)} onChange={e=>setScopes(prev=>e.target.checked?[...prev,s.key]:prev.filter(x=>x!==s.key))}/>{s.label}</label>)}</fieldset>
      {spending&&<><label>Maximum single payment (J$)<input required inputMode="decimal" value={max} onChange={e=>setMax(e.target.value)}/></label><label>Daily budget (J$, New York day)<input required inputMode="decimal" value={daily} onChange={e=>setDaily(e.target.value)}/></label></>}
      <label>Expires in days<input type="number" min="1" max="365" value={days} onChange={e=>setDays(e.target.value)} required/></label>
      <button disabled={busy||!name.trim()||!scopes.length}>Create API token</button>
    </form>
    <h3>Active and revoked tokens</h3>
    {!tokens.length&&<p>No company API tokens created yet.</p>}
    {tokens.map(t=><article className="release-position" key={t.id}>
      <strong>{t.name}</strong> (<code>{t.keyPrefix}…</code>)
      <p>{t.scopes.join(", ")}</p>
      <p>{t.state}{t.expiresAt?` · expires ${date(t.expiresAt)}`:""} · max {money(t.maxTransferCents)} · daily {money(t.dailyBudgetCents)}</p>
      {t.state==="active"&&<div style={{display:"flex",gap:8}}><button disabled={busy} onClick={()=>void action(t.id,"rotate")}>Rotate token</button><button disabled={busy} onClick={()=>void action(t.id,"revoke")}>Revoke immediately</button></div>}
    </article>)}
  </section>;
}
