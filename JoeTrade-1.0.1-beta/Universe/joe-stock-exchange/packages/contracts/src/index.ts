export type AssetType = "stock" | "crypto";
export type HoldingKind = "shareholding" | "stock" | "crypto";
export type Direction = "bullish" | "bearish" | "mixed" | "uncertain";
export type Severity = "mild" | "moderate" | "major";

export interface CompanyDetails {
  overview: string;
  developer?: string;
  founded?: string;
  headquarters?: string;
  projectUrl?: string;
  focus?: string[];
}

export interface Asset {
  id: string;
  ticker: string;
  name: string;
  type: AssetType;
  description: string;
  companyDetails: CompanyDetails;
  currentPriceCents: number;
  openPriceCents: number;
  highPriceCents: number;
  lowPriceCents: number;
  closePriceCents: number;
  previousCloseCents: number;
  percentChange: number;
  active: boolean;
  updatedAt: string;
  priceModel?:"legacy_quote"|"trade";
  lastTradePriceCents?:number|null;
  referencePriceCents?:number|null;
  lastTradeAt?:number|null;
  firstPublicSession?:string|null;
  bestBidCents?:number|null;
  bestAskCents?:number|null;
  indicativePriceCents?:number|null;
  quoteAsOf?:number|null;
  dailyHalt?:{session:string;direction:string;at:number}|null;
}
export interface MarketCandle {assetId:string;series:"trade"|"indicative"|"legacy_quote";startAt:number;endAt:number;openCents:number|null;highCents:number|null;lowCents:number|null;closeCents:number|null;volumeUnits:number;tradeCount:number;carried:boolean;complete:boolean;revision:number}
export interface MarketHistory {assetId:string;ticker:string;series:"trade";range:"1D"|"1W"|"1M"|"ALL";interval:"minute"|"hour"|"day";asOf:number;revision:number;quantityScale:number;items:MarketCandle[];nextBefore:number|null}

export interface PricePoint {
  assetId: string;
  priceCents: number;
  recordedAt: string;
}

export interface NewsEvent {
  sourceOperationId?: string;
  effectiveAt?: string;
  id: string;
  headline: string;
  article: string;
  category: string;
  direction: Direction;
  severity: Severity;
  affectedTickers: string[];
  publishedAt: string;
  authorName: string;
  status: "draft" | "scheduled" | "published" | "archived";
}

export interface MarketComment {
  id: string;
  assetTicker: string;
  authorName: string;
  body: string;
  createdAt: string;
  status: "visible" | "hidden" | "flagged";
}

export interface UserPreferences {
  growthColor: string;
  fallColor: string;
  compactNumbers: boolean;
}

export interface UserSummary {
  id: string;
  username: string;
  email: string;
  role: "member" | "operator" | "administrator";
  disposableBalanceCents: number;
  frozenAssetValueCents: number;
  assetValueCents: number;
  borrowedCents: number;
  postedBalanceCents?: number;
  heldBalanceCents?: number;
  preferences: UserPreferences;
}

export interface Holding {
  id: string;
  assetId: string;
  ticker: string;
  name: string;
  kind: HoldingKind;
  quantity: number;
  frozenQuantity: number;
  averageCostCents: number;
  currentPriceCents: number;
  marketValueCents: number;
  percentChange: number;
}

export interface PendingTransfer {
  id: string;
  senderName: string;
  receiverName: string;
  amountCents: number;
  message: string;
  status: "pending" | "accepted" | "declined" | "cancelled";
  createdAt: string;
}

export interface ShareOffer {
  id: string;
  sellerName: string;
  buyerName: string;
  ticker: string;
  quantity: number;
  askingPriceCents: number;
  status: "pending" | "accepted" | "declined" | "cancelled";
  createdAt: string;
}

export interface InboxPayload {
  transfers: PendingTransfer[];
  shareOffers: ShareOffer[];
}

export interface MarketSnapshot {
  assets: Asset[];
  priceHistory: Record<string, PricePoint[]>;
  news: NewsEvent[];
  comments: MarketComment[];
  marketStatus: "open" | "locked" | "closed";
  nextTickAt: string;
}

export interface PortfolioSnapshot {
  summary: UserSummary;
  holdings: Holding[];
  inbox: InboxPayload;
}

export type FinancialStatus = "normal" | "bankrupt";
export type LoanStatus =
  "pending" | "active" | "repaid" | "defaulted" | "declined";
export type LoanStage =
  | "awaiting_review"
  | "offered"
  | "active"
  | "repaid"
  | "defaulted"
  | "declined";

export interface JoeBankLoan {
  id: string;
  principalCents: number;
  outstandingCents: number;
  annualRateBps: number;
  rateKind: "fixed" | "variable";
  status: LoanStatus;
  stage: LoanStage;
  requestNote: string;
  decisionNote: string;
  requestedAt: string;
  decidedAt: string | null;
  openedAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface JoeBankSnapshot {
  financialStatus: FinancialStatus;
  canApply: boolean;
  maxLoanCents: number;
  defaultAnnualRateBps: number;
  disclosure: string;
  loans: JoeBankLoan[];
}

export interface ConsoleLoan extends JoeBankLoan {
  userId: string;
  username: string;
  email: string;
  financialStatus: FinancialStatus;
  approvedByName: string | null;
}

export interface ApiError {
  error: {
    code: string;
    message: string;
    requestId?: string;
  };
}

export interface ApiSuccess<T> {
  data: T;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;

// Shared foundation used by both Banking and JoeSE; no runtime money movement.
export * from "../../../../shared/economy";
