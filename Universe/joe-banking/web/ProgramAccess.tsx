import { useEffect, useRef, useState } from "react";
import { Check, Copy, RefreshCw, ShieldOff } from "lucide-react";
import { api, money, date, parseCents } from "./api";
import type { ProgramView } from "../../shared/releases/program-view";
import type { CoreScope } from "../src/transactions/service-auth";

export function BankPlanCheckout({
  id,
  csrf,
  onChanged,
}: {
  id: string;
  csrf: string | null;
  onChanged: () => Promise<void>;
}) {
  const [plan, setPlan] = useState<Record<string, any> | null>(null);
  const [error, setError] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [posted, setPosted] = useState(false);
  const key = useRef(crypto.randomUUID());

  useEffect(() => {
    setPlan(null);
    setError("");
    setConsent(false);
    setPosted(false);
    key.current = crypto.randomUUID();
    void api<Record<string, any>>(`/economy/plans/${encodeURIComponent(id)}`)
      .then(setPlan)
      .catch((e) => setError((e as Error).message));
  }, [id]);

  async function accept() {
    if (!plan) return;
    setBusy(true);
    setError("");
    try {
      const checkout = new URLSearchParams(location.search).get("checkout");
      await api("/economy/commands", {
        csrf,
        key: key.current,
        body: {
          action: "checkout.accept",
          input: {
            planId: plan.id,
            termsHash: plan.terms_hash,
            consent: true,
            ...(checkout ? { checkoutId: checkout } : {}),
          },
        },
      });
      setPosted(true);
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel release-programs">
      <h2>Review company payment</h2>
      {error && (
        <p role="alert" className="gateway-error">
          {error}
        </p>
      )}
      {posted ? (
        <p role="status" className="checkout-status is-success">
          Payment recorded.{" "}
          {plan?.kind === "subscription"
            ? "Your fixed subscription is active. You can cancel future renewals in Subscriptions & Billing."
            : "The company has received the one-time payment."}
        </p>
      ) : plan ? (
        <>
          <h3>{plan.title}</h3>
          <p>Company: {plan.merchant_name}</p>
          <p>
            <strong>{money(plan.amount_cents)}</strong>{" "}
            {plan.kind === "subscription"
              ? `now and every ${plan.interval_days} calendar days until canceled`
              : "once"}
            .
          </p>
          <p className="plan-terms">{plan.terms}</p>
          <p>
            This payment uses your disposable Banking balance. A changed price
            requires a new offer and your fresh approval. Canceling stops future
            charges and preserves the already-paid service period.
          </p>
          <label className="consent">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>
              I accept these exact fixed terms and authorize{" "}
              {plan.kind === "subscription"
                ? "this payment and the scheduled renewals"
                : "this one-time payment"}
              .
            </span>
          </label>
          <button
            className="btn-primary"
            disabled={busy || !consent}
            onClick={() => void accept()}
          >
            {busy ? "Recording…" : "Confirm payment"}
          </button>
        </>
      ) : !error ? (
        <p>Loading fixed terms…</p>
      ) : null}
    </section>
  );
}

export function ProgramNotices() {
  const [items, setItems] = useState<ProgramView["notices"]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    void api<ProgramView>("/economy/v101/me")
      .then((v) => setItems(v.notices ?? []))
      .catch((e) => setError((e as Error).message));
  }, []);
  return (
    <section className="panel">
      <h2>Banking notices</h2>
      {error && (
        <p role="alert" className="gateway-error">
          {error}
        </p>
      )}
      {!items.length && !error && (
        <p className="gateway-empty">
          No loan, savings, admission or billing notices.
        </p>
      )}
      {items.map((n) => {
        const next = /Replacement: ([a-zA-Z0-9:_-]+)/.exec(n.message)?.[1];
        return (
          <article className="release-position" key={n.id}>
            <p>{n.message}</p>
            <small>{date(n.created_at)} · New York time</small>
            {next && (
              <p>
                <a href={`/pay/plan/${encodeURIComponent(next)}`}>
                  Review the new fixed-price offer
                </a>
              </p>
            )}
          </article>
        );
      })}
    </section>
  );
}

type CompanyToken = {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  maxTransferCents: number;
  dailyBudgetCents: number;
  expiresAt: number | null;
  state: string;
  createdAt: number;
  lastUsedAt: number | null;
};

const SCOPE_GROUPS = [
  {
    title: "Company Account",
    items: [
      { key: "bank:company:profile:read", label: "Read company profile" },
      { key: "bank:company:profile:write", label: "Edit public description" },
      { key: "bank:company:accounts:read", label: "Read company balances" },
      { key: "bank:company:transactions:read", label: "Read transaction history" },
      { key: "bank:company:pay", label: "Send payments & refunds" },
      { key: "bank:company:products:manage", label: "Manage products & checkouts" },
      { key: "bank:company:subscriptions:manage", label: "Manage subscriptions" },
      { key: "bank:company:events:read", label: "Read company events" },
    ],
  },
  {
    title: "Transaction Core",
    items: [
      { key: "core:config:read", label: "Read core configuration" },
      { key: "core:accounts:read", label: "Read core accounts" },
      { key: "core:accounts:write", label: "Manage core accounts" },
      { key: "core:transfers:read", label: "Read transfers" },
      { key: "core:transfers:write", label: "Create & manage transfers" },
      { key: "core:refunds:write", label: "Issue refunds" },
      { key: "core:bills:read", label: "Read bills" },
      { key: "core:bills:write", label: "Create & manage bills" },
      { key: "core:events:read", label: "Read core events" },
    ],
  },
  {
    title: "Payment Gateway",
    items: [
      { key: "gateway:checkout:read", label: "Read checkout sessions" },
      { key: "gateway:checkout:write", label: "Create & manage checkout sessions" },
      { key: "gateway:mandates:read", label: "Read billing mandates" },
      { key: "gateway:mandates:charge", label: "Charge billing mandates" },
      { key: "gateway:subscriptions:manage", label: "Manage gateway subscriptions" },
      { key: "gateway:webhooks:manage", label: "Manage webhooks" },
    ],
  },
] as const;

type AdminOnlyCoreScope = "core:config:write" | "core:credentials:manage";
type GrantableCompanyScope = Exclude<CoreScope, AdminOnlyCoreScope>;
type UiScopeKey = (typeof SCOPE_GROUPS)[number]["items"][number]["key"];
const _assertAllGrantableScopesCovered: Record<
  Exclude<GrantableCompanyScope, UiScopeKey> | Exclude<UiScopeKey, GrantableCompanyScope>,
  never
> = {};
void _assertAllGrantableScopesCovered;

const ALL_COMPANY_SCOPES: string[] = SCOPE_GROUPS.flatMap((group) =>
  group.items.map((item) => item.key),
);

export function CompanyAppAccess({
  companyId,
  csrf,
}: {
  companyId: string;
  csrf: string | null;
}) {
  const [tokens, setTokens] = useState<CompanyToken[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["bank:company:accounts:read"]);
  const [max, setMax] = useState("10.00");
  const [daily, setDaily] = useState("50.00");
  const [days, setDays] = useState("30");
  const [permanent, setPermanent] = useState(false);
  const [issuedKey, setIssuedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = () =>
    api<CompanyToken[]>(
      `/core/credentials?ownerType=company&ownerId=${encodeURIComponent(companyId)}`,
    ).then(setTokens);

  useEffect(() => {
    void load().catch((e) => setError((e as Error).message));
  }, [companyId]);

  const spending =
    scopes.includes("bank:company:pay") ||
    scopes.includes("core:transfers:write") ||
    scopes.includes("gateway:mandates:charge");

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setIssuedKey(null);
    setCopied(false);
    try {
      const created = await api<{ apiKey: string }>("/core/credentials", {
        csrf,
        body: {
          ownerType: "company",
          ownerId: companyId,
          name: name.trim(),
          scopes,
          maxTransferCents: spending ? parseCents(max) : 0,
          dailyBudgetCents: spending ? parseCents(daily) : 0,
          expiresAt: permanent
            ? null
            : Math.floor(Date.now() / 1000) + Number(days) * 86400,
        },
      });
      setIssuedKey(created.apiKey);
      setName("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function action(id: string, kind: "rotate" | "revoke") {
    setBusy(true);
    setError("");
    setIssuedKey(null);
    setCopied(false);
    try {
      const res = await api<{ apiKey?: string }>(
        `/core/credentials/${encodeURIComponent(id)}/${kind}`,
        { csrf, body: {} },
      );
      if (res.apiKey) setIssuedKey(res.apiKey);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copyIssuedKey() {
    if (!issuedKey) return;
    try {
      await navigator.clipboard.writeText(issuedKey);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="workspace-card release-programs token-manager">
      <div>
        <h2>Company API tokens</h2>
        <p>
          Create and manage self-maintained JoeBank API tokens (
          <code>jbk_live_…</code>) for this company. No JoeAuth delegation is
          required. Tokens stop working immediately when revoked or if the
          issuing manager loses company access.
        </p>
      </div>

      {error && (
        <p role="alert" className="gateway-error">
          {error}
        </p>
      )}

      {issuedKey && (
        <div role="status" className="token-secret-banner">
          <strong>Copy this API token now (shown once)</strong>
          <div className="token-secret-row">
            <code>{issuedKey}</code>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void copyIssuedKey()}
            >
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {copied ? "Copied" : "Copy token"}
            </button>
          </div>
        </div>
      )}

      <form className="economy-form" onSubmit={(e) => void create(e)}>
        <label>
          Token name
          <input
            required
            placeholder="e.g. Joe Shop Backend"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        <div className="token-scope-toolbar">
          <span className="token-scope-count">
            Scopes ({scopes.length}/{ALL_COMPANY_SCOPES.length})
          </span>
          <button
            type="button"
            className="btn-secondary token-scope-toggle"
            onClick={() =>
              setScopes(
                scopes.length === ALL_COMPANY_SCOPES.length
                  ? []
                  : [...ALL_COMPANY_SCOPES],
              )
            }
          >
            {scopes.length === ALL_COMPANY_SCOPES.length ? "Clear" : "Select all"}
          </button>
        </div>

        <div className="token-scope-groups">
          {SCOPE_GROUPS.map((group) => (
            <fieldset className="token-scope-group" key={group.title}>
              <legend>{group.title}</legend>
              {group.items.map((s) => (
                <label className="consent" key={s.key}>
                  <input
                    type="checkbox"
                    checked={scopes.includes(s.key)}
                    onChange={(e) =>
                      setScopes((prev) =>
                        e.target.checked
                          ? [...prev, s.key]
                          : prev.filter((x) => x !== s.key),
                      )
                    }
                  />
                  <span>{s.label}</span>
                </label>
              ))}
            </fieldset>
          ))}
        </div>

        {spending && (
          <>
            <label>
              Maximum single payment (J$)
              <input
                required
                inputMode="decimal"
                value={max}
                onChange={(e) => setMax(e.target.value)}
              />
            </label>
            <label>
              Daily budget (J$, New York day)
              <input
                required
                inputMode="decimal"
                value={daily}
                onChange={(e) => setDaily(e.target.value)}
              />
            </label>
          </>
        )}

        <label className="consent">
          <input
            type="checkbox"
            checked={permanent}
            onChange={(e) => setPermanent(e.target.checked)}
          />
          <span>Permanent (never expires)</span>
        </label>

        {!permanent && (
          <label>
            Expires in days
            <input
              type="number"
              min="1"
              max="365"
              value={days}
              onChange={(e) => setDays(e.target.value)}
              required
            />
          </label>
        )}

        <button
          className="btn-primary"
          disabled={busy || !name.trim() || !scopes.length}
        >
          {busy ? "Creating…" : "Create API token"}
        </button>
      </form>

      <div>
        <h3>Active and revoked tokens</h3>
        {!tokens.length ? (
          <p className="gateway-empty">No company API tokens created yet.</p>
        ) : (
          <div className="token-list">
            {tokens.map((t) => (
              <article className="token-card" key={t.id}>
                <div className="token-card-head">
                  <strong>{t.name}</strong>
                  <code>{t.keyPrefix}…</code>
                  <span
                    className={`status-pill ${
                      t.state === "active" ? "is-active" : "is-revoked"
                    }`}
                  >
                    {t.state}
                  </span>
                </div>
                <div className="token-meta">
                  <span>
                    {t.expiresAt ? `Expires ${date(t.expiresAt)}` : "Permanent"}
                  </span>
                  <span>Max {money(t.maxTransferCents)}</span>
                  <span>Daily {money(t.dailyBudgetCents)}</span>
                  {t.lastUsedAt && <span>Last used {date(t.lastUsedAt)}</span>}
                </div>
                <div className="token-scope-list">
                  {t.scopes.map((s) => (
                    <span className="token-scope-chip" key={s}>
                      {s}
                    </span>
                  ))}
                </div>
                {t.state === "active" && (
                  <div className="token-actions">
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busy}
                      onClick={() => void action(t.id, "rotate")}
                    >
                      <RefreshCw size={14} />
                      Rotate token
                    </button>
                    <button
                      type="button"
                      className="btn-danger"
                      disabled={busy}
                      onClick={() => void action(t.id, "revoke")}
                    >
                      <ShieldOff size={14} />
                      Revoke immediately
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
