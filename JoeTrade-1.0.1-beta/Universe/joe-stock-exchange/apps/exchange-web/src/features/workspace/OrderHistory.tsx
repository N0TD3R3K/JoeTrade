import { useEffect, useState } from "react";
import { centralRequest } from "../../../../shared/central-client";
import { money } from "../../../../shared/economy-client";
type Order = { id: string; ticker: string; side: string; quantity: number; remaining_quantity: number; filled_quantity: number; reserved_cash_cents: number; limit_price_cents: number; status: string; created_at: string };
export function OrderHistory({ onChanged }: { onChanged: () => Promise<void> }) {
  const [orders, setOrders] = useState<Order[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(""), [loading, setLoading] = useState(true);
  const load = async () => { try { setOrders(await centralRequest("member", "/orders")); setError(""); } catch (e) { setError((e as Error).message); } finally { setLoading(false); } };
  useEffect(() => { void load(); }, []);
  const cancel = async (id: string) => {
    setBusy(id); try { await centralRequest("member", `/orders/${id}/cancel`, { method: "POST", body: "{}" }); await Promise.all([load(), onChanged()]); } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  };
  return <section className="workspace-card">
    <div className="workspace-heading"><h2>Orders & history</h2><p>Cancel the unfilled part of an order to release its reserved cash or shares. Completed fills remain final.</p></div>
    {error && <p className="economy-alert" role="alert">{error}</p>}
    <button onClick={() => void load()} disabled={Boolean(busy)}>Refresh orders</button>
    {loading ? <p>Loading orders…</p> : !orders.length ? <p>No orders yet.</p> : <div className="economy-table-wrap" role="region" aria-label="Your order history" tabIndex={0}><table className="economy-table"><thead><tr><th>Listing</th><th>Order</th><th>Filled / total</th><th>Limit</th><th>Reserved cash</th><th>Status</th><th>Action</th></tr></thead><tbody>
      {orders.map((o) => <tr key={o.id}><td>{o.ticker}</td><td>{o.side}</td><td>{o.filled_quantity} / {o.quantity}</td><td>{money(o.limit_price_cents)}</td><td>{money(o.reserved_cash_cents)}</td><td>{o.status.replaceAll("_", " ")}</td><td>{["open", "partially_filled"].includes(o.status) && <button disabled={Boolean(busy)} onClick={() => void cancel(o.id)}>{busy === o.id ? "Canceling…" : "Cancel unfilled"}</button>}</td></tr>)}
    </tbody></table></div>}
  </section>;
}
