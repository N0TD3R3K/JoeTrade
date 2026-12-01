import { useEffect, useId, useRef, useState } from "react";
import { api } from "./api";
import { SavedRecipients } from "./SavedRecipients";
export interface Receiver {id:number;kind:"company"|"bank";companyId:string|null;accountNumber:string;name:string;handle:string|null;description:string;state:string}
export function ReceivingSearch({csrf,selected,onSelect,bank,disabled}:{csrf:string|null;selected:Receiver|null;onSelect:(r:Receiver|null)=>void;bank?:Receiver;disabled:boolean}) {
  const listId=useId(),generation=useRef(0),[query,setQuery]=useState(""),[rows,setRows]=useState<Receiver[]>([]),[finding,setFinding]=useState(false),[error,setError]=useState(""),[open,setOpen]=useState(false),[active,setActive]=useState(-1),[composing,setComposing]=useState(false);
  useEffect(()=>()=>{generation.current++;},[]);
  useEffect(()=>{
    let live=true;const controller=new AbortController();setRows([]);setActive(-1);setError("");
    if(composing||query.trim().length<2){setFinding(false);return()=>{live=false;controller.abort();};}
    setFinding(true);
    const timer=window.setTimeout(()=>{
      void api<Receiver[]>(`/economy/receiving/lookup?query=${encodeURIComponent(query.trim())}`,undefined,controller.signal)
        .then(r=>{if(live){setRows(r);setFinding(false);}})
        .catch(e=>{if(live&&(e as Error).name!=="AbortError"){setError((e as Error).message);setFinding(false);}});
    },250);
    return()=>{live=false;window.clearTimeout(timer);controller.abort();};
  },[query,composing]);
  const choose=(r:Receiver)=>{generation.current++;onSelect(r);setOpen(false);setActive(-1);};
  return <div className="receiving-search">
    <SavedRecipients csrf={csrf} types={["company","bank"]} selected={selected?{recipientType:selected.kind,recipientId:String(selected.id)}:null} disabled={disabled} onSelect={r=>{
      const current=++generation.current;
      void api<Receiver[]>(`/economy/receiving/lookup?query=${encodeURIComponent(r.accountNumber??"")}`).then(matches=>{
        if(generation.current!==current)return;
        const found=matches.find(m=>String(m.id)===r.recipientId&&m.kind===r.recipientType);
        if(found)choose(found);else setError("This saved receiving account is no longer available.");
      }).catch(e=>{if(generation.current===current)setError((e as Error).message);});
    }}/>
    <label htmlFor={`${listId}-input`}>Company name, @handle or receiving account number</label>
    <input id={`${listId}-input`} role="combobox" aria-autocomplete="list" aria-expanded={open&&query.trim().length>=2} aria-controls={listId} aria-activedescendant={active>=0?`${listId}-${active}`:undefined}
      value={query} maxLength={180} autoComplete="off" disabled={disabled}
      onChange={e=>{generation.current++;setQuery(e.target.value);onSelect(null);setOpen(true);}}
      onFocus={()=>setOpen(true)} onBlur={()=>setOpen(false)}
      onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)}
      onKeyDown={e=>{
        if(e.nativeEvent.isComposing)return;
        if(e.key==="Escape"){setOpen(false);setActive(-1);}
        if(e.key==="ArrowDown"){e.preventDefault();setOpen(true);setActive(i=>Math.min(rows.length-1,i+1));}
        if(e.key==="ArrowUp"){e.preventDefault();setActive(i=>rows.length?Math.max(0,i-1):-1);}
        if(e.key==="Enter"){e.preventDefault();if(open&&rows[active])choose(rows[active]);}
      }}/>
    {open&&query.trim().length>=2&&<div className="receiving-suggestions">
      {finding?<p role="status">Finding receiving accounts…</p>:<>
        <div role="listbox" id={listId} aria-label="Receiving accounts">{rows.map((r,i)=><button key={r.id} id={`${listId}-${i}`} role="option" aria-selected={active===i} type="button" className="receiving-choice" disabled={disabled}
          onMouseDown={e=>e.preventDefault()} onClick={()=>choose(r)}><strong>{r.name}</strong><span>{r.handle?`@${r.handle} · `:""}{r.accountNumber} · {r.kind==="bank"?"Official bank account":"Company account"}</span></button>)}</div>
        {!rows.length&&!error&&<p>No active receiving accounts match this search.</p>}
      </>}
    </div>}
    {error&&<p role="alert">{error}</p>}
    {bank&&<button type="button" className="button secondary" disabled={disabled} onClick={()=>choose(bank)}>Pay Joe Banking</button>}
  </div>;
}
