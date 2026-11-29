import { describe,it,expect,vi } from "vitest";
import stock from "../../apps/exchange-web/src/edge";
import consoleEdge from "../../apps/operations-console/src/edge";
describe("Beta public domain routing",()=>{
 it("forwards Banking's verified ownership connection through stock.joe-univer.se without a fourth API hostname",async()=>{
  const fetch=vi.fn(async(r:Request)=>{expect(new URL(r.url).pathname).toBe("/internal/banking/companies");expect(r.headers.get("authorization")).toBe("Bearer synthetic-server-token");expect(r.headers.get("origin")).toBeNull();return Response.json({data:[]});});
  const assets=vi.fn(async()=>new Response("assets"));
  const response=await stock.fetch(new Request("https://stock.joe-univer.se/internal/banking/companies?customerId=linked-user",{headers:{authorization:"Bearer synthetic-server-token"}}),{EXCHANGE_API:{fetch},ASSETS:{fetch:assets}});
  expect(response.status).toBe(200);expect(fetch).toHaveBeenCalledOnce();expect(assets).not.toHaveBeenCalled();
 });
 it("keeps member and console surfaces explicit on their own same-origin APIs",async()=>{
  for(const [edge,origin,surface]of [[stock,"https://stock.joe-univer.se","member"],[consoleEdge,"https://stock-console.joe-univer.se","console"]] as const){
   const fetch=vi.fn(async(r:Request)=>{expect(r.headers.get("x-joese-surface")).toBe(surface);return Response.json({data:{}});});
   await edge.fetch(new Request(origin+"/v1/sso/session"),{EXCHANGE_API:{fetch},ASSETS:{fetch:async()=>new Response("assets")}});expect(fetch).toHaveBeenCalledOnce();
  }
 });
});
