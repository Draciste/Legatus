// On demand only. Fixed offline verbs, no shell, API keys or arbitrary CLI
// arguments from the input. Preserve useful states without forwarding stderr,
// profiles, credential sources, project lists, inventory item IDs or paths.
import {spawnSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parseApiJson} from './openai-json.mjs';
import {selectedCli,selectedCompanion} from './update/inventory.mjs';

const check=(v,m)=>{if(!v)throw Error(m);};
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const distinct=a=>new Set(a).size===a.length;
const keys=(o,...allow)=>object(o)&&Object.keys(o).every(k=>allow.includes(k));
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const json=r=>{try{return r?.status===0?parseApiJson(r.stdout):null;}catch{return null;}};
const usage=(output,signature,root)=>Boolean(output?.status===0&&output.stdout&&
    output.stdout.trim()!==root?.stdout?.trim()&&signature.test(output.stdout));

async function offline(mode,probe){
    check(['isolated','profile'].includes(mode),'Choose isolated or profile diagnostics.');
    const dir=await mkdtemp(path.join(tmpdir(),'legatus-offline-'));
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:path|systemroot|windir|lang|tmp|temp)$/i.test(k)));
    if(mode==='profile'){
        for(const [k,v] of Object.entries(process.env)){
            if(/^(?:HOME|USERPROFILE|APPDATA|LOCALAPPDATA|XDG_CONFIG_HOME|OPENAI_(?:PROFILE|CONFIG|BASE_URL|API_KEY|ADMIN_KEY|ADMIN_API_KEY|PROJECT_ID|ORG_ID))$/i.test(k))env[k]=v;
        }
    }else Object.assign(env,{HOME:dir,USERPROFILE:dir,XDG_CONFIG_HOME:dir,APPDATA:dir,LOCALAPPDATA:dir,CODEX_HOME:dir});
    Object.assign(env,{OPENAI_CLI_NO_AUTO_UPDATE:'1',OPENAI_CLI_NO_UPDATE_CHECK:'1'});
    try{
        return await probe((file,args,input)=>spawnSync(file,args,{cwd:dir,env,input,stdio:['pipe','pipe','pipe'],
            timeout:10000,encoding:'utf8',maxBuffer:2*1024*1024,windowsHide:true}));
    }finally{await rm(dir,{recursive:true,force:true,maxRetries:3});}
}

export function inspectConfig(doctor,auth){
    const checks=doctor?.offline===true&&Array.isArray(doctor.checks)?doctor.checks:[];
    const get=name=>{
        const rows=checks.filter(c=>c?.name===name);
        return rows.length===1&&['ok','warning','error','skipped'].includes(rows[0].status)?rows[0].status:'unknown';
    };
    const source=auth?.offline===true&&auth.verified===false?auth.api_credential?.configured:null;
    const configured=typeof source==='boolean'?source:null;
    const configuration=get('configuration'),credential=get('api_credential'),network=get('network'),transport=get('transport');
    const state=[configuration,credential,network,transport].includes('unknown')||configured===null?'unverified':
        !configured&&credential==='ok'?'conflict':
        configuration==='ok'&&credential==='ok'&&configured&&transport==='ok'&&network==='skipped'?'configured-offline':'needs-review';
    return {state,configuration,credential,configured,network,transport,verified:false,serviceAccess:'unverified'};
}

export async function inspectClients(plan,resolve={},runner){
    check(keys(plan,'mode','includeCodex')&&(plan.includeCodex===undefined||typeof plan.includeCodex==='boolean'),
        'Expected mode and optional includeCodex.');
    const mode=plan.mode??'isolated';
    const file=await (resolve.openai??selectedCli)();
    const result={mode,credentialProbe:mode==='profile'?'CLI profile and selected environment only':'empty profile',
        serverRequest:false,serviceAccess:'unverified',openai:{found:Boolean(file),identified:false}};
    if(file&&path.isAbsolute(file)){
        result.openai=await offline(mode,run=>{
            const call=args=>(runner??run)(file,args);
            const version=call(['--version']);
            const v=version.status===0&&version.stdout?.trim().match(/^openai version (\d+\.\d+\.\d+)$/i)?.[1];
            if(!v)return {found:true,identified:false};
            const root=call(['--help']);
            const available=(words,re)=>usage(call([...words,'--help']),re,root);
            const doctor=available(['doctor'],/^openai doctor\b[\s\S]*offline by default/i);
            const status=available(['auth','status'],/^openai auth status\b[\s\S]*without network access/i);
            const inventory=available(['inventory','export'],/^openai inventory export\b[\s\S]*--project-id/i);
            const d=doctor?call(['doctor','--format','json']):null;
            const a=status?call(['auth','status','--format','json']):null;
            return {found:true,identified:true,version:v,help:{doctor,status,inventory},
                exits:{doctor:d?.status??null,status:a?.status??null},...inspectConfig(json(d),json(a))};
        });
    }
    if(plan.includeCodex){
        const bin=await (resolve.codex??(()=>selectedCompanion('codex')))();
        result.codex={found:Boolean(bin),identified:false};
        // A Codex command never inherits the OpenAI CLI credential scope.
        if(bin&&path.isAbsolute(bin))result.codex=await offline('isolated',run=>{
            const call=args=>(runner??run)(bin,args);
            const version=call(['--version']);
            const v=version.status===0&&version.stdout?.trim().match(/^codex-cli (\d+\.\d+\.\d+(?:-[\w.-]+)?)$/)?.[1];
            if(!v)return {found:true,identified:false};
            const root=call(['--help']);
            const help=Object.fromEntries(['exec','mcp','app-server','mcp-server'].map(key=>{
                const r=call([key,'--help']);
                return [key,usage(r,new RegExp('^Usage: codex '+key+'(?: |$)','m'),root)?'help-observed':
                    r.status===0&&r.stdout?.trim()===root?.stdout?.trim()?'root-fallback':'unconfirmed'];
            }));
            return {found:true,identified:true,version:v,help,operationsExecuted:false};
        });
    }
    return result;
}

export async function countPlainText(plan,resolve=selectedCli,runner){
    check(keys(plan,'text','encoding')&&typeof plan.text==='string'&&plan.text.isWellFormed()&&
        Buffer.byteLength(plan.text)<=1024*1024,'Expected up to 1 MiB of UTF-8 text.');
    const encoding=plan.encoding===undefined?'o200k_base':plan.encoding;
    check(['o200k_base','cl100k_base','p50k_base','r50k_base'].includes(encoding),'Unsupported OpenAI CLI encoding.');
    const file=await resolve();
    check(file&&path.isAbsolute(file),'OpenAI CLI unavailable.');
    return offline('isolated',run=>{
        const call=(args,input)=>(runner??run)(file,args,input);
        const v=call(['--version']);
        check(v.status===0&&/^openai version (\d+\.\d+\.\d+)$/i.test(v.stdout?.trim()),'OpenAI CLI unconfirmed.');
        const help=call(['tokenizer','count','--help']);
        check(usage(help,/^openai tokenizer count\b[\s\S]*locally[\s\S]*stdin/i,call(['--help'])),'Local tokenizer unconfirmed.');
        const row=json(call(['tokenizer','count','--encoding',encoding,'--format','json'],Buffer.from(plan.text)));
        check(row?.encoding===encoding&&natural(row.token_count)&&row.token_count<=row.input_bytes&&
            (row.token_count===0)===(plan.text.length===0)&&row.input_bytes===Buffer.byteLength(plan.text),
            'Unverified local count or inconsistent UTF-8 byte length.');
        return {encoding:row.encoding,scope:'plain-text-only',bytes:row.input_bytes,tokens:row.token_count,
            completeRequestCount:false,includesTools:false,serverRequest:false};
    });
}

const family=x=>typeof x==='string'&&/^[a-z][a-z0-9_]{0,62}$/.test(x);
const project=x=>typeof x==='string'&&/^proj_[\w-]{1,190}$/.test(x);
const exact=(a,b)=>a.length===b.length&&distinct(a)&&a.every(x=>b.includes(x));
export function inspectInventory(plan){
    const {report,projects,families,exitCode}=plan;
    check(keys(plan,'report','projects','families','exitCode')&&natural(exitCode)&&
        Array.isArray(projects)&&projects.length>0&&projects.every(project)&&distinct(projects)&&
        Array.isArray(families)&&families.length>0&&families.every(family)&&distinct(families),
        'Supply independent project IDs, selected family names (underscores) and the CLI exit code.');
    check(report?.schema_version===1,'Unknown inventory schema.');
    const data=Array.isArray(report.projects)?report.projects:[report];
    const ids=data.map(p=>p?.scope?.project_id);
    const discovery=report.discovery;
    const scopeMatches=exact(ids,projects)&&(!Array.isArray(report.projects)||discovery?.count===ids.length&&
        ['explicit','complete'].includes(discovery.status));
    const checks=projects.map((id,index)=>{
        const matches=data.filter(p=>p?.scope?.project_id===id);
        const row=matches.length===1?matches[0]:null;
        const entries=Array.isArray(row?.families)?row.families:[];
        const expected=row?.schema_version===1&&Array.isArray(row.families_requested)&&exact(row.families_requested,families)
            &&entries.every(r=>family(r?.name)&&typeof r.selected==='boolean')&&distinct(entries.map(r=>r.name))
            &&exact(entries.filter(r=>r.selected).map(r=>r.name),families);
        const results=families.map(name=>{
            const r=entries.find(x=>x?.name===name&&x.selected===true);
            const observed=Array.isArray(r?.items)?r.items:[];
            const ids=observed.filter(object).filter(x=>x.id!=null).map(x=>x.id);
            const same=observed.every(x=>object(x)&&(!Object.hasOwn(x,'project_id')||x.project_id===id))&&
                distinct(ids)&&ids.every(x=>typeof x==='string'&&x.trim().length>0)&&
                (name!=='project'||observed.length===1&&observed[0].id===id)&&
                (!['files','vector_stores','api_keys'].includes(name)||ids.length===observed.length);
            const ok=same&&expected&&r?.complete===true&&['ok','complete'].includes(r.status)&&natural(r.pages)&&r.pages>0&&
                Array.isArray(r.items)&&
                (r.http_status===undefined||r.http_status===200);
            return {name,complete:Boolean(ok),status:['ok','complete','permission_denied','error','incomplete','unavailable','not_selected'].includes(r?.status)?
                r.status:'unknown',items:ok?r.items.length:null};
        });
        return {index,project:id,state:!row?(matches.length?'ambiguous':'missing'):
            row.complete===true&&expected&&results.every(r=>r.complete)?'reported-complete':'incomplete',families:results};
    });
    return {state:exitCode===0&&scopeMatches&&report.complete===true&&checks.every(r=>r.state==='reported-complete')?
        'reported-complete':'incomplete',scope:'selected-families-at-read-time',scopeMatches,projects:checks,
        transactional:false,accessVerified:false,exitCode};
}
