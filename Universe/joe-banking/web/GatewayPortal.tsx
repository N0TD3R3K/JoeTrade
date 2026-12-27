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
      setError(e instanceof Error ? e.message : "Could not load billing agreements.");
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
    <section className="stack">
      <div className="card">
        <h2>Subscriptions &amp; Automated Billing</h2>
        <p>Manage recurring subscriptions and merchant authorizations connected to your JoeBank accounts.</p>
        {error && <p role="alert" style={{ color: "#b91c1c" }}>{error}</p>}
      </div>

      <div className="card">
        <h3>Active Subscriptions</h3>
        {subscriptions.length === 0 ? (
          <p>No gateway subscriptions yet.</p>
        ) : (
          <ul>
            {subscriptions.map((sub) => (
              <li key={sub.id} style={{ marginBottom: 12 }}>
                <strong>{sub.title}</strong> ({sub.subscriptionNumber}) — {money(sub.amountCents)} / {sub.intervalDays}d · Status: <strong>{sub.status}</strong>
                {sub.nextChargeAt ? ` · Next charge: ${date(sub.nextChargeAt)}` : ""}
                {sub.status !== "cancelled" && (
                  <button
                    type="button"
                    disabled={busy === sub.id}
                    onClick={() => act(`/gateway/subscriptions/${encodeURIComponent(sub.id)}/cancel`, sub.id)}
                    style={{ marginLeft: 10 }}
                  >
                    Cancel
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card">
        <h3>Merchant Billing Mandates</h3>
        {mandates.length === 0 ? (
          <p>No active billing authorizations yet.</p>
        ) : (
          <ul>
            {mandates.map((m) => (
              <li key={m.id} style={{ marginBottom: 12 }}>
                <strong>{m.termsSummary}</strong> ({m.mandateNumber}) · Funding: {m.fundingAccountNumber ?? "—"} · Max: {money(m.maxChargeCents)} · Status: <strong>{m.status}</strong>
                {m.status === "active" && (
                  <button type="button" disabled={busy === m.id} onClick={() => act(`/gateway/mandates/${encodeURIComponent(m.id)}/pause`, m.id)} style={{ marginLeft: 10 }}>
                    Pause
                  </button>
                )}
                {m.status === "paused" && (
                  <button type="button" disabled={busy === m.id} onClick={() => act(`/gateway/mandates/${encodeURIComponent(m.id)}/resume`, m.id)} style={{ marginLeft: 10 }}>
                    Resume
                  </button>
                )}
                {m.status !== "revoked" && (
                  <button type="button" disabled={busy === m.id} onClick={() => act(`/gateway/mandates/${encodeURIComponent(m.id)}/revoke`, m.id)} style={{ marginLeft: 8 }}>
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
