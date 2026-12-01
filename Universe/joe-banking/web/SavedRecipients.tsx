import { useEffect, useState } from "react";
import { api } from "./api";
export interface SavedRecipient {
  id:number;recipientType:"member"|"company"|"bank";recipientId:string;nickname:string;
  name:string;handle:string|null;accountNumber:string|null;active:boolean;
}
type Page={items:SavedRecipient[];nextCursor:string|null};
export function SavedRecipients({csrf,types,selected,onSelect,disabled=false}:{
  csrf:string|null;types:SavedRecipient["recipientType"][];
  selected?:{recipientType:SavedRecipient["recipientType"];recipientId:string}|null;
  onSelect:(r:SavedRecipient)=>void;disabled?:boolean;
}) {
  const [page,setPage]=useState<Page>({items:[],nextCursor:null}),[label,setLabel]=useState(""),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[ready,setReady]=useState(false),[editing,setEditing]=useState<{id:number;label:string}|null>(null);
  const load=async()=>setPage(await api<Page>("/contacts"));
  useEffect(()=>{let live=true;void api<{contacts:boolean}>("/capabilities").then(async c=>{
    if(!c.contacts)return;const p=await api<Page>("/contacts");if(live){setPage(p);setReady(true);}
  }).catch(e=>{if(live)setError((e as Error).message)});return()=>{live=false;};},[]);
  const change=async(run:()=>Promise<unknown>,message:string)=>{
    setBusy(true);setError("");setNotice("");try{await run();await load();setNotice(message);return true;}catch(e){setError((e as Error).message);return false;}finally{setBusy(false);}
  };
  if(!ready)return error?<p role="alert">{error}</p>:null;
  return <section className="saved-recipients" aria-label="Saved recipients">
    <h3>Saved recipients</h3>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {!page.items.some(r=>types.includes(r.recipientType))&&<p>Save a verified recipient to find them faster next time.</p>}
    <ul>{page.items.filter(r=>types.includes(r.recipientType)).map(r=><li key={r.id}>
      <button type="button" className="button secondary" disabled={disabled||busy||!r.active} onClick={()=>onSelect(r)}>
        {r.nickname||r.name}{r.nickname?` · ${r.name}`:""}{r.handle?` · @${r.handle}`:""}{r.accountNumber?` · ${r.accountNumber}`:""}{!r.active?" · Unavailable":""}
      </button>
      <button type="button" className="button secondary" disabled={disabled||busy} aria-label={`Edit nickname for ${r.name}`} onClick={()=>setEditing({id:r.id,label:r.nickname})}>Edit nickname</button>
      <button type="button" className="button secondary" disabled={disabled||busy} aria-label={`Remove ${r.nickname||r.name} from saved recipients`} onClick={()=>void change(()=>api(`/contacts/${r.id}`,{method:"DELETE",csrf}),"Saved recipient removed.")}>Remove</button>
    </li>)}</ul>
    {editing&&<form className="contact-save-form" onSubmit={e=>{e.preventDefault();void change(()=>api(`/contacts/${editing.id}`,{method:"PATCH",csrf,body:{nickname:editing.label}}),"Nickname updated.").then(ok=>{if(ok)setEditing(null);});}}>
      <label>Private nickname<input value={editing.label} maxLength={80} onChange={e=>setEditing({...editing,label:e.target.value})}/></label>
      <button className="button secondary" disabled={busy||disabled}>Save nickname</button><button type="button" className="button secondary" onClick={()=>setEditing(null)} disabled={busy}>Cancel</button>
    </form>}
    {page.nextCursor&&<button type="button" className="button secondary" disabled={busy} onClick={()=>void(async()=>{
      setBusy(true);setError("");try{const next=await api<Page>(`/contacts?before=${page.nextCursor}`);setPage(p=>({items:[...p.items,...next.items],nextCursor:next.nextCursor}));}
      catch(e){setError((e as Error).message);}finally{setBusy(false);}
    })()}>More saved recipients</button>}
    {selected&&<form className="contact-save-form" onSubmit={e=>{e.preventDefault();void change(()=>api("/contacts",{csrf,body:{...selected,nickname:label}}),"Recipient saved.");}}>
      <label>Private nickname (optional)<input value={label} maxLength={80} onChange={e=>setLabel(e.target.value)} disabled={busy||disabled}/></label>
      <button className="button secondary" disabled={busy||disabled}>Add recipient</button>
    </form>}
  </section>;
}
