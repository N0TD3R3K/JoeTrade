import { clamp } from "@joese/market-rules";

export async function demandPressureForAsset(
  db: D1Database,
  assetId: string,
  assetType: "stock" | "crypto",
  scheduledAt: Date,
): Promise<{ pressure: number; buyQuantity: number; sellQuantity: number }> {
  const row = await db.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN b.rowid>s.rowid THEN t.quantity ELSE 0 END), 0) AS buy_quantity,
       COALESCE(SUM(CASE WHEN b.rowid<s.rowid THEN t.quantity ELSE 0 END), 0) AS sell_quantity
     FROM trades t JOIN orders b ON b.id=t.buy_order_id JOIN orders s ON s.id=t.sell_order_id
     WHERE t.asset_id = ? AND t.buyer_id!=t.seller_id
       AND unixepoch(t.executed_at) >= unixepoch(?) - 3720
       AND unixepoch(t.executed_at) < unixepoch(?) - 120`,
  ).bind(assetId, scheduledAt.toISOString(), scheduledAt.toISOString()).first<Record<string, unknown>>();
  const buyQuantity = Number(row?.buy_quantity ?? 0);
  const sellQuantity = Number(row?.sell_quantity ?? 0);
  const total = buyQuantity + sellQuantity;
  const normalized = total > 0 ? (buyQuantity - sellQuantity) / total : 0;
  const cap = assetType === "crypto" ? 0.08 : 0.03;
  return { pressure: clamp(normalized * cap, -cap, cap), buyQuantity, sellQuantity };
}

