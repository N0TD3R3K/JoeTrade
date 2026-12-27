import {CompanyPayroll} from "./CompanyPayroll";
import {CompanyAppAccess} from "./ProgramAccess";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CompanyView } from "../../shared/economy/runtime";
import { stockAccountUrl } from "../../shared/economy/links";
import { acquisitionPreview, standardFormationPreview } from "../../shared/economy/blueprint-v2";
import { StatHelp } from "./StatHelp";
import { api, parseCents } from "./api";
import "./CompanyWorkspace.css";
import { CompanyReceiving } from "./ReceivingPayments";
import { V2Form, Field, Consent } from "./V2Workspace";
import { CompanyBusiness } from "./CompanyBusiness";
import { CompanyAdmission,FixedBillingReplacement } from "./CompanyAdmission";
const money = (cents: number | null | undefined) => cents == null ? "Unavailable" : `J$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const toCents = (value: FormDataEntryValue | null) => {
  const cents = parseCents(String(value ?? ""));
  if (cents === null) throw new Error("Enter a positive J$ amount with up to two decimal places.");
  return cents;
};
export function MyCompany({ csrf, memberId, onChanged, available }: { available:number; csrf: string | null; memberId: string; onChanged: () => Promise<void> }) {
  const stockLink = (path: string, plan?: string) => {
    const url = new URL(stockAccountUrl(window.location.hostname, memberId === "demo-bob" ? "bob" : memberId === "demo-alice" ? "alice" : undefined));
    url.pathname = path;
    if (plan) url.searchParams.set("plan", plan);
    return url.href;
  };
  const keys = useRef(new Map<string, string>());
  const companyRequest = async <T,>(path: string, init?: { method: string; body: string }): Promise<T> => {
    const signature = path + (init?.body ?? "");
    if (init && !keys.current.has(signature)) keys.current.set(signature, crypto.randomUUID());
    const value = await api<T>(`/economy${path}`, init ? { body: JSON.parse(init.body), csrf, key: keys.current.get(signature) } : undefined);
    keys.current.delete(signature);
    return value;
  };
  const economyAction = (_surface: string, action: string, input: unknown) =>
    companyRequest("/commands", { method: "POST", body: JSON.stringify({ action, input }) });
  const [companies, setCompanies] = useState<CompanyView[]>([]),
    [exchangeWarning,setExchangeWarning]=useState(""), [error, setError] = useState(""), [loading, setLoading] = useState(true);
  const load = async () => {
    setLoading(true);
    try { const index=await companyRequest<{companies:CompanyView[];exchangeUnavailable:string|null}>("/company-workspace");setCompanies(index.companies);setExchangeWarning(index.exchangeUnavailable??"");setError(""); }
    catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);
  const [selected, setSelected] = useState(""),
    [showCreate, setShowCreate] = useState(false),
    [section, setSection] = useState<"overview" | "payments" | "people" | "operations" | "services">("overview"),
    [busy, setBusy] = useState(false),
    [actionError, setActionError] = useState(""),
    [notice, setNotice] = useState("");
  const company = companies.find((c) => c.id === selected) ?? companies[0];
  const activeSection = company?.bank?.manager ? section : "overview";
  const perform = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      const result = (await action()) as { id?:string; state?: string; reason?: string };
      setNotice(
        result?.state === "pending"
          ? (result.reason ?? "The operation remains pending.")
          : message,
      );
      if(result?.state === "created" && result.id?.startsWith("private_")){setSelected(result.id);setShowCreate(false);}
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  function formAction(action: string, map: (data: FormData) => unknown) {
    return (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      try {
        const input = map(new FormData(event.currentTarget));
        void perform(
          () => economyAction("member", action, input),
          "Company settings saved.",
        );
      } catch (e) {
        setActionError((e as Error).message);
      }
    };
  }
  return (
    <section className="workspace-page company-workspace">
      {companies.length > 0 && (
        <div className="company-toolbar">
          <label className="economy-company-select">
            Your company
            <select
              value={company?.id ?? ""}
              onChange={(e) => setSelected(e.target.value)}
            >
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.companyKind === "private" ? "Private" : c.ticker} · {c.name}
                </option>
              ))}
            </select>
          </label>
          <div className="company-toolbar-actions">
            <button
              type="button"
              onClick={() => setShowCreate((open) => !open)}
            >
              {showCreate ? "Hide new company form" : "+ New private company"}
            </button>
          </div>
        </div>
      )}
      {(showCreate || (!loading && !companies.length)) && (
        <section className="workspace-card">
          <V2Form title="Create a private company" disabled={busy} button="Create separate company account" onSubmit={d=>perform(()=>economyAction("member","private.create",{name:d.get("name"),handle:d.get("handle"),description:d.get("description"),consent:d.get("consent")==="on"}),"Your private company is ready.")}><p>Start without a stock listing, share issue, fee or automatic funding. Company money stays separate from your personal cash.</p><Field name="name" title="Company name"/><Field name="handle" title="Public company handle (3–40 letters, numbers or hyphens; start with a letter)"/><Field name="description" title="Public description of the company and its services" type="textarea"/><Consent title="I understand that this creates a zero-balance private company, with no stock listing or new J$."/></V2Form>
        </section>
      )}
      {loading&&!companies.length&&<p>Loading company reports… You can still create a private company.</p>}
      {exchangeWarning&&<p role="status" className="economy-alert">Listed-company reports are temporarily unavailable: {exchangeWarning} Private company accounts and Banking payments remain available.</p>}
      {(error || actionError) && (
        <div className="economy-alert" role="alert">
          {error || actionError}
          <button onClick={() => void load()}>Retry</button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {!company ? (
        <div className="workspace-state">
          <h2>No company accounts yet</h2>
          <p>
            Create a private company above, or establish a listed company through JoeSE. Your own companies and settled frozen company shares appear here. Buying ordinary stock does not grant access to these reports.
          </p>
          <a href={stockLink("/market")}>Browse stock listings in JoeSE</a>
        </div>
      ) : (
        <>
          {company.bank?.manager && (
            <div className="page-tabs" role="tablist" aria-label="Company sections">
              {([
                ["overview", "Overview"],
                ["payments", "Payments & links"],
                ["people", "People & payroll"],
                ["operations", "Operations & contracts"],
                ["services", "Services & listing"],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={activeSection === key}
                  onClick={() => setSection(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {activeSection === "overview" && (
            <>
              <div className="economy-metrics">
            {company.companyKind !== "private" && <Metric
              label="Market capitalization"
              value={money(company.marketCapCents)}
            />}
            {company.companyKind !== "private" && <Metric
              label="Stock change this week"
              value={
                company.weeklyChangePercent === null
                  ? "No earlier weekly close"
                  : `${company.weeklyChangePercent.toFixed(2)}%`
              }
            />}
            <Metric
              label="Weekly net revenue"
              value={money(company.bank?.weeklyRevenueCents)}
            />
            <Metric
              label="Lifetime gross revenue"
              value={money(company.bank?.totalRevenueCents)}
            />
            <Metric label="Refunds" value={money(company.bank?.refundsCents)} />
            <Metric
              label="Employee payments"
              value={money(company.bank?.wagesCents)}
            />
            <Metric
              label="Operating cash"
              value={money(company.bank?.operatingCents)}
            />
            <Metric label="Committed company cash" value={money(company.bank?.committedCents)} />
            <Metric label="Available company spending" value={money(company.bank?.spendableCents)} />
            <Metric
              label="Locked founding capital"
              value={money(company.bank?.lockedCapitalCents)}
            />
          </div>
          {!!company.bank?.commitmentShortfallCents && <p className="economy-alert" role="status">
            Outstanding obligations exceed unheld cash by {money(company.bank.commitmentShortfallCents)}.
            They remain owed. New discretionary spending is protected against them.
          </p>}
          {company.companyKind !== "private" && <details className="workspace-card design-preview">
            <summary>V2 capital & acquisition design preview</summary>
            <p>Design only. These calculations do not form, sell or fund a company, change today's listing terms, or release existing capital.</p>
            <p>Future standard formation: {money(standardFormationPreview().contributionCents)} becomes {money(standardFormationPreview().lockedCents)} locked capital and {money(standardFormationPreview().operatingCents)} company operating cash.</p>
            <p>Whole-company acquisition reference: {company.bank ? money(acquisitionPreview(company.bank.lockedCapitalCents, company.bank.operatingCents)) : "Unavailable"} (K + 50% of posted C). This is separate from market capitalization. Obligations still need disclosure; governance and settlement are not available.</p>
            <a href="/rules#economic-policy">Read the draft policies</a>
          </details>}
          {company.companyKind === "private" ? <section className="workspace-card"><h2>Privately owned company</h2><p>{company.ownerName} · @{company.handle}. This company is not listed on JoeSE and has no publicly issued shares. Its bank account and service payments operate independently of the exchange.</p></section> : <section className="workspace-card">
            <h2>Shareholders</h2>
            <p>
              All ordinary and frozen shares count toward ownership. Market
              capitalization includes outstanding issuer inventory, when
              present.
            </p>
            <div className="economy-table-wrap">
              <table className="economy-table">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Shares</th>
                    <th>Ownership</th>
                  </tr>
                </thead>
                <tbody>
                  {company.shareholders.map((s) => (
                    <tr key={s.name}>
                      <td>{s.name}</td>
                      <td>{s.quantity.toLocaleString()}</td>
                      <td>{s.percent.toFixed(2)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>}
          {!company.bank && (
            <section className="workspace-card">
              <h2>Company banking</h2>
              <p>
                {company.bankError ??
                  "This company has no operating account yet."}
              </p>
              {company.canManage && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void perform(
                      () =>
                        companyRequest("/companies/register", {
                          method: "POST",
                          body: JSON.stringify({ companyId: company.id }),
                        }),
                      "Company banking is ready. No funds were created or moved.",
                    )
                  }
                >
                  Initialize company banking
                </button>
              )}
            </section>
          )}
          {company.bank && (
            <p className="economy-note">
              Banking report captured{" "}
              {new Date(company.bank.asOf * 1000).toLocaleString()}. Retained
              revenue {money(company.bank.retainedRevenueCents)}. Book cash and
              locked capital are reported separately from share market value.
            </p>
          )}
          {activeSection === "overview" && company.bank?.manager && !!company.bank.commitments?.length && <section className="workspace-card">
            <h2>Outstanding company commitments</h2>
            <p>Amounts owed, counted once against new spending. A pending refund has not yet reached its customer.</p>
            {company.bank.commitments.map((item) => <div className="economy-line" key={item.id}>
              <span>{item.kind} · {item.source_reference}</span><strong>{money(item.amount_cents)}</strong>
            </div>)}
          </section>}
            </>
          )}
          {activeSection === "payments" && company.bank?.manager && <CompanyReceiving key={`receiving:${company.id}`} companyId={company.id} csrf={csrf} memberId={memberId} available={available} onChanged={async()=>{await load();await onChanged();}}/>}
          {activeSection === "operations" && company.bank?.manager && (
            <CompanyBusiness key={company.id} companyId={company.id} csrf={csrf} memberId={memberId} />
          )}
          {activeSection === "people" && company.bank?.manager&&<CompanyPayroll companyId={company.id} csrf={csrf} onChanged={load}/>}
          {activeSection === "services" && company.bank?.manager&&<CompanyAppAccess key={`apps:${company.id}`} companyId={company.id} csrf={csrf}/>}
          {activeSection === "services" && company.bank?.manager&&<CompanyAdmission key={`admission:${company.id}`} companyId={company.id} memberId={memberId} csrf={csrf} onChanged={async()=>{await load();await onChanged();}}/>}
          {activeSection === "services" && company.bank?.manager && (
              <section className="workspace-card">
                <h2>Services & plans</h2>
                <p>
                  Register the service’s JoeAuth app. A banking operator must
                  approve it before plans can accept J$.
                </p>
                <form
                  className="economy-form"
                  onSubmit={formAction("service.request", (d) => ({
                    companyId: company.id,
                    appId: d.get("appId"),
                    name: d.get("name"),
                  }))}
                >
                  <label>
                    Service name
                    <input name="name" maxLength={120} required />
                  </label>
                  <label>
                    JoeAuth app ID
                    <input name="appId" required maxLength={180} />
                  </label>
                  <button disabled={busy}>Request service approval</button>
                </form>
                <ul>
                  {company.bank.services?.map((s) => (
                    <li key={s.id}>
                      {s.display_name} · {s.state}
                    </li>
                  ))}
                </ul>
                {!!company.bank.services?.some((s) => s.state === "active") && (
                  <details>
                    <summary>Create a billing plan</summary>
                    <form
                      className="economy-form"
                      onSubmit={formAction("plan.create", (d) => ({
                        serviceId: d.get("serviceId"),
                        title: d.get("title"),
                        terms: d.get("terms"),
                        amountCents: toCents(d.get("amount")),
                        kind: d.get("kind"),
                        intervalDays:
                          d.get("kind") === "subscription"
                            ? Number(d.get("interval"))
                            : null,
                      }))}
                    >
                      <label>
                        Approved service
                        <select name="serviceId">
                          {company.bank.services
                            .filter((s) => s.state === "active")
                            .map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.display_name}
                              </option>
                            ))}
                        </select>
                      </label>
                      <label>
                        Plan name
                        <input name="title" required maxLength={120} />
                      </label>
                      <label>
                        Price (J$)
                        <input
                          name="amount"
                          type="number"
                          min="0.01"
                          step="0.01"
                          required
                        />
                      </label>
                      <label>
                        Payment type
                        <select name="kind">
                          <option value="purchase">One-time purchase</option>
                          <option value="subscription">Subscription</option>
                        </select>
                      </label>
                      <label>
                        Subscription interval in calendar days
                        <input
                          name="interval"
                          type="number"
                          min="1"
                          max="366"
                        />
                      </label>
                      <label>
                        Member payment terms
                        <textarea
                          name="terms"
                          rows={3}
                          required
                          maxLength={3000}
                        />
                      </label>
                      <button disabled={busy}>Create immutable plan</button>
                    </form>
                  </details>
                )}
                {company.bank.plans?.map((p) => (
                  <div className="economy-line" key={p.id}>
                    <span>
                      {p.title} · {money(p.amount_cents)} · {p.kind}
                    </span>
                    <a href={stockLink("/account", p.id)}>
                      Member checkout
                    </a>
                  </div>
                ))}
                <FixedBillingReplacement plans={company.bank.plans??[]} csrf={csrf} onChanged={load}/>
              </section>
          )}
          {activeSection === "people" && company.bank?.manager && (
              <section className="workspace-card">
                <h2>Employees & revenue allocation</h2>
                <p>
                  Employee revenue pool:{" "}
                  {company.bank.employeePoolBps === null
                    ? "Not configured"
                    : `${company.bank.employeePoolBps / 100}%`}
                  . Accepted employee weights must total 100% before payroll.
                </p>
                <form
                  className="economy-form"
                  onSubmit={formAction("company.pool", (d) => ({
                    companyId: company.id,
                    poolBps: Math.round(Number(d.get("pool")) * 100),
                  }))}
                >
                  <label>
                    Revenue pool for employees (%)
                    <input
                      name="pool"
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      required
                    />
                  </label>
                  <button disabled={busy}>Set revenue pool</button>
                </form>
                <form
                  className="economy-form"
                  onSubmit={formAction("employee.invite", (d) => ({
                    companyId: company.id,
                    employeeId: d.get("employee"),
                    allocationBps: Math.round(Number(d.get("weight")) * 100),
                  }))}
                >
                  <label>
                    Employee username or banking member ID
                    <input name="employee" required />
                  </label>
                  <label>
                    Share of employee pool (%)
                    <input
                      name="weight"
                      type="number"
                      min="0.01"
                      max="100"
                      step="0.01"
                      required
                    />
                  </label>
                  <button disabled={busy}>Invite employee</button>
                </form>
                <div>
                  {company.bank.employees?.map((a) => (
                    <div key={a.id} className="economy-line">
                      <span>
                        {a.display_name} · {a.allocation_bps / 100}% · {a.state}
                      </span>
                      {a.state !== "ended" && (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void perform(
                              () =>
                                economyAction("member", "employee.end", {
                                  id: a.id,
                                }),
                              "Employee agreement ended.",
                            )
                          }
                        >
                          End agreement
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <form
                  className="economy-form"
                  onSubmit={formAction("payroll.run", (d) => ({
                    companyId: company.id,
                    week: d.get("week"),
                  }))}
                >
                  <label>
                    Closed revenue week (Monday)
                    <input name="week" type="date" required />
                  </label>
                  <button disabled={busy}>Pay funded weekly allocation</button>
                </form>
                <details>
                  <summary>Company payment receipts</summary>
                  {company.bank.payments?.map((payment) => (
                    <div className="economy-line" key={payment.id}>
                      <span>
                        {payment.customer_name} · {money(payment.amount_cents)}{" "}
                        · {payment.kind} · {payment.state}
                        <br />
                        <small>{payment.id}</small>
                      </span>
                      {payment.kind !== "refund" &&
                        payment.state === "posted" && (
                          <button
                            disabled={busy}
                            onClick={() =>
                              void perform(
                                () =>
                                  economyAction("member", "payment.refund", {
                                    id: payment.id,
                                  }),
                                "Refund request recorded. Check the payment status for completion.",
                              )
                            }
                          >
                            Full refund
                          </button>
                        )}
                    </div>
                  ))}
                </details>
                <details>
                  <summary>Refund a service payment</summary>
                  <form
                    className="economy-form"
                    onSubmit={formAction("payment.refund", (d) => ({
                      id: d.get("payment"),
                    }))}
                  >
                    <label>
                      Payment reference
                      <input name="payment" required />
                    </label>
                    <p>
                      A full refund uses available company cash. An underfunded
                      refund remains pending.
                    </p>
                    <button disabled={busy}>Issue or retry full refund</button>
                  </form>
                </details>
              </section>
          )}
        </>
      )}
    </section>
  );
}
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="workspace-card economy-metric">
      <span className="stat-label">{label}<StatHelp label={label} /></span>
      <strong>{value}</strong>
    </div>
  );
}
