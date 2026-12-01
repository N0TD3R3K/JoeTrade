import {
  newYorkMarketParts,
  isScheduledMarketTick,
  nextBelowOneCloseCount,
  quoteForPrice,
  shouldDelistStock,
} from "@joese/market-rules";
import type { Env } from "./env";
import {marketModel} from "../../exchange-api/src/lib/market-model";
import {runMinuteMarket,marketBindingsReady} from "../../exchange-api/src/lib/minute-market";
import {syncPublicAdmissions,reopenPrimaryOrders} from "../../exchange-api/src/lib/public-admissions";
import type {Env as ApiEnv} from "../../exchange-api/src/env";
import { demandPressureForAsset } from "./demand-pressure";
import { delistingReleaseStatements } from "./delisting";
import { beginTick, failTick } from "./exchange-lock";
import { loanInterestStatements } from "./loan-interest";
import { newsImpactForAsset } from "./news-impact";
import {
  calculateNextPrice,
  deterministicMarketMood,
  ordinaryReturn,
} from "./price-engine";

interface AssetRow extends Record<string, unknown> {
  id: string;
  ticker: string;
  asset_type: "stock" | "crypto";
  current_price_cents: number;
  open_price_cents: number;
  high_price_cents: number;
  low_price_cents: number;
  ordinary_drift: number;
  volatility: number;
  hourly_cap: number;
  daily_cap: number;
  below_one_close_count: number;
  tick_hour_key: string | null;
  tick_hour_open_cents: number | null;
  market_session_date: string | null;
}

export interface TickOutcome {
  status: "complete" | "ignored" | "duplicate";
  tickKey: string;
  assetCount: number;
}

export async function runScheduledTick(
  env: Env,
  scheduledAt: Date,
  force = false,
): Promise<TickOutcome|Awaited<ReturnType<typeof runMinuteMarket>>|{status:"admission_sync";published:number;tickKey:string}> {
  const model=await marketModel(env);
  if(model!=="legacy") {
    const api=env as ApiEnv;
    const ready=marketBindingsReady(env);
    await env.DB.prepare("INSERT INTO market_engine_health(singleton,heartbeat_at,bindings_ready,error) VALUES(1,unixepoch(),?,NULL) ON CONFLICT(singleton) DO UPDATE SET heartbeat_at=excluded.heartbeat_at,bindings_ready=excluded.bindings_ready,error=NULL").bind(ready?1:0).run();
    if(!ready)throw new Error("Configure the market engine's Banking service credentials before versioned settlement.");
    try{
      const pending=await env.DB.prepare("SELECT 1 FROM market_batches_v101 WHERE state IN ('planning','settling') LIMIT 1").first();
      if(!pending&&model==="v101"&&isScheduledMarketTick(scheduledAt)){
        const published=await syncPublicAdmissions(api);
        // Publication is its own bounded financial unit. Leave matching for the
        // next invocation instead of exhausting the shared database-call budget.
        if(published)return {status:"admission_sync",published,tickKey:scheduledAt.toISOString()};
        await reopenPrimaryOrders(api,scheduledAt);
      }
      return await runMinuteMarket(api,scheduledAt);
    }catch(error){await env.DB.prepare("UPDATE market_engine_health SET error=? WHERE singleton=1").bind(error instanceof Error?error.message.slice(0,400):"Tick recovery pending").run();throw error;}
  }
  // Legacy installations can advertise configured bindings before cutover.
  try{await env.DB.prepare("INSERT INTO market_engine_health(singleton,heartbeat_at,bindings_ready,error) VALUES(1,unixepoch(),?,NULL) ON CONFLICT(singleton) DO UPDATE SET heartbeat_at=excluded.heartbeat_at,bindings_ready=excluded.bindings_ready").bind(marketBindingsReady(env)?1:0).run();}catch(error){if(!/no such table.*market_engine_health/i.test(String(error)))throw error;}
  const parts = newYorkMarketParts(scheduledAt);
  const hourKey = `${parts.dateKey}T${String(parts.hour).padStart(2, "0")}`;
  const tickKey = `${hourKey}:${String(parts.minute).padStart(2,"0")}:00[America/New_York]`;
  if (!force && !isScheduledMarketTick(scheduledAt)) {
    return { status: "ignored", tickKey, assetCount: 0 };
  }
  const marketHour =
    force && !isScheduledMarketTick(scheduledAt) ? 14 : parts.hour;
  const closing = marketHour === 22 && parts.minute === 0;
  const mood = deterministicMarketMood(tickKey);
  const proposedTickId = `tick_${crypto.randomUUID().replaceAll("-", "")}`;
  if (env.BANKING_MODE === "connected")
    await env.DB.prepare(
      "DELETE FROM financial_mutex WHERE substr(operation_id,1,10)!='tick_v101_' AND operation_id IN (SELECT id FROM market_ticks WHERE status IN ('complete','failed') OR started_at < datetime('now','-10 minutes'))",
    ).run();
  const tickId = await beginTick(
    env.DB,
    proposedTickId,
    tickKey,
    parts.dateKey,
    marketHour,
    mood,
  );
  if (!tickId) {
    return { status: "duplicate", tickKey, assetCount: 0 };
  }

  let locked = false;
  try {
    if (env.BANKING_MODE === "connected") {
      await env.DB.prepare(
        "INSERT INTO financial_mutex(id,operation_id) VALUES('market',?)",
      )
        .bind(tickId)
        .run();
      locked = true;
    }
    await env.DB.prepare(
      `UPDATE news_events
          SET status = 'published', published_at = COALESCE(published_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP
        WHERE status = 'scheduled' AND unixepoch(publish_at) <= unixepoch(?)`,
    )
      .bind(scheduledAt.toISOString())
      .run();

    const assets = await env.DB.prepare(
      "SELECT * FROM assets WHERE active = 1 ORDER BY ticker",
    ).all<AssetRow>();
    const explanations: Record<string, unknown> = {};
    const tickStatements: D1PreparedStatement[] = [];

    for (const asset of assets.results) {
      const currentPrice = Number(asset.current_price_cents);
      const opening = asset.market_session_date !== parts.dateKey;
      const openingPrice = opening ? currentPrice : Number(asset.open_price_cents);
      const hourOpening = asset.tick_hour_key !== hourKey ? currentPrice : Number(asset.tick_hour_open_cents ?? currentPrice);
      const news = await newsImpactForAsset(env.DB, asset.ticker, scheduledAt);
      const demand = await demandPressureForAsset(
        env.DB,
        asset.id,
        asset.asset_type,
        scheduledAt,
      );
      const base = ordinaryReturn(
        tickKey,
        asset.ticker,
        Number(asset.ordinary_drift),
        Number(asset.volatility),
      );
      const result = calculateNextPrice({
        currentPriceCents: currentPrice,
        openingPriceCents: openingPrice,
        ordinaryReturn: base,
        marketMood: mood,
        newsImpact: news.total,
        demandPressure: demand.pressure,
        hourlyCap: Number(asset.hourly_cap),
        hourOpeningPriceCents: hourOpening,
        dailyCap: Number(asset.daily_cap),
      });
      let belowCount = Number(asset.below_one_close_count);
      let delisted = false;
      let finalPrice = result.nextPriceCents;
      if (closing && asset.asset_type === "stock") {
        belowCount = nextBelowOneCloseCount(belowCount, result.nextPriceCents);
        delisted = shouldDelistStock(belowCount);
        if (delisted) finalPrice = 0;
      }
      if (delisted) {
        tickStatements.push(
          ...(await delistingReleaseStatements(
            env.DB,
            { id: asset.id, type: asset.asset_type },
            env.BANKING_MODE === "connected",
          )),
        );
      }
      const high = Math.max(Number(asset.high_price_cents), finalPrice);
      const low =
        opening
          ? Math.min(currentPrice,finalPrice)
          : Math.min(Number(asset.low_price_cents), finalPrice);
      tickStatements.push(
        env.DB.prepare(
          `UPDATE assets SET
             current_price_cents = ?,
             open_price_cents = CASE WHEN ? = 1 THEN ? ELSE open_price_cents END,
             high_price_cents = CASE WHEN ? = 1 THEN ? ELSE ? END,
             low_price_cents = CASE WHEN ? = 1 THEN ? ELSE ? END,
             close_price_cents = CASE WHEN ? = 1 THEN ? ELSE close_price_cents END,
             previous_close_cents = CASE WHEN ? = 1 THEN close_price_cents ELSE previous_close_cents END,
             below_one_close_count = ?, active = ?, tick_hour_key=?, tick_hour_open_cents=?, market_session_date=?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
        ).bind(
          finalPrice,
          opening ? 1 : 0,
          currentPrice,
          opening ? 1 : 0,
          Math.max(currentPrice,finalPrice),
          high,
          opening ? 1 : 0,
          Math.min(currentPrice,finalPrice),
          low,
          closing ? 1 : 0,
          finalPrice,
          opening ? 1 : 0,
          belowCount,
          delisted ? 0 : 1,
          hourKey, hourOpening, parts.dateKey,
          asset.id,
        ),
        env.DB.prepare(
          "INSERT INTO price_points (id, asset_id, price_cents, recorded_at, tick_id) VALUES (?, ?, ?, ?, ?)",
        ).bind(
          `price_${crypto.randomUUID().replaceAll("-", "")}`,
          asset.id,
          finalPrice,
          scheduledAt.toISOString(),
          tickId,
        ),
        env.DB.prepare(
          `UPDATE orders SET limit_price_cents = ?, updated_at = CURRENT_TIMESTAMP
            WHERE user_id = 'usr-joese-issuer' AND asset_id = ? AND side = 'sell'
              AND status IN ('open', 'partially_filled')`,
        ).bind(quoteForPrice(Math.max(1, finalPrice)).askCents, asset.id),
      );
      explanations[asset.ticker] = {
        priorPriceCents: currentPrice,
        nextPriceCents: finalPrice,
        ordinaryReturn: base,
        marketMood: mood,
        newsImpact: news,
        demand,
        hourlyClamped: result.hourlyClamped,
        dailyClamped: result.dailyClamped,
        delisted,
      };
    }
    if (closing && env.BANKING_MODE !== "connected") {
      const loanInterest = await loanInterestStatements(env.DB, parts.dateKey);
      tickStatements.push(...loanInterest.statements);
      explanations.joeBank = {
        interestAccruals: loanInterest.loanCount,
        totalInterestCents: loanInterest.totalInterestCents,
      };
    }
    tickStatements.push(
      env.DB.prepare(
        "UPDATE rate_market_event_links SET consumed_tick_id=? WHERE consumed_tick_id IS NULL AND news_event_id IN (SELECT id FROM news_events WHERE status='published' AND unixepoch(published_at)<=unixepoch(?))",
      ).bind(tickId, scheduledAt.toISOString()),
    );
    tickStatements.push(
      env.DB.prepare(
        "UPDATE market_ticks SET status = 'complete', explanation_json = ?, completed_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'running'",
      ).bind(
        JSON.stringify({ tickKey, marketHour, assets: explanations }),
        tickId,
      ),
    );
    await env.DB.batch(tickStatements);
    return { status: "complete", tickKey, assetCount: assets.results.length };
  } catch (error) {
    await failTick(env.DB, tickId, error);
    throw error;
  } finally {
    if (locked)
      await env.DB.prepare("DELETE FROM financial_mutex WHERE operation_id=?")
        .bind(tickId)
        .run();
  }
}
