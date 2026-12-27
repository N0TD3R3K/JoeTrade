import { useCallback, useEffect, useState } from "react";
import { api, date, money } from "./api";

interface MandateItem {
  id: string;
  mandateNumber: string;
  companyId: string;
  fundingAccountNumber: string | null;
  kind: string;
  maxChargeCents: number;
  periodCapCents: number | null;
  termsSummary: string;
  status: string;
  createdAt: number;
}

interface SubscriptionItem {
  id: string;
  subscriptionNumber: string;
  companyId: string;
  title: string;
  amountCents: number;
  intervalDays: number;
  status: string;
  nextChargeAt: number | null;
}

function statusClass(status: string) {
  if (status === "active") return "is-active";
  if (status === "paused" || status === "past_due") return "is-warning";
  if (status === "revoked" || status === "cancelled") return "is-revoked";
  return "";
}

export function GatewayPortal({ csrf }: { csrf: string | null }) {
  const [mandates, setMandates] = useState<MandateItem[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionItem[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    try {
      const [m, s] = await Promise.all([
        api<MandateItem[]>("/gateway/mandates"),
        api<SubscriptionItem[]>("/gateway/subscriptions"),
      ]);
      setMandates(m);
      setSubscriptions(s);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not load billing agreements.",
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (path: string, key: string) => {
    setBusy(key);
    setError("");
    try {
      await api(path, { body: {}, csrf });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed.");
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="gateway-portal">
      <div className="gateway-section">
        <div className="gateway-section-header">
          <h2>Subscriptions &amp; Automated Billing</h2>
          <p>
            Manage recurring subscriptions and merchant authorizations connected
            to your JoeBank accounts.
          </p>
        </div>
        {error && (
          <p role="alert" className="gateway-error">
            {error}
          </p>
        )}
      </div>

      <div className="gateway-section">
        <div className="gateway-section-header">
          <h3>Active Subscriptions</h3>
        </div>
        {subscriptions.length === 0 ? (
          <p className="gateway-empty">No gateway subscriptions yet.</p>
        ) : (
          <div className="gateway-list">
            {subscriptions.map((sub) => (
              <article className="gateway-row" key={sub.id}>
                <div className="gateway-row-main">
                  <div className="gateway-row-title">
                    <span>{sub.title}</span>
                    <code>{sub.subscriptionNumber}</code>
                    <span className={`status-pill ${statusClass(sub.status)}`}>
                      {sub.status.replaceAll("_", " ")}
                    </span>
                  </div>
                  <div className="gateway-row-meta">
                    {money(sub.amountCents)} every {sub.intervalDays} days
                    {sub.nextChargeAt
                      ? ` · Next charge ${date(sub.nextChargeAt)}`
                      : ""}
                  </div>
                </div>
                {sub.status !== "cancelled" && (
                  <div className="gateway-row-actions">
                    <button
                      type="button"
                      className="btn-danger"
                      disabled={busy === sub.id}
                      onClick={() =>
                        act(
                          `/gateway/subscriptions/${encodeURIComponent(sub.id)}/cancel`,
                          sub.id,
                        )
                      }
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </div>

      <div className="gateway-section">
        <div className="gateway-section-header">
          <h3>Merchant Billing Mandates</h3>
        </div>
        {mandates.length === 0 ? (
          <p className="gateway-empty">No active billing authorizations yet.</p>
        ) : (
          <div className="gateway-list">
            {mandates.map((m) => (
              <article className="gateway-row" key={m.id}>
                <div className="gateway-row-main">
                  <div className="gateway-row-title">
                    <span>{m.termsSummary}</span>
                    <code>{m.mandateNumber}</code>
                    <span className={`status-pill ${statusClass(m.status)}`}>
                      {m.status}
                    </span>
                  </div>
                  <div className="gateway-row-meta">
                    Funding: {m.fundingAccountNumber ?? "—"} · Max per charge:{" "}
                    {money(m.maxChargeCents)}
                    {m.periodCapCents
                      ? ` · Period cap: ${money(m.periodCapCents)}`
                      : ""}
                  </div>
                </div>
                <div className="gateway-row-actions">
                  {m.status === "active" && (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busy === m.id}
                      onClick={() =>
                        act(
                          `/gateway/mandates/${encodeURIComponent(m.id)}/pause`,
                          m.id,
                        )
                      }
                    >
                      Pause
                    </button>
                  )}
                  {m.status === "paused" && (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busy === m.id}
                      onClick={() =>
                        act(
                          `/gateway/mandates/${encodeURIComponent(m.id)}/resume`,
                          m.id,
                        )
                      }
                    >
                      Resume
                    </button>
                  )}
                  {m.status !== "revoked" && (
                    <button
                      type="button"
                      className="btn-danger"
                      disabled={busy === m.id}
                      onClick={() =>
                        act(
                          `/gateway/mandates/${encodeURIComponent(m.id)}/revoke`,
                          m.id,
                        )
                      }
                    >
                      Revoke
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
