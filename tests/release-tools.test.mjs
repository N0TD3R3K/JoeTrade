import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,cpSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const root=new URL('../',import.meta.url);
const parse=p=>JSON.parse(readFileSync(p,'utf8').replace(/^\s*\/\/.*$/gm,'').replace(/,\s*([}\]])/g,'$1'));
test('release configuration wires engine settlement and linked staff accounts without cloud access',()=>{
 const tmp=mkdtempSync(path.join(os.tmpdir(),'joetrade-release-check-'));
 try{
  for(const rel of ['launch/beta.mjs','Universe/joe-banking/wrangler.production.jsonc','Universe/joe-stock-exchange/workers/exchange-api/wrangler.jsonc','Universe/joe-stock-exchange/workers/market-engine/wrangler.jsonc','Universe/joe-stock-exchange/apps/exchange-web/wrangler.jsonc','Universe/joe-stock-exchange/apps/operations-console/wrangler.jsonc']){const target=path.join(tmp,rel);mkdirSync(path.dirname(target),{recursive:true});cpSync(new URL(rel,root),target);}
  const settings={accountId:'a'.repeat(32),databases:{bank:'11111111-1111-4111-8111-111111111111',exchange:'22222222-2222-4222-8222-222222222222'},auth:Object.fromEntries(['bank','stock','console','bankService','stockService'].map(k=>[k,{clientId:`fixture-${k}-client`,appId:`fixture-${k}-app`}])),members:[{subject:'fixture-release-admin',name:'Release Fixture',username:'fixture.admin',email:'fixture@example.test',role:'administrator'}]};
  const input=path.join(tmp,'launch/settings.local.json');writeFileSync(input,JSON.stringify(settings));const result=spawnSync(process.execPath,[path.join(tmp,'launch/beta.mjs'),'configure','--file',input],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);
  const engine=parse(path.join(tmp,'Universe/joe-stock-exchange/workers/market-engine/wrangler.jsonc')),api=parse(path.join(tmp,'Universe/joe-stock-exchange/workers/exchange-api/wrangler.jsonc'));
  assert.equal(engine.vars.JOEAUTH_SERVICE_CLIENT_ID,api.vars.JOEAUTH_SERVICE_CLIENT_ID);assert.equal(engine.d1_databases[0].database_id,api.d1_databases[0].database_id);assert.equal(engine.vars.BANKING_API_URL,'https://bank.joe-univer.se');
  assert.match(readFileSync(path.join(tmp,'launch/bank-members.local.sql'),'utf8'),/'transaction'/);
  assert.equal(engine.vars.JOEAUTH_SERVICE_CLIENT_SECRET,undefined);
 }finally{rmSync(tmp,{recursive:true,force:true});}
});

test('public v1.0.1-beta member guide renders every chapter with valid contents links',async()=>{
 const {createRequire}=await import('node:module');const require=createRequire(new URL('../Universe/joe-stock-exchange/package.json',import.meta.url));
 const {buildSync}=require('esbuild'),{renderToStaticMarkup}=require('react-dom/server'),React=require('react');
 const dir=path.resolve(new URL('../Universe/joe-stock-exchange/.wrangler/release-qa/',import.meta.url).pathname);mkdirSync(dir,{recursive:true});const bundle=path.join(dir,`guide-${Date.now()}.cjs`),previous=globalThis.window;
 try{
  buildSync({entryPoints:[new URL('../Universe/joe-stock-exchange/apps/exchange-web/src/features/guide/MemberGuide.tsx',import.meta.url).pathname],outfile:bundle,bundle:true,platform:'node',format:'cjs',external:['react'],jsx:'automatic',logLevel:'silent'});
  globalThis.window={location:{hostname:'stock.joe-univer.se'}};
  const html=renderToStaticMarkup(React.createElement(require(bundle).MemberGuide));
  assert.match(html,/v1\.0\.1-beta/);assert.match(html,/Employee roster and fixed weekly wages/);assert.match(html,/How the indicative estimate fluctuates/);
  assert.equal((html.match(/class="guide-section"/g)||[]).length,14);
  for(const match of html.matchAll(/href="#([^"]+)"/g))assert.ok(html.includes(`id="${match[1]}"`),`Missing guide anchor ${match[1]}`);
  assert.doesNotMatch(html,/design is awaiting approval|Deposit funding and/);
 }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;rmSync(bundle,{force:true});}
});
