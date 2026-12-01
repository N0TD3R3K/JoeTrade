import { RELEASE_VERSION } from "../../../shared/releases/v101";

const nativeSecurity = [{ bankingSession: [] }];
const contactId = { in: "path", name: "id", required: true, schema: { type: "integer", minimum: 1 } };
const contactCsrf = { in: "header", name: "X-CSRF-Token", required: true, schema: { type: "string" } };
const contactMutation = (summary: string) => ({
  summary, security: nativeSecurity, parameters: [contactCsrf],
  description: "Native Banking session, exact Banking Origin and CSRF token required. Private address-book changes never move funds or authorize payment. No delegated app access.",
  responses: { 200: { description: "JSON data envelope" }, 400: { description: "Invalid fields" }, 401: { description: "Sign in required" }, 403: { description: "Origin or CSRF rejected" }, 404: { description: "Saved recipient not found for this member" }, 409: { description: "Unavailable recipient or saved-recipient limit" }, 429: { description: "Too many changes" }, 503: { description: "Apply Banking migration 0011 before enabling contacts" } },
});
const read = (summary: string) => ({
  summary,
  responses: {
    200: { description: "JSON data envelope" },
    401: { description: "Sign in required" },
    403: { description: "Scoped permission required" },
  },
});
const write = (summary: string) => ({
  ...read(summary),
  parameters: [
    {
      in: "header",
      name: "Idempotency-Key",
      required: true,
      schema: { type: "string", minLength: 8, maxLength: 128 },
    },
    {
      in: "header",
      name: "X-CSRF-Token",
      required: true,
      schema: { type: "string" },
    },
  ],
  requestBody: {
    required: true,
    content: {
      "application/json": {
        schema: {
          type: "object",
          required: ["action", "input"],
          properties: { action: { type: "string" }, input: { type: "object" } },
        },
      },
    },
  },
});
export const bankingEconomyOpenApi = {
  openapi: "3.1.0",
  info: {
    title: "Joe Banking economy API",
    version: RELEASE_VERSION,
    description:
      "Fictional nonredeemable J$ only. Versioned approved terms and explicit member consent are required.",
  },
  externalDocs:{description:"Scoped server integration API v2",url:"https://bank.joe-univer.se/v2/openapi.json"},
  paths: {
    "/capabilities": { get: {
      summary: "Installed capabilities and actual program activation state; migrations do not activate policy",
      responses: { 200: { description: "JSON data envelope with targetVersion, stage and explicit capability flags; contacts reflects migration availability" } },
    } },
    "/contacts": {
      get: { ...read("Own saved recipients, with current names, handles and availability; 50 per page"), security: nativeSecurity,
        parameters: [{ in: "query", name: "before", required: false, schema: { type: "string", pattern: "^[1-9][0-9]{0,14}$" } }],
        responses: { 200: { description: "Private saved-recipient page", content: { "application/json": { schema: { type: "object", required: ["data"], properties: { data: { type: "object", required: ["items", "nextCursor"], properties: { items: { type: "array", maxItems: 50, items: { $ref: "#/components/schemas/SavedRecipient" } }, nextCursor: { type: ["string", "null"] } } } } } } } }, 401: { description: "Sign in required" }, 503: { description: "Migration 0011 required" } },
      },
      post: { ...contactMutation("Save an active member, company or bank recipient; duplicate identity returns the existing contact"),
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["recipientType", "recipientId"], properties: { recipientType: { enum: ["member", "company", "bank"] }, recipientId: { type: "string", minLength: 1, maxLength: 128, description: "Stable member ID, or decimal receiving-directory ID for a company/bank; never a nickname" }, nickname: { type: "string", maxLength: 80 } } } } } },
        responses: { ...contactMutation("").responses, 201: { description: "Saved; data contains id and saved=true. At most 500 contacts per member." } },
      },
    },
    "/contacts/{id}": {
      patch: { ...contactMutation("Change only your private nickname; recipient identity cannot be changed"), parameters: [contactId, contactCsrf],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", additionalProperties: false, properties: { nickname: { type: "string", maxLength: 80, default: "" } } } } } },
      },
      delete: { ...contactMutation("Remove your saved recipient without affecting previous payments"), parameters: [contactId, contactCsrf] },
    },
    "/delegation-scopes": {get:{summary:"Public JoeAuth target scopes; delegation requires member consent",responses:{200:{description:"Banking target and supported scope definitions"}}}},
    "/delegated/balance": {get:read("JoeAuth delegated bank:balance:read; own active linked member only; live grant introspection")},
    "/delegated/receipts": {get:read("JoeAuth delegated bank:receipts:read; own receiving-account receipts only")},
    "/delegated/receivers": {get:{...read("JoeAuth delegated bank:payments:request; public receiving-account lookup"),parameters:[{in:"query",name:"query",required:true,schema:{type:"string"}}]}},
    "/delegated/payment-requests": {post:{summary:"Prepare fixed, idempotent checkout using delegated bank:payments:request; cannot debit cash",parameters:[{in:"header",name:"Idempotency-Key",required:true,schema:{type:"string",minLength:8}}],requestBody:{required:true,content:{"application/json":{schema:{type:"object",required:["receivingId","amountCents","description"],properties:{receivingId:{type:"integer"},amountCents:{type:"integer",minimum:1},description:{type:"string"},reference:{type:"string"}}}}}},responses:{201:{description:"Bank-hosted checkoutUrl; intended member must sign in and confirm"},401:{description:"Invalid/revoked delegated authorization"},403:{description:"Missing scope or membership"}}}},
    "/delegated/payment-requests/{id}": {get:{...read("Original source app and member only; payment request status, not confirmation authority"),parameters:[{in:"path",name:"id",required:true,schema:{type:"string"}}]}},
    "/payment-links/{id}": {
      get: { summary: "Public fixed-price company payment details; never debits cash", parameters: [{in:"path",name:"id",required:true,schema:{type:"string",pattern:"^[a-f0-9]{32}$"}}], responses: {200:{description:"Public company, receiving number, service terms, price and expiry"},404:{description:"Expired, disabled or unavailable payment link"}} },
    },
    "/economy/company-workspace": {get:read("Own authorized private and listed-company reports; verified private accounts survive a JoeSE outage")},
    "/economy/receiving/lookup": {get:{...read("Public business receiving details only; requires a Banking session"),parameters:[{in:"query",name:"query",required:true,schema:{type:"string",minLength:2,maxLength:180},description:"Company name, @handle, JBC company or JBB bank receiving number"}]}},
    "/economy/receiving/me": {get:read("Only the signed-in member's company/bank receipts and the bank receiving number")},
    "/economy/receiving/companies/{id}": {get:{...read("Company managers only: receiving number, links and original-payer receipts"),parameters:[{in:"path",name:"id",required:true,schema:{type:"string"}}]}},
    "/economy/receiving/bank-incoming": {get:read("Bank operators only: manual bank receipts, protected amount and review notes")},
    "/economy/receiving/preview": {post:{...read("Preview exact recipient, amount, terms, notice and payer-bound hash; session, exact origin and CSRF required; no money moves"),requestBody:{required:true,content:{"application/json":{schema:{type:"object",properties:{receivingId:{type:"integer",minimum:1},amountCents:{type:"integer",minimum:1},description:{type:"string",maxLength:500},reference:{type:"string",maxLength:180},linkId:{type:"string"},kind:{enum:["service","owner_funding","bank_manual"]}}}}}}}},
    "/economy/me": {
      get: read(
        "Own banking offers, agreements, subscriptions and tax statements",
      ),
    },
    "/economy/plans/{id}": {
      get: {
        ...read("Exact immutable checkout terms"),
        parameters: [
          {
            in: "path",
            name: "id",
            required: true,
            schema: { type: "string" },
          },
        ],
      },
    },
    "/economy/commands": {
      post: write(
        "Execute a scoped member/company/console economy command; internal commands are unavailable",
      ),
    },
    "/economy/console": { get: read("Banking operator treasury dashboard") },
    "/rates/current": { get: read("Approved current weekly Joe Rate") },
    "/rates/history": {
      get: read("Applied rate history with actual effective times"),
    },
  },
  components: {
    securitySchemes: { bankingSession: { type: "apiKey", in: "cookie", name: "__Host-joebank_session", description: "Use the native Banking sign-in session. Local HTTP uses joebank_session." } },
    schemas: { SavedRecipient: { type: "object", required: ["id", "recipientType", "recipientId", "nickname", "name", "handle", "accountNumber", "active"], properties: {
      id: { type: "integer", minimum: 1 }, recipientType: { enum: ["member", "company", "bank"] }, recipientId: { type: "string" }, nickname: { type: "string", maxLength: 80 }, name: { type: "string" }, handle: { type: ["string", "null"] }, accountNumber: { type: ["string", "null"] }, active: { type: "boolean" },
    } } },
  },
};
