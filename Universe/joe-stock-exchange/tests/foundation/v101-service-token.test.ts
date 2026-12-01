import {it,expect,vi} from 'vitest';
import {bank} from '../../workers/exchange-api/src/lib/banking-client';
import type {Env} from '../../workers/exchange-api/src/env';
it('refreshes a rejected service token before retrying the same operation',async()=>{
 let tokens=0,attempts=0;const operation={id:'fixture-operation-stable',action:'noop'},bodies:unknown[]=[];
 const e={BANKING_API_URL:'https://bank.example.test',JOEAUTH_ISSUER:'https://auth.example.test',JOEAUTH_SERVICE_CLIENT_ID:crypto.randomUUID(),JOEAUTH_SERVICE_CLIENT_SECRET:'fixture-service-secret',ENVIRONMENT:'production'} as Env;
 vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
  if(url.endsWith('/api/oauth/token'))return Response.json({access_token:`fixture-token-${++tokens}`,expires_in:3600});
  bodies.push(JSON.parse(String(init.body)));attempts++;
  if(attempts===1)return Response.json({error:{code:'TOKEN_REVOKED',message:'Fixture revocation'}},{status:401});
  expect((init.headers as Record<string,string>).authorization).toBe('Bearer fixture-token-2');return Response.json({data:{id:operation.id,status:'committed'}});
 });
 try{await expect(bank(e,'/operations',operation)).rejects.toMatchObject({status:401});await expect(bank(e,'/operations',operation)).resolves.toMatchObject({status:'committed'});expect(tokens).toBe(2);expect(bodies).toEqual([operation,operation]);}finally{vi.unstubAllGlobals();}
});
it('does not poison the credential cache with malformed token metadata',async()=>{
 let issued=0;const e={BANKING_API_URL:'https://bank.example.test',JOEAUTH_ISSUER:'https://auth.example.test',JOEAUTH_SERVICE_CLIENT_ID:crypto.randomUUID(),JOEAUTH_SERVICE_CLIENT_SECRET:'fixture-service-secret',ENVIRONMENT:'production'} as Env;
 vi.stubGlobal('fetch',async(url:string)=>url.endsWith('/api/oauth/token')?Response.json(++issued===1?{access_token:'bad-metadata'}:{access_token:'fixture-valid-token',expires_in:3600}):Response.json({data:{status:'committed'}}));
 try{await expect(bank(e,'/operations',{id:'fixture-token-retry',action:'noop'})).rejects.toMatchObject({code:'BANK_UNAVAILABLE'});await expect(bank(e,'/operations',{id:'fixture-token-retry',action:'noop'})).resolves.toMatchObject({status:'committed'});expect(issued).toBe(2);}finally{vi.unstubAllGlobals();}
});
