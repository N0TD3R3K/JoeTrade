import { useEffect, useState } from "react";
import policyText from "../../shared/governance/juep-v2.txt?raw";
import operationsText from "../../shared/governance/operations-v2.txt?raw";
import { api, date } from "./api";
import lawText from "../../shared/governance/jutl-v2.txt?raw";
import { draftRules, sanctionCatalog } from "../../shared/governance/registry";
import { stockAccountUrl } from "../../shared/economy/links";
import "./RulesReader.css";

const markers = [...lawText.matchAll(/^CHAPTER ([IVX]+) — (.+)$/gm)];
const chapters = markers.map((m, i) => ({ id: `chapter-${m[1].toLowerCase()}`,
  title: m[0], body: lawText.slice(m.index! + m[0].length, markers[i + 1]?.index ?? lawText.length).trim() }));
function Paragraphs({ text }: { text: string }) {
  return <>{text.split(/\n\s*\n/).map((p, i) => {
    const article = /^Article ([0-9EO]\.\d{2}) —/.exec(p);
    if (article) return <h3 id={`article-${article[1]}`} key={i}>{p}</h3>;
    if (p.startsWith("REFERENCE NOTES")) return <h3 key={i}>{p}</h3>;
    return <p key={i}>{p.split(/(https:\/\/\S+)/).map((part, j) => part.startsWith("https://") ? <a href={part} key={j}>{part}</a> : part)}</p>;
  })}</>;
}
export function RulesReader() {
  const [search, setSearch] = useState("");
  const [published, setPublished] = useState<{ rules: Record<string, any>[]; effective: { id:string; layer:string; version:number }[]; enforcement: { article:string; decisions:number }[] } | null>(null), [statusError,setStatusError] = useState("");
  useEffect(() => { void api<typeof published>("/governance/public").then(setPublished).catch((e) => setStatusError((e as Error).message)); }, []);
  useEffect(() => { document.title = "Rules & Policies — Joe Universe"; }, []);
  const matches = sanctionCatalog.filter((a) => `${a.article} ${a.title}`.toLowerCase().includes(search.toLowerCase().trim()));
  return <div className="rules-reader">
    <a className="rules-skip" href="#rules-content">Skip to rules</a>
    <header className="rules-topbar">
      <a className="rules-brand" href="/account"><span>J</span><strong>JOE UNIVERSE</strong><small>Rules & policies</small></a>
      <nav aria-label="Universe websites"><a href="/account">Banking</a><a href={stockAccountUrl(window.location.hostname)}>JoeSE</a></nav>
    </header>
    <div className="rules-layout">
      <aside className="rules-toc" aria-label="Rules contents">
        <span className="eyebrow">THE RULEBOOK</span>
        <a href="#status">Versions & status</a>
        <a href="#jutl">Trading laws · JUTL</a>
        {chapters.map((c) => <a className="rules-chapter-link" href={`#${c.id}`} key={c.id}>{c.title.replace(/^CHAPTER /, "")}</a>)}
        <a href="#economic-policy">Economic policy · JUEP</a>
        <a href="#operations">Operational regulations</a>
        <a href="#changes">Changes & next steps</a>
      </aside>
      <main id="rules-content">
        <div className="rules-hero">
          <span className="eyebrow">A SHARED ECONOMY. CLEAR RULES.</span>
          <h1>Know the rules.<br/>Understand your rights.</h1>
          <p>The public rulebook and review drafts for Joe Universe's fictional J$ economy. Read without signing in.</p>
        </div>
        <section className="rules-status" id="status">
          <span className="rules-badge">DRAFT FOR REVIEW</span>
          <h2>{published?.effective.length ? "Effective rules and archived versions" : "No effective V2 version has been published"}</h2>
          {statusError && <p role="alert">Published status is unavailable: {statusError}. The drafts below are not authority to act.</p>}
          {published?.effective.map((r) => <p key={r.id}><a href={`#version-${r.id}`}>{r.layer} · version {r.version} · currently effective</a></p>)}
          {published?.rules.map((r) => <details className="rules-index" id={`version-${r.id}`} key={r.id}><summary>{r.layer} · V{r.version} · {published.effective.some((e) => e.id === r.id) ? "Effective" : r.state === "retired" ? "Archived" : r.effective_at * 1000 > Date.now() ? "Published, future effective date" : "Superseded"}</summary><p>Approved {date(r.approved_at)} by {r.approved_by}. Published {date(r.published_at)} by {r.published_by}. Effective {date(r.effective_at)}.</p><p>Version {r.id} · Hash {r.terms_hash}</p><Paragraphs text={r.content} /></details>)}
          <p>This reader does not approve a law, impose a fine, freeze an account or activate a payment. Formal approval, publication and an effective date are still required. J$ has no official real-world or redemption value.</p>
          <div className="rules-versions">{draftRules.map((rule) => <div key={rule.id}><strong>{rule.layer}</strong><span>V{rule.version} · Draft · No effective date</span><p>{rule.scope}</p></div>)}</div>
        </section>
        <section id="jutl" className="rules-section">
          <span className="eyebrow">TIER ONE</span><h2>Joe Universe Trading Laws</h2>
          <p>The complete English JUTL V2 draft follows, including all 26 offenses and the procedures in Chapter VII. These are internal participation rules; external references do not imply agency endorsement.</p>
          <label className="rules-search">Find an offense by article or name<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="For example: payroll or 3.02" /></label>
          <details className="rules-index" open={Boolean(search.trim()) || undefined}>
            <summary>{matches.length} matching {matches.length === 1 ? "offense" : "offenses"}</summary>
            <div>{matches.map((a) => <a key={a.article} href={`#article-${a.article}`}>{a.article} · {a.title.replace(/ Operation$/, "")}</a>)}</div>
          </details>
          <div className="rules-introduction"><Paragraphs text={lawText.slice(0, markers[0].index).trim()} /></div>
        </section>
        {chapters.map((chapter) => <section className="rules-section law-chapter" id={chapter.id} key={chapter.id}>
          <h2>{chapter.title}</h2><Paragraphs text={chapter.body} />
          <a className="rules-back" href="#status">Back to contents</a>
        </section>)}
        <section id="economic-policy" className="rules-section">
          <span className="eyebrow">TIER TWO · COMPLETE REVIEW DRAFT</span><h2>Joe Universe Economic Policy</h2>
          <p>The review draft follows the blueprint. It remains subject to exact version approval, publication and its effective time. These are the main provisions:</p>
          <ul><li>Standard J$5,000 formation: J$1,000 locked founding capital and J$4,000 company operating cash.</li>
            <li>Company cash may fund authorized genuine payroll and B2B services; it is not the owner's wallet.</li>
            <li>Whole-company acquisition reference: K + 0.5C. Buyer payment goes to entitled sellers; company money and obligations stay with the company.</li>
            <li>Funded procurement and hardship purposes belong within Banking Redistribution. Finally available collected fines may become an eligible funding source.</li></ul>
          <div className="rules-notice"><strong>Proposals remain inactive</strong><p>The 40/30/20/10 split, J$50 weekly UBI, four-week prefunding, J$25 candidate issuance cap, liability-adjusted valuation, loan proposal and savings-interest products are not activated here. Existing capital is not converted automatically.</p></div>
          <p>The current whole-income weekly tax brackets remain 0%, 2%, 3%, 5% and 10% at the existing J$500 / 2,000 / 3,500 / 5,000 boundaries. New corporate taxes and UBI tax treatment have not been decided.</p><details className="rules-index"><summary>Read the complete JUEP review draft</summary><Paragraphs text={policyText} /></details>
        </section>
        <section id="operations" className="rules-section">
          <span className="eyebrow">TIER THREE · COMPLETE REVIEW DRAFT</span><h2>Operational Regulations</h2>
          <p>The complete review draft below governs exact contract consent, invoice and original-payment receipts, employee agreements, payroll sources, spending commitments, independent approvals, evidence access and recoverable settlement.</p>
          <p>Operational procedures cannot create a new fine, extend a freeze, change tax policy or authorize issuance. Reports and alerts require manual investigation; they do not establish guilt. Missing staff or a pending appeal cannot extend a temporary hold indefinitely.</p>
          <p>Signed-in members can submit reports, answer their own cases and appeal through Banking’s Notices & Agreements page. Detailed evidence and personal finances require authorized access.</p><details className="rules-index"><summary>Read the complete Operational Regulations review draft</summary><Paragraphs text={operationsText} /></details>
        </section>
        {!!published?.enforcement.length && <section className="rules-section"><h2>Anonymized closed-case counts</h2>{published.enforcement.map((r) => <p key={r.article}>Article {r.article}: {r.decisions} closed {r.decisions === 1 ? "case" : "cases"}.</p>)}</section>}
        <section id="changes" className="rules-section">
          <h2>Versions, changes & next steps</h2>
          <p>November 28, 2026: the V2 draft reader and structured sanction reference were added for review. No effective V2 version has been published. There is no approved transition of legacy capital or penalties.</p>
          <p>Published versions above identify approval authority, effective time, content and archived versions. Private investigations and case evidence are never published here.</p>
        </section>
      </main>
    </div>
    <footer>JOETRADE · JOE UNIVERSE · Fictional currency, shared responsibilities.</footer>
  </div>;
}
