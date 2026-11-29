import { readFileSync,writeFileSync,cpSync,mkdirSync,readdirSync,existsSync,lstatSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const out=path.join(root,"JoeTrade-Beta-1");
if(existsSync(out))throw new Error("JoeTrade-Beta-1 already exists. Preserve it or move it aside before preparing another release.");
mkdirSync(out);
const laws=new Set(["jutl-v2.txt","juep-v2.txt","operations-v2.txt"]);
const filter=(src)=>{const name=path.basename(src);if(lstatSync(src).isSymbolicLink())return false;if(["node_modules",".git",".wrangler","docs","tests","coverage","dist",".DS_Store"].includes(name))return false;if(/\.(?:md|txt)$/i.test(name)&&!laws.has(name))return false;if(/^\.dev\.vars/.test(name)||(/^\.env/.test(name)&&!name.endsWith(".example"))||/\.local\.(?:jsonc?|sql)$/.test(name)||/\.tsbuildinfo$/.test(name)||/\.(?:sqlite|sqlite3|db|log)$/.test(name))return false;if(src.includes(`${path.sep}database${path.sep}seed${path.sep}`)&&!["beta-initial.sql","0001_reference_data.sql"].includes(name))return false;return true;};
function copy(rel,options={}){const from=path.join(root,rel);if(!existsSync(from))return;cpSync(from,path.join(out,rel),{recursive:true,filter:options.built?(src)=>!(/\.(?:md|txt|map)$/i.test(src)):filter});}
for(const project of ["joe-banking","joe-stock-exchange"]){const base=`Universe/${project}`;for(const dir of project==="joe-banking"?["src","web","public","database"]:["apps","packages","workers","database","scripts","assets"])copy(`${base}/${dir}`);for(const file of ["package.json","package-lock.json","tsconfig.json","vite.config.ts","index.html"])copy(`${base}/${file}`);}
copy("Universe/joe-banking/wrangler.production.jsonc");cpSync(path.join(root,"Universe/joe-banking/wrangler.production.jsonc"),path.join(out,"Universe/joe-banking/wrangler.jsonc"));
copy("Universe/shared");copy("Universe/LICENSE-CC0");copy("LICENSE");copy("launch");copy("integrations");
// Production build artifacts only. Never copy a worker's local state or credentials.
for(const rel of ["Universe/joe-banking/dist","Universe/joe-stock-exchange/apps/exchange-web/dist","Universe/joe-stock-exchange/apps/operations-console/dist","Universe/joe-stock-exchange/workers/exchange-api/dist","Universe/joe-stock-exchange/workers/market-engine/dist"])copy(rel,{built:true});
const pkg={name:"joetrade-beta-1",version:"0.1.0-beta.1",private:true,type:"module",engines:{node:">=24.0.0"},scripts:Object.fromEntries(["install","configure","build","verify","secrets","preflight","migrate","bootstrap","deploy"].map(command=>[`beta:${command}`,`node launch/beta.mjs ${command}`]))};
writeFileSync(path.join(out,"package.json"),JSON.stringify(pkg,null,2)+"\n");
writeFileSync(path.join(out,".gitignore"),"node_modules/\n.wrangler/\n.dev.vars*\n.env*\n!.env*.example\nlaunch/settings.local.json\nlaunch/*-members.local.sql\nlaunch/configured.json\n*.log\n*.tsbuildinfo\n");
const files={};let size=0;
function inventory(dir){for(const e of readdirSync(dir,{withFileTypes:true})){const full=path.join(dir,e.name),rel=path.relative(out,full).split(path.sep).join("/");if(e.isDirectory())inventory(full);else{const data=readFileSync(full);size+=data.length;if(!rel.endsWith(".jsonc")&&!rel.startsWith("launch/settings.")&&!rel.endsWith(".tsbuildinfo"))files[rel]=createHash("sha256").update(data).digest("hex");}}}
inventory(out);
const manifest={release:"JoeTrade Beta 1",preparedDate:"2026-11-29",domains:{bank:"https://bank.joe-univer.se",stock:"https://stock.joe-univer.se",console:"https://stock-console.joe-univer.se",identity:"https://auth.joe-univer.se"},market:{timeZone:"America/New_York",opens:"14:00",closes:"22:00",tickSeconds:60,closingTick:"22:00"},initialState:{bankReserveCents:10000000,weeklyRatePpm:10000,referenceListings:12,testAccountsIncluded:false,customerTransactionsIncluded:false,policyPublicationAutomatic:false},launchCommands:["npm run beta:install","npm run beta:verify","npm run beta:configure -- --file launch/settings.local.json","npm run beta:secrets","npm run beta:bootstrap","npm run beta:build","npm run beta:preflight","npm run beta:deploy"],requiredExternalSetup:["Cloudflare account and two NEW D1 databases","five approved confidential JoeAuth app identities and exact callbacks","Worker secrets and lifecycle webhooks","reviewed linked administrator/member roster","Banking delegation opt-in and target scopes","live sign-in, payment, role and scheduler smoke testing before invitations"],fileBytes:size,files};
writeFileSync(path.join(out,"release-manifest.json"),JSON.stringify(manifest,null,2)+"\n");
console.log(JSON.stringify({folder:out,files:Object.keys(files).length,bytes:size,launchConfigured:false,secretsIncluded:false,databasesIncluded:false},null,2));
