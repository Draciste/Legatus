// Public notices only. Never include a user's model, recipe, or account in a request.
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import path from 'node:path';
import {metadataBytes, json, atomic, context, lock, day} from './update/core.mjs';
import {balanceCapabilities} from './openai-funding.mjs';
import {reviewRecipes,bundledShutdown,retirementSnapshot} from './openai-review.mjs';
import {exactZonedTime} from './openai-json.mjs';

const valid=s=>typeof s==='string' && /^[a-zA-Z0-9][\w.-]{0,126}$/.test(s);
const iso=d=>typeof d==='string' && /^\d{4}-\d\d-\d\d$/.test(d) && exactZonedTime(d+'T00:00:00Z')!=null;
const current=(at,now,ttl=day)=>Number.isSafeInteger(at)&&at<=now&&now-at<ttl;
const months='January February March April May June July August September October November December'.split(' ');
const noticeFile='model-watch.json';
export function retirementTable(text) {
    const dates=new Map();
    let models=null;
    for(const line of text.split(/\r?\n/)){
        if(!line.trim().startsWith('|')){models=null;continue;}
        const fields=line.split('|').map(f=>f.trim());
        if(/^shutdown date$/i.test(fields[1])){
            models=/^affected models?$/i.test(fields[2]);
            continue;
        }
        if(models===false||/^:?-+:?$/.test(fields[1]))continue;
        const status=/^(deprecated|shutdown)$/i.test(fields[3]?.replace(/\*/g,''));
        const ids=fields[2]?.replace(/<a id="[^"]+"><\/a>/g,'').trim();
        const modelList=/^\x60[\w.-]+\x60(?:\s*,\s*\x60[\w.-]+\x60)*$/.test(ids);
        // Headerless excerpts are useful for offline checks. Never interpret
        // an inline label in a feature/endpoint description as a model.
        if(models===null&&(!modelList||!status))continue;
        const match=/^([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(fields[1]?.replace(/\*/g,''));
        if(!match||!modelList||!status)throw Error('Incomplete model retirement row.');
        const month=months.findIndex(m=>m===match[1]||m.slice(0,3)===match[1])+1;
        const date=[match[3],String(month).padStart(2,'0'),match[2].padStart(2,'0')].join('-');
        if(!iso(date))throw Error('Invalid public date.');
        for(const [,model] of ids.matchAll(/\x60([^\x60]+)\x60/g)){
            if(!valid(model))throw Error('Invalid model identifier.');
            if(dates.has(model)&&dates.get(model)!==date)throw Error('Ambiguous public date.');
            dates.set(model,date);
        }
    }
    if(!dates.size) throw Error('No dated model rows recognized.');
    return Object.fromEntries(dates);
}

async function publicText(name) {
    const response=await fetch('https://developers.openai.com/api/'+name,{
        signal:AbortSignal.timeout(9000),redirect:'error',credentials:'omit'});
    if(!response.ok)throw Error('Source unavailable.');
    let size=0;
    const chunks=[];
    for await(const chunk of response.body) {
        size+=chunk.length;
        if(size>4*1024*1024)throw Error('Public metadata exceeded limit.');
        chunks.push(chunk);
    }
    return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
}

export async function watchRecipes({recipes,defer},dir,now=Date.now()) {
    dir??=(await context()).stateDir;
    if(!recipes && !defer)throw Error('Provide recipes or defer an exact model date.');
    return lock(dir,async()=>{
        const file=path.join(dir,noticeFile);
        const old=await json(file,{recipes:[],defer:{}});
        if(recipes){
            if(!Array.isArray(recipes)||recipes.length>512)throw Error('Expected up to 512 recipes.');
            if(recipes.length)reviewRecipes({recipes});
            if(recipes.some(x=>!valid(x.model)||!valid(x.id)))throw Error('Use plain, bounded watch identifiers.');
            old.recipes=recipes.filter(x=>!['historical','example','migration-test'].includes(x.scope)).map(recipe=>{
                const {id,model,region,service_tier,projectTier,endpoint,scope}=recipe;
                if([region,service_tier,projectTier].some(s=>s!=null&&!valid(s))||
                    (endpoint!=null&&!/^\/[a-zA-Z0-9._/-]{1,155}$/.test(endpoint)))throw Error('Use plain tier, region and endpoint names without parameters.');
                return {id,model,region,service_tier,projectTier,endpoint,scope};
            });
            old.version=2;
        }
        if(defer){
            if(!valid(defer.model)||!iso(defer.date)||!Number.isSafeInteger(defer.until)||defer.until<=now||
                !old.recipes.some(x=>x.model===defer.model))throw Error('Use a watched model, exact date and future Unix milliseconds.');
            if(defer.code!=null||defer.id!=null){
                const recipe=old.recipes.find(x=>x.model===defer.model&&x.id===defer.id);
                if(!recipe||!valid(defer.code))throw Error('Use a watched recipe ID and issue code.');
                const key=noticeKey(recipe,defer.code,defer.date);
                const nowActive=Object.entries(old.delays??{}).filter(([,until])=>until>now);
                old.delays={...Object.fromEntries(nowActive),[key]:defer.until};
                if(Object.keys(old.delays).length>2048)throw Error('Too many deferred notices.');
            }else old.defer={...old.defer,[defer.model]:{date:defer.date,until:defer.until}};
        }
        await atomic(file,old);
        return {watched:old.recipes,changedModels:false};
    });
}

const noticeKey=(r,code,date)=>JSON.stringify([r.id,r.model,r.endpoint,r.service_tier,r.projectTier,r.region,code,date]);
// Keep the newest usable observation distinct from a conservative planning
// date. A failed refresh or future clock cannot erase a bundled warning.
const retirementSource=Symbol('Legatus retirement source');
function datesFor(model,cache,now){
    const bundledDate=bundledShutdown(model);
    const observed=Object.hasOwn(cache?.dates??{},model)?cache.dates[model]:null;
    const publicDate=iso(observed)?observed:null;
    const observedAt=Number.isSafeInteger(cache?.at)&&cache.at>0?cache.at:null;
    const freshness=!publicDate?(observed==null?'missing':'invalid') :
        !observedAt?'undated':observedAt>now?'future':cache.error?'refresh-failed':
        !current(observedAt,now,2*day)||bundledDate&&observedAt<Date.parse(retirementSnapshot)?'stale':'fresh';
    const fresh=freshness==='fresh';
    const effectiveDate=fresh?publicDate:bundledDate;
    const warningDate=effectiveDate&&bundledDate?([effectiveDate,bundledDate].sort()[0]):effectiveDate;
    return {snapshot:retirementSnapshot,bundledDate,publicDate,observedAt,
        freshness,conflict:!!(publicDate&&bundledDate&&publicDate!==bundledDate),
        source:fresh?'public':bundledDate?'bundled':publicDate?'last-known':'unknown',effectiveDate,warningDate};
}

export function planningDates(plan) {
    return plan[retirementSource]??datesFor(plan.model,null,Date.now());
}

export async function modelWarnings(dir,cache,now=Date.now()) {
    const watch=await json(path.join(dir,noticeFile),{recipes:[]});
    const fresh=current(cache?.at,now,2*day)&&cache.at>0&&!cache.error;
    if(!Array.isArray(watch.recipes)||watch.recipes.length>512||![undefined,2].includes(watch.version))
        throw Error('Bad watchlist.');
    const checked=watch.recipes.length?reviewRecipes({recipes:watch.recipes,asOf:new Date(now).toISOString()}).recipes:[];
    const rows=watch.recipes.map((recipe,index)=>{
        const {id,model}=recipe;
        if(!valid(model)||!valid(id))throw Error('Bad watchlist.');
        const issues=checked[index].issues.slice();
        const evidence=datesFor(model,cache,now);
        const date=evidence.effectiveDate??evidence.publicDate;
        if(date){
            const at=issues.findIndex(x=>x.code==='model');
            const change={...issues[at],code:'model',date,zone:'Z',source:evidence.source,retirementEvidence:evidence,
                timing:!evidence.effectiveDate?'unknown':now>=Date.parse(date+'T00:00:00Z')?'date-reached':'scheduled'};
            if(at>=0)issues[at]=change;else issues.unshift(change);
        }
        const notices=issues.map(issue=>{
            const key=noticeKey(recipe,issue.code,issue.date);
            const legacy=issue.code==='model'?watch.defer?.[model]:null;
            return {...issue,source:issue.source??'bundled',
                deferred:issue.timing==='scheduled'&&(watch.delays?.[key]>now||Boolean(legacy?.date===issue.date&&legacy.until>now))};
        });
        const main=notices.find(x=>!x.deferred)??notices[0];
        return {id,model,notices,incompleteContext:watch.version!==2,
            date:main?.date??null,source:main?.source??'unknown',state:main?.timing??'unknown',deferred:main?.deferred??false};
    });
    return {fresh,rows};
}

export async function withLifecycle(input,dir,now=Date.now()) {
    dir??=(await context()).stateDir;
    const data=await json(path.join(dir,'cache.json'),{}).catch(()=>({}));
    const watch=data.platform;
    function enrich(plan){
        if(!valid(plan?.model))return plan;
        const evidence=datesFor(plan.model,watch,now);
        // Keep explicit observations (including a reported null) intact.
        // Never promote untrusted JSON to evidence from a local cache refresh.
        return {...plan,[retirementSource]:evidence,
            ...(!Object.hasOwn(plan,'modelObservation')&&evidence.source==='public'?
                {modelObservation:{id:plan.model,shutdown_date:evidence.effectiveDate}}:{})};
    }
    return Array.isArray(input?.requests)&&input.requests.length<=10000?
        {...input,requests:input.requests.map(enrich)}:enrich(input);
}

// Discover read contracts, never call a newly seen endpoint on a name match.
export function discoverFunding({tools=[],schema={},cli='',sdk='',index='',version='unknown',cliVersion=version}) {
    const descriptors=[];
    for(const t of tools)descriptors.push({...t,surface:'mcp',version:t?.version??version});
    const fields=['remaining','organization','currency','asOf'];
    for(const [route,op] of Object.entries(schema?.paths??{})){
        if(!/^\/(?:v1\/)?organization\/api_credit_balance$/.test(route)||!op?.get)continue;
        const payload=op.get.responses?.['200']?.content?.['application/json']?.schema;
        if(payload)descriptors.push({name:'get_organization_api_credit_balance',surface:'plugin',version:schema.version??version,
            annotations:{readOnlyHint:true},outputSchema:payload});
    }
    const candidates=balanceCapabilities(descriptors).candidates.map(c=>c.surface==='plugin'?{...c,surface:'api'}:c);
    const hints=[];
    for(const [surface,text] of Object.entries({cli,sdk,api:index})){
        if(/\b(?:organization[ _./-]+(?:api[ _./-]+)?credit[ _./-]+balance|remaining api credits?|apiCreditBalance)\b/i.test(text))
            hints.push({surface,version:surface==='cli'?cliVersion:version,reason:'check-read-contract'});
    }
    return {candidates,hints,required:fields,automaticInvocation:false};
}

async function localSources(dir,now,safe){
    const host=await safe('connector',async()=>{
        const data=await json(path.join(dir,'funding-tools.json'));
        if(exactZonedTime(data.observedAt)==null||!current(Date.parse(data.observedAt),now)||!valid(data.version)||!Array.isArray(data.tools)||data.tools.length>256)throw Error();
        return data;
    },{tools:[]});
    const schema=await safe('schema',async()=>{
        const input=await json(path.join(dir,'funding-api.json'));
        if(exactZonedTime(input.observedAt)==null||!current(Date.parse(input.observedAt),now)||!valid(input.version))throw Error();
        return input;
    });
    return {host,schema};
}

export async function localCapabilities(dir,now=Date.now()) {
    const {host,schema}=await localSources(dir,now,async(_key,fn,fallback='')=>{
        try{return await fn();}catch{return fallback;}
    });
    return discoverFunding({tools:host.tools,version:host.version,schema}).candidates.map(c=>({...c,
        readOnly:true,scope:'organization',meaning:'remaining-api-credit',fields:['remaining','organization','currency','asOf']}));
}

// Cached public/SDK hints are bounded by their own clock. Local contracts can
// be withdrawn sooner. Re-read those without network, CLI execution or writes.
export async function reconcileFunding(dir,cached,now=Date.now()){
    if(!current(cached?.checked,now))return {funding:null,changed:false};
    const reports={...cached.reports};
    const {host,schema}=await localSources(dir,now,async(key,fn,fallback='')=>{
        try{const value=await fn();reports[key]='checked';return value;}
        catch{reports[key]='unavailable';return fallback;}
    });
    const {candidates}=discoverFunding({tools:host.tools,version:host.version,schema});
    const versions={...cached.versions,connector:host.version,api:schema?.version};
    const changed=!isDeepStrictEqual(candidates,cached.candidates)||
        ['api','connector'].some(key=>versions[key]!==cached.versions?.[key])||
        ['connector','schema'].some(key=>reports[key]!==cached.reports?.[key]);
    return {funding:{...cached,candidates,versions,reports,automaticInvocation:false},changed};
}

export async function scanFunding(dir,cliFile,now=Date.now(),read=publicText) {
    const reports={};
    const safe=async(key,fn,fallback='')=>{
        try { const result=await fn(); reports[key]='checked'; return result; }
        catch{reports[key]='unavailable';return fallback;}
    };
    const types=async p=>(await metadataBytes(fileURLToPath(new URL('./agents-sdk/node_modules/openai/'+p,import.meta.url)))).toString();
    // metadataBytes accepts a filesystem path. Resolve package files locally.
    const {host,schema}=await localSources(dir,now,safe);
    const index=await safe('api',()=>read('reference/llms.txt'));
    const sdk=await safe('sdk',async()=>[await types('client.d.ts'),await types('resources/admin/organization/organization.d.ts')].join('\n'));
    let cliVersion='unknown';
    const cli=await safe('cli',async()=>{
        if(!cliFile)throw Error();
        const {execFile}=await import('node:child_process');
        const {promisify}=await import('node:util');
        const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|SystemRoot|WINDIR|HOME|USERPROFILE|TMP|TEMP|LANG|LOCALAPPDATA)$/i.test(k)));
        env.OPENAI_CLI_NO_UPDATE_CHECK='1';
        env.OPENAI_CLI_NO_AUTO_UPDATE='1';
        const run=async flag=>(await promisify(execFile)(cliFile,[flag],{windowsHide:true,timeout:4000,maxBuffer:500000,env})).stdout;
        cliVersion=(await run('--version')).match(/\b\d+\.\d+\.\d+\b/)?.[0]??'unknown';
        return run('--help');
    });
    const discovery=discoverFunding({tools:host.tools,version:host.version,schema,cli,sdk,index,cliVersion});
    const sdkVersion=await safe('sdkVersion',async()=>JSON.parse(await types('package.json')).version,'unknown');
    return {...discovery,hints:discovery.hints.map(h=>h.surface==='sdk'?{...h,version:sdkVersion}:h),
        versions:{cli:cliVersion,sdk:sdkVersion,connector:host.version,api:schema?.version},reports,checked:now};
}

export async function platformRefresh(dir,old,cliFile,now=Date.now(),read=publicText){
    const funding=await scanFunding(dir,cliFile,now,read).catch(()=>({error:'discovery-unavailable',checked:now,candidates:[]}));
    try{
        const dates=retirementTable(await read('docs/deprecations.md'));
        return {dates,at:now,checked:now,funding};
    }catch{
        return {dates:old?.dates??{},at:old?.at??null,checked:now,error:'retirement-source-unavailable',funding};
    }
}
