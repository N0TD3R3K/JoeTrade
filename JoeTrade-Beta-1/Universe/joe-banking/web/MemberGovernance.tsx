import { useEffect, useState } from "react";
import { api, money, date } from "./api";
import { useV2, V2Form, Field, Consent, Outcome, WorkTerms, type View } from "./V2Workspace";
import { AcquisitionOffer } from "./CompanyBusiness";

export function MemberGovernance({ csrf, memberId, section, role = "member" }: { role?:string; csrf: string | null; memberId: string; section: "cases" | "bills" | "assistance" }) {
  const v = useV2("/economy/v2", csrf), acq = useV2(role === "member" ? "/economy/acquisitions" : null, csrf), [taxes, setTaxes] = useState<View[]>([]), [taxError,setTaxError]=useState("");
  useEffect(() => { if (section === "bills") void api<{ taxes: View[] }>("/economy/me").then((d) => {setTaxes(d.taxes);setTaxError("");}).catch((e) => setTaxError(e.message)); }, [section]);
  return <div className="company-workspace member-governance">
    <Outcome error={v.error || acq.error} notice={v.notice || acq.notice} />
    {!v.data ? <p>Loading your records…</p> : <>
      {section === "cases" && <>
        <section className="workspace-card"><h2>Work agreements</h2><p>Fixed-work offers are independently reviewed before acceptance. Read the company, work period, amount and due date. Accepted wages remain owed if funding or account access later becomes unavailable.</p>
          {!v.data.work.length && <p>No work agreements awaiting you.</p>}
          {v.data.work.map((w: View) => <article className="v2-record" key={w.id}><h3>{w.company_name}</h3><WorkTerms w={w} />{w.state === "approved" && <V2Form title="Review this offer" disabled={v.busy} button="Accept exact work terms" onSubmit={() => v.run("work.accept", { id: w.id, termsHash: w.terms_hash, consent: true })}><Consent /><button type="button" disabled={v.busy} onClick={() => void v.run("work.decline", { id: w.id, termsHash: w.terms_hash, consent: true })}>Decline offer</button></V2Form>}</article>)}
        </section>
        <section className="workspace-card"><h2>Ownership offers</h2><p>Offers requiring your consent as a seller or prospective buyer appear here. Buying ordinary stock alone still does not give My Company report access.</p>
          {acq.error && <p role="alert">{acq.error}</p>}
          {Array.isArray(acq.data) && !acq.data.length && <p>No acquisition offers.</p>}
          {Array.isArray(acq.data) && acq.data.map((q: View) => <AcquisitionOffer key={q.id} q={q} memberId={memberId} send={acq.send} busy={acq.busy} />)}
        </section>
        <section className="workspace-card"><h2>Reports & private cases</h2><p>A report requests manual review. It does not establish wrongdoing or automatically freeze money. Give accurate observations and evidence; good-faith reports are protected.</p>
          <V2Form title="Submit a good-faith report" disabled={v.busy} button="Submit for manual review" onSubmit={(d) => v.run("report.submit", { subject: d.get("subject"), body: d.get("body"), evidence: d.get("evidence") })}><Field name="subject" title="Subject" /><Field name="body" title="What happened" type="textarea" /><Field name="evidence" title="Transaction references and supporting observations" type="textarea" /></V2Form>
          {v.data.reports.map((r: View) => <p key={r.id}><strong>{r.subject}</strong> · {r.state} · {date(r.created_at)}</p>)}
          {!v.data.cases.length && <p>No cases concerning you or a company you manage.</p>}
          {v.data.cases.map((c: View) => <article className="v2-record" key={c.id}><h3>Article {c.article} · {c.state}</h3><p>{c.allegations}</p><h4>Evidence summary</h4><p>{c.evidence_summary}</p>{c.counter_evidence && <p>Counter-evidence: {c.counter_evidence}</p>}
            {!c.notice_at ? <button disabled={v.busy} onClick={() => void v.run("case.acknowledge", { id: c.id, stage: "allegation" })}>Acknowledge receipt of allegation notice</button> : <p>Response period ends {date(c.response_due_at)}.</p>}
            <V2Form title="Respond or provide evidence" disabled={v.busy} button="Record response" onSubmit={(d) => v.run("case.respond", { id: c.id, body: d.get("body") })}><Field name="body" title="Your response and evidence" type="textarea" /></V2Form>
            {c.entries.map((entry: View) => <div className="v2-record" key={entry.id}><p>{entry.kind} · {date(entry.created_at)}</p><p>{entry.body}</p></div>)}
            {c.decisions.map((d: View) => <div className="v2-record" key={d.id}><h4>Decision · {d.state}</h4><p>{d.findings}</p><p>Penalty: {money(d.effective_fine_cents ?? d.fine_cents)}. Severity {(d.effective_severity ?? d.severity) || "No violation"}.</p>
              {!d.notice_at ? <button disabled={v.busy} onClick={() => void v.run("case.acknowledge", { id: c.id, stage: "decision" })}>Acknowledge receipt of decision</button> : <><p>Appeal deadline: {date(d.appeal_deadline)}. A timely appeal stays contested punitive enforcement.</p>{!["appealed", "overturned"].includes(d.state) && !c.appeals.some((a:View) => a.decision_id === d.id) && <V2Form title="Submit an appeal" disabled={v.busy} button="Request independent review" onSubmit={(form) => v.run("case.appeal", { decisionId: d.id, grounds: form.get("grounds"), extensionReason: form.get("extension") })}><Field name="grounds" title="Appeal grounds and evidence" type="textarea" /><Field name="extension" title="If late, explain why an extension is justified" type="textarea" required={false} /></V2Form>}</>}
            </div>)}
            {c.restrictions.map((r: View) => <p key={r.id}><strong>{r.kind.replaceAll("_", " ")}</strong> · {r.scope.replaceAll("_", " ")} · {r.released_at ? "Released" : r.expires_at && r.expires_at * 1000 <= Date.now() ? "Expired" : r.expires_at ? `Expires ${date(r.expires_at)}` : "Permanent authority restriction"}. {r.reasons}</p>)}
            <small>Case reference: {c.id}</small></article>)}
        </section>
      </>}
      {section === "bills" && <>
        <section className="workspace-card"><h2>Restitution & correction claims</h2><p>These return a proven loss to the original injured party. They are separate from fines and public fiscal income.</p>{!v.data.restitution.length && <p>No restitution or correction claims.</p>}{v.data.restitution.map((r:View) => <article className="v2-record" key={r.id}><p>{money(r.amount_cents)} · {r.state} · {r.correction_of ? "Correction of an overturned transfer" : "Original-party loss recovery"}</p><p>{r.reason}</p>{r.state === "owed" && r.can_pay === 1 && <button disabled={v.busy} onClick={() => void v.run("restitution.pay",{id:r.id})}>Pay or retry recorded obligation</button>}<small>Case {r.case_id} · Claim {r.id}</small></article>)}</section>
        <section className="workspace-card"><h2>Weekly tax</h2><p>Weekly whole-income tax remains separate from financial penalties. The combined taxable base is assessed once; a display breakdown never adds a second capital-gains charge.</p>
          {taxError && <p role="alert">Tax statements are unavailable: {taxError}</p>}
          {!taxError && !taxes.length ? <p>No weekly tax statements.</p> : taxes.map((t) => <div className="v2-record" key={t.id}><strong>Week {t.week_key}</strong><p>Taxable income {money(t.taxable_cents)} · Tax {money(t.assessed_cents)} · Paid {money(t.paid_cents)} · {t.basis_complete ? "Evidence complete" : "Evidence review required"}</p></div>)}
        </section>
        <section className="workspace-card"><h2>Financial penalty items</h2><p>A company fine belongs to the responsible company. It is not automatically your personal liability. An issued bill is not a cash deduction, and disputed fines remain stayed during a timely appeal.</p>
          {!v.data.bills.length && <p>No financial penalty items.</p>}
          {v.data.bills.map((b: View) => <article className="v2-record" key={b.id}><h3>Article {b.article} · Severity {b.severity}</h3><p>Responsible party: {b.debtor_type === "member" ? "Your member account" : "Company account"}. Assessed {money(b.assessed_cents)} · Collected {money(b.collected_cents)} · Refunded {money(b.refunded_cents)}.</p><p>{b.state.replaceAll("_", " ")} · {b.due_at ? `Due ${date(b.due_at)}` : "Awaiting effective decision notice"}.</p><a href="/cases">Read the case or appeal</a><p><small>Case {b.case_id} · Rule {b.rule_id}</small></p></article>)}
        </section>
      </>}
      {section === "assistance" && <section className="workspace-card"><h2>Funded assistance & redistribution</h2><p>Payments require an approved program, reviewed eligibility and actual funding. The proposed UBI and fiscal percentages are not automatic entitlements or new currency.</p>
        {!v.data.assistance.length && <p>No approved assistance or redistribution records yet.</p>}
        {v.data.assistance.map((a: View) => <div className="v2-record" key={a.id}><strong>{a.purpose.replaceAll("_", " ")} · {a.period_key}</strong><p>{money(a.amount_cents)} · {a.state}. Reference: {a.program_key}</p></div>)}
        <p>For hardship review, submit a private request with the minimum necessary financial context through <a href="/cases">Reports & notices</a>. Approval and amounts follow the effective program rules.</p>
      </section>}
    </>}
  </div>;
}
