import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { wallToSeconds } from "../../shared/economy/runtime";
import { api, money, parseCents, date } from "./api";
export type View = Record<string, any>;
export const amount = (d: FormData, key = "amount") => {
  const n = parseCents(String(d.get(key) ?? "")); if (n === null) throw new Error("Enter a positive amount with up to two decimal places."); return n;
};
export const instant = (d: FormData, key: string) => wallToSeconds(String(d.get(key) ?? ""));
export function useV2(path: string | null, csrf: string | null) {
  const [data, setData] = useState<View | null>(null), [error, setError] = useState(""), [notice, setNotice] = useState(""), [busy, setBusy] = useState(false);
  const keys = useRef(new Map<string, string>());
  const load = async () => { if (!path) { setData([] as unknown as View); return; } try { setData(await api(path)); setError(""); } catch (e) { setError((e as Error).message); } };
  useEffect(() => { setData(null); void load(); }, [path]);
  const send = async (url: string, body: unknown) => {
    const signature = url + JSON.stringify(body); if (!keys.current.has(signature)) keys.current.set(signature, crypto.randomUUID());
    setBusy(true); setError(""); setNotice("");
    try { const result = await api<View>(url, { body, csrf, key: keys.current.get(signature) }); keys.current.delete(signature); setNotice(result.reason ?? `Recorded: ${String(result.state ?? "complete").replaceAll("_", " ")}.`); await load(); return result; }
    catch (e) { setError((e as Error).message); return null; } finally { setBusy(false); }
  };
  return { data, error, notice, busy, load, send, run: (action: string, input: unknown) => send("/economy/commands", { action, input }) };
}
export function V2Form({ title, children, disabled = false, onSubmit, button = "Submit" }: { title: string; children: ReactNode; disabled?: boolean; onSubmit: (d: FormData) => unknown; button?: string }) {
  const [error, setError] = useState("");
  return <details className="v2-form"><summary>{title}</summary><form className="economy-form" onSubmit={(event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); try { setError(""); void onSubmit(new FormData(event.currentTarget)); } catch (e) { setError((e as Error).message); }
  }}><fieldset disabled={disabled}>{children}<button>{button}</button></fieldset>{error && <p role="alert">{error}</p>}</form></details>;
}
export function Field({ name, title, type = "text", required = true }: { name: string; title: string; type?: string; required?: boolean }) {
  return <label>{title}{type === "textarea" ? <textarea name={name} rows={4} required={required} maxLength={12000} /> : <input name={name} type={type} required={required} {...(type === "number" ? { min: ".01", step: ".01" } : {})} />}</label>;
}
export function Consent({ title = "I have read and agree to these exact terms." }: { title?: string }) {
  return <label className="v2-consent"><input type="checkbox" name="consent" required />{title}</label>;
}
export function Outcome({ error, notice }: { error: string; notice: string }) {
  return <>{error && <p role="alert" className="economy-alert">{error}</p>}{notice && <p role="status" className="v2-notice">{notice}</p>}</>;
}
export function WorkTerms({ w }: { w: View }) {
  return <><p><strong>{money(w.amount_cents)}</strong> · {w.source_type.replaceAll("_", " ")} · {w.state}</p><p>{w.description}</p><p>Work: {date(w.starts_at)} — {date(w.ends_at)}. Due: {date(w.due_at)} (New York).</p></>;
}
