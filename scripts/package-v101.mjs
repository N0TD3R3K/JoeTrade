import {readFileSync,writeFileSync,cpSync,mkdirSync,readdirSync,existsSync,lstatSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),name='JoeTrade-1.0.1-beta',out=path.join(root,name),zip=out+'.zip';
if(existsSync(out)||existsSync(zip))throw Error('Preserve the existing release folder/ZIP before preparing another copy. Nothing was overwritten.');
const hash=data=>createHash('sha256').update(data).digest('hex');
const laws=new Set(['jutl-v2.txt','juep-v2.txt','operations-v2.txt']);
const filter=src=>{
 const n=path.basename(src);if(lstatSync(src).isSymbolicLink())return false;
 if(['node_modules','.git','.wrangler','doc','docs','tests','coverage','dist','.DS_Store'].includes(n))return false;
 if(/\.(?:md|txt)$/i.test(n)&&!laws.has(n))return false;
 if(/^\.dev\.vars/.test(n)||(/^\.env/.test(n)&&!n.endsWith('.example'))||/\.local\.(?:jsonc?|sql)$/.test(n)||/\.(?:tsbuildinfo|sqlite|sqlite3|db|log|zip|bak)$/.test(n))return false;
 if(src.includes(`${path.sep}database${path.sep}seed${path.sep}`)&&!['beta-initial.sql','0001_reference_data.sql'].includes(n))return false;
 return true;
};
const built=['Universe/joe-banking/dist/client','Universe/joe-banking/dist/worker','Universe/joe-stock-exchange/apps/exchange-web/dist','Universe/joe-stock-exchange/apps/operations-console/dist','Universe/joe-stock-exchange/workers/exchange-api/dist','Universe/joe-stock-exchange/workers/market-engine/dist'];
for(const dir of built)if(!existsSync(path.join(root,dir)))throw Error(`Build production artifacts first: ${dir}`);
mkdirSync(out);
const copy=(rel,builtArtifact=false)=>{const from=path.join(root,rel);if(existsSync(from))cpSync(from,path.join(out,rel),{recursive:true,filter:builtArtifact?src=>!lstatSync(src).isSymbolicLink()&&!/\.(?:map|md)$/.test(src):filter});};
for(const project of ['joe-banking','joe-stock-exchange']){
 const base=`Universe/${project}`;
 for(const dir of project==='joe-banking'?['src','web','public','database']:['apps','packages','workers','database','scripts','assets'])copy(`${base}/${dir}`);
 for(const file of ['package.json','package-lock.json','tsconfig.json','vite.config.ts','index.html'])copy(`${base}/${file}`);
}
for(const rel of ['Universe/shared','Universe/LICENSE-CC0','LICENSE','THIRD_PARTY_LICENSES','launch/beta.mjs','launch/settings.example.json','integrations/joeauth-bank-client.mjs'])copy(rel);
// Ship clean configuration templates even if the developer configured their
// working copy. Never inherit IDs, inline credentials or generated staff SQL.
for(const rel of ['Universe/joe-banking/wrangler.production.jsonc','Universe/joe-stock-exchange/workers/exchange-api/wrangler.jsonc','Universe/joe-stock-exchange/workers/market-engine/wrangler.jsonc','Universe/joe-stock-exchange/apps/exchange-web/wrangler.jsonc','Universe/joe-stock-exchange/apps/operations-console/wrangler.jsonc']){
 const config=JSON.parse(readFileSync(path.join(root,rel),'utf8').replace(/^\s*\/\/.*$/gm,'').replace(/,\s*([}\]])/g,'$1'));delete config.account_id;
 for(const db of config.d1_databases??[])db.database_id='00000000-0000-0000-0000-000000000000';
 for(const key of Object.keys(config.vars??{}))if(/SECRET|PASSWORD|TOKEN|API_KEY|SESSION_KEY/i.test(key)||/(?:CLIENT_ID|APP_ID|APP_SLUG)$/.test(key))delete config.vars[key];
 writeFileSync(path.join(out,rel),JSON.stringify(config,null,2)+'\n');
}
cpSync(path.join(out,'Universe/joe-banking/wrangler.production.jsonc'),path.join(out,'Universe/joe-banking/wrangler.jsonc'));
for(const rel of built)copy(rel,true);
cpSync(path.join(root,'scripts/examples/company-banking-client.mjs'),path.join(out,'integrations/company-banking-client.mjs'));
for(const [source,dest]of [['doc/LAUNCH_GUIDE.md','LAUNCH_GUIDE.md'],['doc/UPDATE_LOG.md','UPDATE_LOG.md']]){
 let content=readFileSync(path.join(root,source),'utf8');
 if(dest==='UPDATE_LOG.md')content=content.replaceAll('(archive/1.0.1-beta/FINAL_RELEASE_CHECK.txt)','(https://github.com/N0TD3R3K/JoeTrade/blob/main/doc/archive/1.0.1-beta/FINAL_RELEASE_CHECK.txt)').replaceAll('(archive/1.0.1-beta/)','(https://github.com/N0TD3R3K/JoeTrade/tree/main/doc/archive/1.0.1-beta)');
 writeFileSync(path.join(out,dest),content);
}
const commands=['install','configure','build','verify','secrets','preflight','migrate','bootstrap','deploy'];
writeFileSync(path.join(out,'package.json'),JSON.stringify({name:'joetrade-release',version:'1.0.1-beta',private:true,type:'module',engines:{node:'>=24.0.0'},scripts:Object.fromEntries(commands.flatMap(c=>[['release:'+c,`node launch/beta.mjs ${c}`],['beta:'+c,`node launch/beta.mjs ${c}`]]))},null,2)+'\n');
writeFileSync(path.join(out,'.gitignore'),'node_modules/\n.wrangler/\n.dev.vars*\n.env*\n!.env*.example\nlaunch/settings.local.json\nlaunch/*-members.local.sql\nlaunch/configured.json\n*.log\n*.tsbuildinfo\n');
const files={};let bytes=0,totalFiles=0;
function visit(dir){for(const item of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const full=path.join(dir,item.name),rel=path.relative(out,full).split(path.sep).join('/');if(item.isDirectory())visit(full);else{const data=readFileSync(full);bytes+=data.length;totalFiles++;if(!rel.endsWith('.jsonc')&&!rel.startsWith('launch/settings.'))files[rel]=hash(data);}}}
visit(out);
writeFileSync(path.join(out,'release-manifest.json'),JSON.stringify({release:'JoeTrade v1.0.1-beta',version:'1.0.1-beta',preparedDate:'2026-12-01',domains:{bank:'https://bank.joe-univer.se',stock:'https://stock.joe-univer.se',console:'https://stock-console.joe-univer.se',identity:'https://auth.joe-univer.se'},market:{timeZone:'America/New_York',opens:'14:00',closes:'22:00',tickSeconds:60,closingTick:'22:00',matching:'reviewed v101 cutover; price/time funded limit orders',maximumFillsPerInvocation:8},schema:{bank:'0015_stage4_company_payroll.sql',exchange:'0014_v101_release_stability.sql'},initialState:{existingDataReset:false,compatibilitySeedReserveCents:10000000,reviewedReserveCapitalTargetCents:50000000,weeklyRatePpmForNewInstall:10000,automaticProgramActivation:false,automaticMarketCutover:false,testAccountsIncluded:false,customerTransactionsIncluded:false},sharedAccountUsageTargetPercent:25,cloudDeployed:false,fileBytes:bytes,totalFiles,files},null,2)+'\n');
const verify=spawnSync(process.execPath,[path.join(out,'launch/beta.mjs'),'verify'],{encoding:'utf8'});if(verify.status!==0)throw Error(verify.stderr||verify.stdout);process.stdout.write(verify.stdout);
const code=`import pathlib,zipfile,sys\np=pathlib.Path(sys.argv[1]);z=pathlib.Path(sys.argv[2])\nwith zipfile.ZipFile(z,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=9) as archive:\n for file in sorted(p.rglob('*')):\n  if file.is_file():\n   info=zipfile.ZipInfo(file.relative_to(p.parent).as_posix(),date_time=(2026,12,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED;info.external_attr=0o100644<<16;archive.writestr(info,file.read_bytes())\nwith zipfile.ZipFile(z) as archive:\n assert archive.testzip() is None\n assert all(n.startswith(p.name+'/') and '..' not in pathlib.PurePosixPath(n).parts for n in archive.namelist())\n`;
const zipped=spawnSync('python3',['-c',code,out,zip],{encoding:'utf8'});if(zipped.status!==0)throw Error(zipped.stderr||zipped.stdout);
const checksum=hash(readFileSync(zip));writeFileSync(zip+'.sha256',`${checksum}  ${path.basename(zip)}\n`);
console.log(JSON.stringify({folder:out,zip,sha256:checksum,zipBytes:readFileSync(zip).length,launchConfigured:false,cloudDeployed:false},null,2));
