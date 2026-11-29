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
    version: "0.4.0-beta.1",
    description:
      "Fictional nonredeemable J$ only. Versioned approved terms and explicit member consent are required.",
  },
  paths: {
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
};
