import { readFileSync,writeFileSync,existsSync,readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const bank="Universe/joe-banking",exchange="Universe/joe-stock-exchange";
const configs={bank:`${bank}/wrangler.production.jsonc`,api:`${exchange}/workers/exchange-api/wrangler.jsonc`,engine:`${exchange}/workers/market-engine/wrangler.jsonc`,stock:`${exchange}/apps/exchange-web/wrangler.jsonc`,console:`${exchange}/apps/operations-console/wrangler.jsonc`};
const read=(p)=>JSON.parse(readFileSync(path.join(root,p),"utf8").replace(/^\s*\/\/.*$/gm,"").replace(/,\s*([}\]])/g,"$1"));
const write=(p,value)=>writeFileSync(path.join(root,p),JSON.stringify(value,null,2)+"\n");
const sha=(s)=>createHash("sha256").update(s).digest("hex");
const env={...process.env,VITE_IDENTITY_MODE:"joeauth",VITE_DEMO_MODE:"false",VITE_AUTO_DEMO:"false",VITE_API_BASE_URL:"/v1",WRANGLER_SEND_METRICS:"false"};
function run(bin,args,cwd=root,capture=false){const r=spawnSync(bin,args,{cwd,env,encoding:"utf8",stdio:capture?["ignore","pipe","pipe"]:"inherit",shell:process.platform==="win32" && /\.(cmd|bat)$/i.test(bin)});if(r.error||r.status!==0)throw new Error(`Failed: ${bin} ${args.join(" ")}${capture?`\n${r.stderr||r.stdout}`:""}`);return r.stdout??"";}
const npm=(args,project="")=>run(process.platform==="win32"?"npm.cmd":"npm",args,path.join(root,project));
const wrangler=(name,args,capture=false)=>run(process.execPath,[path.join(root,name==="bank"?bank:exchange,"node_modules/wrangler/bin/wrangler.js"),...args,"--config",path.join(root,configs[name])],root,capture);
const sql=(s)=>"'"+String(s).replaceAll("'","''")+"'";
const requiredSecrets={bank:["SESSION_SECRET","JOEAUTH_CLIENT_SECRET","JOEAUTH_WEBHOOK_SECRET","JOEAUTH_SERVICE_CLIENT_SECRET","ECONOMY_DELIVERY_SECRET"],api:["SESSION_SECRET","JOEAUTH_CLIENT_SECRET","JOEAUTH_CONSOLE_CLIENT_SECRET","JOEAUTH_WEBHOOK_SECRET","JOEAUTH_CONSOLE_WEBHOOK_SECRET","JOEAUTH_SERVICE_CLIENT_SECRET"],engine:["INTERNAL_API_KEY","JOEAUTH_SERVICE_CLIENT_SECRET"]};
function refreshBuiltHashes(){
 if(!existsSync(path.join(root,"release-manifest.json")))return;
 const manifest=read("release-manifest.json");
 for(const filename of Object.keys(manifest.files)){
  if(existsSync(path.join(root,filename)))manifest.files[filename]=sha(readFileSync(path.join(root,filename)));
  else if(filename.includes("/dist/"))delete manifest.files[filename];
 }
 const visit=dir=>{for(const item of readdirSync(dir,{withFileTypes:true})){const full=path.join(dir,item.name);if(item.isDirectory())visit(full);else if(!/\.(?:map|md|txt)$/.test(item.name)){const rel=path.relative(root,full).split(path.sep).join("/");manifest.files[rel]=sha(readFileSync(full));}}};
 for(const dir of [`${bank}/dist/client`,`${bank}/dist/worker`,`${exchange}/apps/exchange-web/dist`,`${exchange}/apps/operations-console/dist`,`${exchange}/workers/exchange-api/dist`,`${exchange}/workers/market-engine/dist`])visit(path.join(root,dir));
 write("release-manifest.json",manifest);
}
function configured(){if(!existsSync(path.join(root,"launch/configured.json")))throw new Error("Configure your Cloudflare IDs, JoeAuth app IDs and reviewed member identities first: npm run beta:configure -- --file launch/settings.local.json");return read("launch/configured.json");}
function membersSQL(members){
 if(!Array.isArray(members)||!members.some(m=>m.role==="administrator"))throw new Error("Provide at least one reviewed administrator in members; no test operator is shipped.");
 const seen=new Set(),b=[],x=[];
 for(const m of members){
  if(!m.subject||/REPLACE|^demo-/i.test(m.subject)||seen.has(m.subject)||!m.name||!m.username||!/^[a-zA-Z0-9_.-]{2,60}$/.test(m.username)||!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m.email)||!["member","operator","administrator"].includes(m.role))throw new Error("Each member needs a unique verified JoeAuth subject, name, valid username/email and explicit role.");
  seen.add(m.subject);const id=`beta_${sha(m.subject).slice(0,24)}`;
  b.push(`INSERT INTO bank_customers(id,joe_auth_user_id,display_name,username,email,role,status) VALUES(${[id,m.subject,m.name,m.username,m.email,m.role,"active"].map(sql).join(",")});`);
  for(const [suffix,kind]of[["transaction","transaction"],["savings","flexible_deposit"]])b.push(`INSERT INTO bank_accounts(id,customer_id,account_kind) VALUES(${sql(id+"-"+suffix)},${sql(id)},${sql(kind)});`);
  x.push(`INSERT INTO users(id,joe_auth_user_id,bank_customer_id,email,username,password_hash,password_salt,role,status,verified_at) VALUES(${[id,m.subject,id,m.email,m.username,"NO_PASSWORD_LOGIN","NO_PASSWORD_LOGIN",m.role,"active"].map(sql).join(",")},CURRENT_TIMESTAMP);`);
 }
 return {bank:b.join("\n")+"\n",exchange:x.join("\n")+"\n"};
}
async function main(){
 const command=process.argv[2]??"help";
 if(Number(process.versions.node.split(".")[0])<24)throw new Error("Use Node.js 24 or newer.");
 if(command==="install"){npm(["ci"],bank);npm(["ci"],exchange);return;}
 if(command==="configure"){
  const i=process.argv.indexOf("--file");if(i<0||!process.argv[i+1])throw new Error("Use --file launch/settings.local.json; keep credentials out of this file.");
  const settings=JSON.parse(readFileSync(path.resolve(root,process.argv[i+1]),"utf8"));
  if(!/^[a-f0-9]{32}$/i.test(settings.accountId??""))throw new Error("A real Cloudflare accountId is required.");
  for(const value of Object.values(settings.databases??{}))if(!/^[a-f0-9-]{36}$/i.test(value)||/^0{8}-/.test(value)||value.includes("REPLACE"))throw new Error("Provide both real D1 database UUIDs.");
  if(!settings.databases?.bank||!settings.databases?.exchange||settings.databases.bank===settings.databases.exchange)throw new Error("Banking and Exchange must use distinct D1 databases.");
  for(const name of ["bank","stock","console","bankService","stockService"])for(const key of ["clientId","appId"])if(!settings.auth?.[name]?.[key]||settings.auth[name][key].includes("REPLACE"))throw new Error(`Provide auth.${name}.${key}.`);
  if(new Set([settings.auth.bank.clientId,settings.auth.stock.clientId,settings.auth.console.clientId]).size!==3)throw new Error("Use distinct Banking, JoeSE and Console login apps.");
  const membership=membersSQL(settings.members);
  for(const [name,filename]of Object.entries(configs)){
   const c=read(filename);c.account_id=settings.accountId;
   if(c.d1_databases)c.d1_databases[0].database_id=settings.databases[name==="bank"?"bank":"exchange"];
   if(name==="bank")Object.assign(c.vars,{JOEAUTH_CLIENT_ID:settings.auth.bank.clientId,JOEAUTH_APP_ID:settings.auth.bank.appId,JOEAUTH_APP_SLUG:settings.auth.bank.slug??"",JOEAUTH_SERVICE_CLIENT_ID:settings.auth.bankService.clientId,JOESE_CLIENT_ID:settings.auth.stockService.clientId,JOESE_APP_ID:settings.auth.stockService.appId});
   if(name==="api")Object.assign(c.vars,{JOEAUTH_CLIENT_ID:settings.auth.stock.clientId,JOEAUTH_APP_ID:settings.auth.stock.appId,JOEAUTH_CONSOLE_CLIENT_ID:settings.auth.console.clientId,JOEAUTH_CONSOLE_APP_ID:settings.auth.console.appId,JOEAUTH_SERVICE_CLIENT_ID:settings.auth.stockService.clientId,BANKING_CLIENT_ID:settings.auth.bankService.clientId,BANKING_APP_ID:settings.auth.bankService.appId});
   if(name==="engine")Object.assign(c.vars,{JOEAUTH_SERVICE_CLIENT_ID:settings.auth.stockService.clientId,BANKING_API_URL:"https://bank.joe-univer.se",JOEAUTH_ISSUER:"https://auth.joe-univer.se"});
   write(filename,c);
  }
  writeFileSync(path.join(root,"launch/bank-members.local.sql"),membership.bank,{mode:0o600});writeFileSync(path.join(root,"launch/exchange-members.local.sql"),membership.exchange,{mode:0o600});
  write("launch/configured.json",{configuredAt:new Date().toISOString(),memberCount:settings.members.length,administratorCount:settings.members.filter(m=>m.role==="administrator").length});
  console.log("Configured the five workers and generated reviewed identity-link SQL. No cloud changes or money grants were made. Store secrets with Wrangler; do not put them in this folder.");return;
 }
 if(command==="build"){
  npm(["run","typecheck"],bank);npm(["run","typecheck"],exchange);npm(["exec","--","vite","build"],bank);npm(["run","build"],exchange);
  wrangler("bank",["deploy","--dry-run","--outdir",path.join(root,bank,"dist/worker")]);
  for(const name of ["stock","console"])wrangler(name,["deploy","--dry-run"]);
  refreshBuiltHashes();
  console.log("Production builds and all worker dry runs completed.");return;
 }
 if(command==="verify"){
  const manifest=read("release-manifest.json");for(const [filename,hash]of Object.entries(manifest.files)){if(sha(readFileSync(path.join(root,filename)))!==hash)throw new Error(`Release file changed: ${filename}`);}
  const b=read(configs.bank),a=read(configs.api),en=read(configs.engine),s=read(configs.stock),c=read(configs.console);
  if(b.vars.ENVIRONMENT!=="production"||b.vars.ALLOW_LOCAL_DEMO!=="false"||a.vars.LOCAL_DEMO!=="false"||a.vars.ENFORCE_TRADING_SCHEDULE!=="true"||en.vars.ENVIRONMENT!=="production"||en.triggers.crons[0]!=="* * * * *")throw new Error("Production or minute-tick settings are invalid.");
  if(b.vars.APP_ORIGIN!=="https://bank.joe-univer.se"||b.vars.JOESE_API_URL!=="https://stock.joe-univer.se"||a.vars.APP_ORIGIN!=="https://stock.joe-univer.se"||a.vars.CONSOLE_ORIGIN!=="https://stock-console.joe-univer.se"||a.vars.BANKING_API_URL!==b.vars.APP_ORIGIN||en.vars.BANKING_API_URL!==b.vars.APP_ORIGIN||en.vars.JOEAUTH_ISSUER!==a.vars.JOEAUTH_ISSUER||s.routes[0].pattern!=="stock.joe-univer.se"||c.routes[0].pattern!=="stock-console.joe-univer.se"||a.routes?.length)throw new Error("The three-site domain wiring is inconsistent.");
  if(existsSync(path.join(root,"launch/configured.json"))&&(!en.vars.JOEAUTH_SERVICE_CLIENT_ID||en.vars.JOEAUTH_SERVICE_CLIENT_ID!==a.vars.JOEAUTH_SERVICE_CLIENT_ID||en.d1_databases[0].database_id!==a.d1_databases[0].database_id))throw new Error("The engine must share the Exchange DB and trusted Banking service identity with the API.");
  if(s.services?.find(x=>x.binding==="EXCHANGE_API")?.service!==a.name||c.services?.find(x=>x.binding==="EXCHANGE_API")?.service!==a.name)throw new Error("Both website proxies must bind the configured Exchange API Worker.");
  const visit=(dir)=>{for(const entry of readdirSync(dir,{withFileTypes:true})){if(entry.name==="node_modules")continue;const file=path.join(dir,entry.name);if(entry.isSymbolicLink())throw new Error("Release must contain no external symbolic links.");if(entry.isDirectory()){if([".git","doc","docs"].includes(entry.name))throw new Error(`Private/history directory in release: ${file}`);if(entry.name===".wrangler"){const scan=dir=>{for(const item of readdirSync(dir,{withFileTypes:true})){if(item.name==="state"||/\.(?:sqlite|sqlite3|db)$/.test(item.name))throw new Error(`Local database state in release: ${dir}`);if(item.isDirectory())scan(path.join(dir,item.name));}};scan(file);}else visit(file);}else if((/^\.env/.test(entry.name)&&!entry.name.endsWith(".example"))||/^\.dev\.vars/.test(entry.name)||/\.(?:sqlite|sqlite3|db|log|zip)$/.test(entry.name))throw new Error(`Private or local state in release: ${file}`);}};
  visit(root);console.log(`Verified ${Object.keys(manifest.files).length} immutable release files, domain wiring, production guards and no bundled local stores/secrets.`);return;
 }
 if(["preflight","migrate","bootstrap","deploy","secrets"].includes(command)){
  const config=configured();if(!config.administratorCount)throw new Error("A reviewed linked administrator is required.");
  for(const name of ["bank","api","engine"])if(/^00000000-/.test(read(configs[name]).d1_databases[0].database_id))throw new Error("Configure real D1 IDs first.");
  if(command==="secrets"){for(const [name,keys]of Object.entries(requiredSecrets))console.log(`${name}: ${keys.join(", ")}`);return;}
  if(command==="preflight"||command==="deploy"){
   for(const [name,required]of Object.entries(requiredSecrets)){const present=JSON.parse(wrangler(name,["secret","list"],true)).map(s=>s.name);for(const key of required)if(!present.includes(key))throw new Error(`Missing ${name} Worker secret: ${key}`);}
   for(const [name,tables]of [["bank",["bank_release_runtime","bank_primary_receipts","bank_company_app_grants","company_weekly_employees"]],["api",["market_model_runtime","market_indicative_runtime","market_lease_assertions","v101_trades_tick"]]] ){
    const query=`SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN (${tables.map(sql).join(",")})`;
    const result=JSON.parse(wrangler(name,["d1","execute",read(configs[name]).d1_databases[0].database_name,"--remote","--command",query,"--json"],true));
    if(result[0]?.results[0]?.n!==tables.length)throw new Error(`Missing ${name} release migrations. Back up existing data, then run beta:migrate; never bootstrap an upgrade.`);
   }
   console.log("Required Worker secret names and local configuration are present. Live SSO and permission checks still require launch smoke testing.");if(command==="preflight")return;
  }
  if(command==="migrate"||command==="bootstrap"){
   for(const name of ["bank","api"])wrangler(name,["d1","migrations","apply",read(configs[name]).d1_databases[0].database_name,"--remote"]);
   if(command==="migrate")return;
   for(const [name,query]of[["bank","SELECT (SELECT COUNT(*) FROM bank_customers)+(SELECT COUNT(*) FROM ledger_transactions) AS activity"],["api","SELECT (SELECT COUNT(*) FROM users)+(SELECT COUNT(*) FROM assets) AS activity"]]){const result=JSON.parse(wrangler(name,["d1","execute",read(configs[name]).d1_databases[0].database_name,"--remote","--command",query,"--json"],true));if(result[0]?.results[0]?.activity!==0)throw new Error("Bootstrap requires NEW empty databases. Existing production data is never reset by this tool.");}
   const execute=(name,file)=>wrangler(name,["d1","execute",read(configs[name]).d1_databases[0].database_name,"--remote","--file",path.join(root,file)]);
   execute("bank",`${bank}/database/seed/beta-initial.sql`);execute("api",`${exchange}/database/seed/0001_reference_data.sql`);execute("api",`${exchange}/database/seed/beta-initial.sql`);execute("bank","launch/bank-members.local.sql");execute("api","launch/exchange-members.local.sql");
   console.log("Initialized fresh beta data and reviewed identity links. No member opening grants, loans or new law were enabled.");return;
  }
  if(command==="deploy"){
   run(process.execPath,[fileURLToPath(import.meta.url),"verify"]);
   for(const name of ["api","bank","stock","console","engine"])wrangler(name,["deploy"]);console.log("Workers deployed. Complete live JoeAuth, role, delegation, payment and cron checks before inviting members.");return;
  }
 }
 console.log("Release commands: install, configure --file <settings>, build, verify, secrets, preflight, migrate, bootstrap (new empty cloud databases only), deploy. See LAUNCH_GUIDE.md in the release folder. Preparation alone never deploys or resets cloud data.");
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
