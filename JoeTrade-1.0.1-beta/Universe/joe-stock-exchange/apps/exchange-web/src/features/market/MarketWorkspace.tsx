import type { Asset, MarketComment, NewsEvent, PricePoint, UserPreferences, MarketHistory } from "@joese/contracts";
import { formatJoellars, formatPercent, formatMarketTime } from "@joese/ui";
import { ArrowDownRight, ArrowUpRight, Building2, Clock3, ExternalLink, Info, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { parseLimitPriceCents } from "../../../../../../shared/releases/market-v101";
import { NewsAndComments } from "../joe-wire/NewsAndComments";
import {TradeCandles} from "./TradeCandles";
import { PriceChart } from "./PriceChart";

interface Props {
  asset: Asset;
  points: PricePoint[];
  news: NewsEvent[];
  comments: MarketComment[];
  preferences: UserPreferences;
  marketStatus: "open" | "locked" | "closed";
  onComment: (body: string) => Promise<void>;
  onOrder: (side: "buy" | "sell", quantity: number, limitPriceCents:number) => Promise<string>;
}

export function MarketWorkspace({ asset, points, news, comments, preferences, marketStatus, onComment, onOrder }: Props) {
  const [range, setRange] = useState<MarketHistory["range"]>("1D");
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [quantity, setQuantity] = useState(asset.type === "stock" ? "1" : "1.00");
  const [limitPrice,setLimitPrice]=useState((asset.currentPriceCents/100).toFixed(2));
  const [orderState, setOrderState] = useState<string | null>(null);
  useEffect(()=>{setLimitPrice((asset.currentPriceCents/100).toFixed(2));setOrderState(null);},[asset.id]);
  let limitValue:number|null=null;
  try {
    const value=Math.round(Number(quantity)*parseLimitPriceCents(limitPrice));
    if(Number(quantity)>0&&Number.isSafeInteger(value))limitValue=value;
  }catch { /* A partly entered price has no valid estimate yet. */ }
  const positive = asset.percentChange >= 0;
  const trendColor = positive ? preferences.growthColor : preferences.fallColor;
  const submitOrder = async () => {
    const parsed = Number(quantity);
    if (!Number.isFinite(parsed) || parsed <= 0) {setOrderState("Enter a positive quantity.");return;}
    setOrderState("Submitting…");
    try {
      setOrderState(await onOrder(side, parsed, parseLimitPriceCents(limitPrice)));
    } catch (error) {
      setOrderState(error instanceof Error ? error.message : "Order failed");
    }
  };

  const stats = [
    ["Open", asset.openPriceCents],
    ["High today", asset.highPriceCents],
    ["Low today", asset.lowPriceCents],
    ["Close", asset.closePriceCents],
    ["Previous close", asset.previousCloseCents],
  ] as const;

  return (
    <main className="market-workspace">
      <section className="market-hero">
        <div className="company-title-row">
          <div className="company-mark">{asset.ticker.slice(0, 2)}</div>
          <div className="company-heading">
            <div className="ticker-line"><span>{asset.ticker}</span><span className={`market-pill ${asset.active ? "open" : "closed"}`}>{asset.active ? "TRADING" : "DELISTED"}</span></div>
            <h1>{asset.name}</h1>
          </div>
          <div className="price-heading">
            <strong>{formatJoellars(asset.currentPriceCents)}</strong>{asset.priceModel==="trade"&&<small>{asset.lastTradePriceCents==null?"Reference · no settled trade yet":"Last settled trade"}</small>}
            <span style={{ color: trendColor }}>{positive ? <ArrowUpRight size={17} /> : <ArrowDownRight size={17} />}{formatPercent(asset.percentChange)} today</span>
          </div>
        </div>
        <div className="market-stat-strip">
          {stats.map(([label, value]) => <div key={label}><span>{label}</span><strong>{formatJoellars(value)}</strong></div>)}
          <div><span>Last update</span><strong><Clock3 size={14} /> {formatMarketTime(asset.updatedAt)}</strong></div>
        </div>
      </section>

      {asset.priceModel==="trade"&&<div className="market-stat-strip"><div><span>Best bid</span><strong>{asset.bestBidCents==null?"—":formatJoellars(asset.bestBidCents)}</strong></div><div><span>Best ask</span><strong>{asset.bestAskCents==null?"—":formatJoellars(asset.bestAskCents)}</strong></div><div><span title="An estimate based on order depth and news. It is not a trade or a guaranteed price.">Indicative estimate (?)</span><strong>{asset.indicativePriceCents==null?"—":formatJoellars(asset.indicativePriceCents)}</strong></div><div><span>Session rule</span><strong>{asset.dailyHalt?"Halted until next session":asset.type==="stock"?(asset.firstPublicSession?"±20% from previous close; first session exempt":"±20%; first public session exempt"):"No stock daily band"}</strong></div></div>}
      <section className="chart-card">
        <div className="chart-toolbar">
          <div><span className="eyebrow">PRICE FLUCTUATION</span><h2>{range === "1D" ? "Today's movement" : `${range} performance`}</h2></div>
          <div className="segmented">{["1D", "1W", "1M", "ALL"].map((value) => <button key={value} className={range === value ? "active" : ""} onClick={() => setRange(value as MarketHistory["range"])}>{value}</button>)}</div>
        </div>
        {asset.priceModel==="trade"?<TradeCandles ticker={asset.ticker} range={range} revision={asset.quoteAsOf??asset.updatedAt} growthColor={preferences.growthColor} fallColor={preferences.fallColor}/>:<><PriceChart points={points} positive={positive} growthColor={preferences.growthColor} fallColor={preferences.fallColor} /><p className="chart-note">Legacy quote history. Settled-trade candles become available after the reviewed market cutover.</p></>}
        <div className="chart-note"><Info size={15} /> Orders are matched each minute during the 2–10 PM New York session. The printed price changes only after a real settled trade. An indicative estimate is separate and does not guarantee a fill.</div>
      </section>

      <section className="trade-and-about">
        <article className="company-card">
          <div className="section-heading"><div><span className="eyebrow">COMPANY PROFILE</span><h2>About {asset.name}</h2></div><Building2 size={20} /></div>
          <p className="company-lede">{asset.description}</p>
          <p>{asset.companyDetails.overview}</p>
          <dl className="company-facts">
            <div><dt>Developer</dt><dd>{asset.companyDetails.developer ?? "Joe Team"}</dd></div>
            <div><dt>Founded</dt><dd>{asset.companyDetails.founded ?? "Joe Era"}</dd></div>
            <div><dt>Headquarters</dt><dd>{asset.companyDetails.headquarters ?? "Joe Universe"}</dd></div>
            <div><dt>Type</dt><dd>{asset.type === "stock" ? "Fictional equity" : "Fictional crypto-asset"}</dd></div>
          </dl>
          {asset.companyDetails.focus && <div className="focus-tags">{asset.companyDetails.focus.map((focus) => <span key={focus}>{focus}</span>)}</div>}
          {asset.companyDetails.projectUrl && <a className="project-link" href={asset.companyDetails.projectUrl} target="_blank" rel="noreferrer">View project <ExternalLink size={14} /></a>}
          <div className="fictional-notice"><ShieldCheck size={18} /><span><strong>Simulation listing</strong>This listing is fictional and carries no real-world ownership or cash value.</span></div>
        </article>

        <aside className="trade-ticket">
          <span className="eyebrow">ORDER TICKET</span>
          <div className="trade-side"><button className={side === "buy" ? "buy active" : ""} onClick={() => setSide("buy")}>Buy</button><button className={side === "sell" ? "sell active" : ""} onClick={() => setSide("sell")}>Sell</button></div>
          <label><span>Quantity</span><input value={quantity} onChange={(event) => setQuantity(event.target.value)} inputMode="decimal" /></label>
          <label><span>{side === "buy" ? "Maximum buy price per share (J$)" : "Minimum sell price per share (J$)"}</span><input value={limitPrice} onChange={e=>setLimitPrice(e.target.value)} inputMode="decimal" /></label>
          <div className="order-estimate"><span>Limit value before fees</span><strong>{limitValue===null?"—":formatJoellars(limitValue)}</strong></div>
          <button className={`primary-action ${side}`} onClick={submitOrder} disabled={marketStatus !== "open" || !asset.active || Boolean(asset.dailyHalt)}>{asset.dailyHalt ? "Daily limit reached" : marketStatus === "locked" ? "Market updating" : marketStatus === "closed" ? "Market closed" : side === "buy" ? "Open buy order" : "Open sell order"}</button>
          {orderState && <div className="order-state">{orderState}</div>}
          <p>After cutover, a funded order becomes eligible at the next minute boundary and matches only with an eligible funded opposite order. DAY orders are canceled at session close or a daily halt. Your price limit is before the separately charged fee. A displayed price does not guarantee a fill.</p>
        </aside>
      </section>

      <NewsAndComments ticker={asset.ticker} news={news} comments={comments} onComment={onComment} />
    </main>
  );
}

