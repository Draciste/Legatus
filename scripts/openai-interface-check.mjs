// Public interface revisions and explicit full reviews cannot enable an
// operation or change the reviewed contract. Never send a project credential.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {parseApiJson} from './openai-json.mjs';

const readJson=name=>parseApiJson(readFileSync(new URL(name,import.meta.url)));
const pin=readJson('./provider-index.json');
const hex=data=>createHash('sha256').update(data).digest('hex');
const check=(x,message)=>{if(!x)throw Error(message);};
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const distinct=a=>new Set(a).size===a.length;
const same=(a,b)=>a.length===b.length&&distinct(a)&&a.every(x=>b.includes(x));
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const rev=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const validUrl=s=>/^https:\/\/(?:developers\.openai\.com\/api\/docs|modelcontextprotocol\.io\/(?:specification|extensions))\/[\w./-]+\.md$/.test(s);
const verbs=new Set(['get','post','patch','delete','put','head','options','trace']);
const key=(method,endpoint)=>method.toUpperCase()+' '+endpoint;

export function interfacePin(){
    return structuredClone(pin);
}
export function providerRoute(name){
    if(Object.hasOwn(pin.routes,name)){
        const [method,path,operationId]=pin.routes[name];
        return {method,path,operationId};
    }
    if(Object.hasOwn(pin.other,name))return {interface:pin.other[name]};
    throw Error('Missing reviewed route for '+name);
}

export function inspectIndex(actions,observed,p=pin){
    const routes=Object.keys(p.routes);
    check(p.format===1&&rev(p.revision)&&digest(p.sha256)&&same(routes.concat(Object.keys(p.other)),Object.keys(actions))&&
        same(routes,Object.keys(observed)),'The reviewed provider index, actions and transport evidence disagree.');
    check(['pricing','models','deprecations','changelog'].every(k=>Object.hasOwn(p.documents,k))&&
        Object.values(p.documents).every(row=>validUrl(row.url)&&digest(row.sha256)),'Invalid provider document index.');
    for(const id of routes){
        const [verb,path,operationId]=p.routes[id];
        const [method,actual]=observed[id].split(' ');
        const segments=path.split('?')[0].split('/'),url=actual.split('?')[0].split('/').slice(1);
        check(method===verb&&verbs.has(method.toLowerCase())&&url[0]==='v1'&&url.length===segments.length&&
            segments.every((x,i)=>!i||x===url[i]||/^\{\w+\}$/.test(x)&&Boolean(url[i]))&&
            (id.startsWith('responses.multiagent.')?path.endsWith('?beta=true'):!path.includes('?'))&&
            typeof operationId==='string'&&operationId.length>0&&actions[id].provider?.operationId===operationId,
            'Reviewed route does not match the observed request for '+id);
    }
    return {revision:p.revision,reviewed:p.reviewed,routes:routes.length,other:Object.keys(p.other).length,
        documentCount:Object.keys(p.documents).length,scope:'local-index-only',network:false};
}

// Compare the full schema graph. Retain reverse links for every operation,
// even with recursive references, array items, composition or shared output.
function references(x,found=new Set()){
    if(!x||typeof x!=='object')return found;
    if(typeof x.$ref==='string'){
        const target=/^#\/components\/([^/]+\/[^/]+)(?:\/|$)/.exec(x.$ref);
        check(target,'Non-local OpenAPI reference.');
        found.add(target[1]);
    }
    for(const value of Object.values(x))references(value,found);
    return found;
}

function unpack(schema){
    check(object(schema)&&/^3\.(?:0|1|2)\.\d+$/.test(schema.openapi)&&schema.info?.title==='OpenAI API'&&
        typeof schema.info.version==='string'&&object(schema.paths)&&Object.keys(schema.paths).length>0&&
        object(schema.components?.schemas)&&Object.keys(schema.components.schemas).length>0,
        'Expected a complete OpenAI OpenAPI document.');
    const graph=new Map(),values=new Map(),ids=new Set(),routes=new Map();
    for(const [group,entries] of Object.entries(schema.components)){
        check(object(entries),'Malformed OpenAPI components.');
        for(const [name,value] of Object.entries(entries)){
            const id=group+'/'+name;
            check(!graph.has(id)&&object(value),'Malformed OpenAPI entry.');
            graph.set(id,references(value));
            values.set(id,value);
        }
    }
    for(const [path,pathItem] of Object.entries(schema.paths)){
        check(path.startsWith('/')&&object(pathItem)&&Object.keys(pathItem).some(x=>verbs.has(x)),'Malformed OpenAPI path.');
        for(const [method,op] of Object.entries(pathItem)){
            if(!verbs.has(method))continue;
            check(object(op)&&typeof op.operationId==='string'&&op.operationId.trim()&&!ids.has(op.operationId)&&
                object(op.responses)&&Object.keys(op.responses).length>0,'Missing or ambiguous operation or output.');
            ids.add(op.operationId);
            const id=key(method,path);
            const params=Object.fromEntries(Object.entries(pathItem).filter(([k])=>!verbs.has(k)));
            const data={...op,...(Object.keys(params).length?{pathItem:params}:{})};
            routes.set(id,op.operationId);
            graph.set(id,references(data));
            values.set(id,data);
        }
    }
    const root=Object.fromEntries(Object.entries(schema).filter(([k])=>!['components','paths'].includes(k)));
    graph.set('document',references(root));
    values.set('document',root);
    for(const refs of graph.values())for(const id of refs)check(graph.has(id),'Unresolved OpenAPI reference.');
    return {graph,values,routes};
}

function diff(a,b,base,list){
    if(Object.is(a,b))return;
    if((object(a)&&object(b))||(Array.isArray(a)&&Array.isArray(b))){
        for(const k of new Set([...Object.keys(a),...Object.keys(b)])){
            const path=base+'/'+k.replaceAll('~','~0').replaceAll('/','~1');
            diff(Object.hasOwn(a,k)?a[k]:undefined,Object.hasOwn(b,k)?b[k]:undefined,path,list);
        }
    }else{
        const type=a===undefined?'added':b===undefined?'removed':'changed';
        const kind=/\/(?:description|summary|title|example|examples)(?:\/|$)/.test(base)?'wording-or-example':
            /\/(?:required|enum|type|format|default|const|unit|minimum|maximum|pattern|oneOf|anyOf|allOf|items|\$ref)(?:\/|$)/.test(base)?'shape':'other';
        if(list.paths.length<48)list.paths.push({path:base,type,kind});
        list.total++;
    }
}
export function compareSpecifications(before,after,p=pin){
    const old=unpack(before),now=unpack(after);
    check(old.routes.size===p.operations,'Reference operation count differs from the reviewed snapshot.');
    const updates=[],touched=new Set();
    for(const id of new Set([...old.values.keys(),...now.values.keys()])){
        const entry={id,total:0,paths:[]};
        diff(old.values.get(id),now.values.get(id),'',entry);
        if(entry.total){
            updates.push({...entry,truncated:entry.paths.length<entry.total});
            touched.add(id);
        }
    }
    const impacted=[];
    for(const [action,[method,path,operationId]] of Object.entries(p.routes)){
        const source=key(method,path);
        check(old.routes.get(source)===operationId,'Wrong reference operation for '+action);
        const seen=new Set(),queue=[source,'document'];
        while(queue.length){
            const id=queue.pop();
            if(seen.has(id))continue;
            seen.add(id);
            for(const g of [old,now])for(const x of g.graph.get(id)??[])queue.push(x);
        }
        const dependencies=[...seen].filter(id=>touched.has(id));
        if(dependencies.length)impacted.push({action,source,dependencies,
            operation:!now.routes.has(source)?'removed':now.routes.get(source)!==operationId?'renamed':'present'});
    }
    return {state:updates.length?'review':'unchanged',operations:now.routes.size,compared:Object.keys(p.routes).length,
        updates,impacted,newBehaviorEnabled:false,serviceVerified:false};
}

const specUrl=sha=>'https://raw.githubusercontent.com/openai/openai-openapi/'+sha+'/openapi.json';
const api='https://api.github.com/repos/openai/';
const latest=api+'openai-openapi/commits?path=openapi.json&per_page=1';
const versions={openai:'https://registry.npmjs.org/openai/latest','openai-cli':api+'openai-cli/releases/latest',
    codex:api+'codex/releases/latest','tunnel-client':api+'tunnel-client/releases/latest'};
async function getBytes(url,fetcher,cap=12*1024*1024){
    const res=await fetcher(url,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(25000),
        headers:{'User-Agent':'Legatus-interface-check','Accept':url.endsWith('.md')?'text/markdown, text/plain':'application/json, text/plain'}});
    if(res.status!==200||res.headers.has('content-range')||!(Number(res.headers.get('content-length'))<=cap)){
        await res.body?.cancel().catch(()=>{});
        throw Error('Source unavailable or partial.');
    }
    let size=0;const bufs=[];
    for await(const buf of res.body){
        size+=buf.length;check(size<=cap,'Source too large.');bufs.push(buf);
    }
    check(size>0,'Empty response.');
    return Buffer.concat(bufs);
}

export const revisionUrl=latest;
export async function specificationChanges(fetcher=fetch,{revisionOnlyIfUnchanged=false,readCatalog}={}){
    const history=parseApiJson(await getBytes(latest,fetcher,1024*1024));
    const sha=history?.[0]?.sha;
    check(Array.isArray(history)&&rev(sha),'Unexpected revision identity.');
    if(revisionOnlyIfUnchanged && sha===pin.revision)
        return {revision:sha,state:'unchanged',scope:'revision-only',impacted:[],newBehaviorEnabled:false,serviceVerified:false};
    const bytes=await getBytes(specUrl(pin.revision),fetcher);
    check(hex(bytes)===pin.sha256,'Reference bytes changed.');
    const fresh=sha===pin.revision?bytes:await getBytes(specUrl(sha),fetcher);
    const baseline=parseApiJson(bytes,{preserveNumbers:true});
    const data=sha===pin.revision?baseline:parseApiJson(fresh,{preserveNumbers:true});
    const comparison=compareSpecifications(baseline,data);
    if(sha!==pin.revision){
        // Exercise the fixed local catalogue and pinned transport cases, never
        // a command, route or assertion obtained from the changed document.
        try{
            const operationCatalog=readCatalog??(await import('./openai-agents.mjs')).operationCatalog;
            const local=inspectIndex(operationCatalog(),readJson('./tests/http-routes.json'));
            const broken=comparison.impacted.filter(item=>item.operation!=='present').map(item=>item.action);
            comparison.routeChecks={scope:'offline-local-contract',tested:local.routes,broken,
                state:broken.length?'operation-mismatch':comparison.impacted.length?'review-fields':'no-mapped-change'};
        }catch{
            comparison.routeChecks={scope:'offline-local-contract',state:'unverified'};
            comparison.state='review';
        }
    }
    return {revision:sha,sha256:hex(fresh),...comparison};
}

export async function inspectUpstream(plan,fetcher=fetch){
    check(keysOnly(plan,['online'])&&plan.online===true,'Explicit online:true required to read public interface sources.');
    const result={checkedAt:new Date().toISOString(),reference:pin.revision,
        newBehaviorEnabled:false,writes:false,serviceVerified:false,documents:{},versions:{}};
    const tasks=[async()=>{
        result.specification=await specificationChanges(fetcher);
    }];
    for(const [name,{url,sha256}] of Object.entries(pin.documents))tasks.push(async()=>{
        result.documents[name]={state:'unverified'};
        check(validUrl(url),'Review the upstream document endpoint.');
        const bytes=await getBytes(url,fetcher);
        const content=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replaceAll('\r\n','\n').trim();
        check(!content.startsWith('<')&&content.length>120&&/^(# |---)/.test(content),'Invalid provider document.');
        const observed=hex(content);
        result.documents[name]={state:observed===sha256?'unchanged':'review',sha256:observed};
    });
    for(const [name,url] of Object.entries(versions))tasks.push(async()=>{
        result.versions[name]={state:'unverified'};
        const data=parseApiJson(await getBytes(url,fetcher));
        const value=name==='openai'?(data.name==='openai'?data.version:null):
            data.draft===false&&data.prerelease===false&&data.html_url?.startsWith(api.replace('api.github.com/repos','github.com')+name+'/releases/tag/')?
                data.tag_name?.replace(/^(?:rust-)?v/,''):null;
        check(/^\d+\.\d+\.\d+$/.test(value),'Unexpected client release.');
        result.versions[name]={state:value===pin.upstream[name]?'unchanged':'review',suggested:value,reviewed:pin.upstream[name]};
    });
    // Per-source failures stay explicit and cannot hide other comparisons.
    await Promise.all(Array.from({length:3},async()=>{
        while(tasks.length){
            const task=tasks.shift();
            try{await task();}catch{ /* initialized or reported below */ }
        }
    }));
    result.specification??={state:'unverified'};
    const states=[result.specification,...Object.values(result.documents),...Object.values(result.versions)].map(r=>r.state);
    return {...result,state:states.includes('unverified')?'incomplete':states.includes('review')?'review':'unchanged',
        counts:Object.fromEntries(['unchanged','review','unverified'].map(s=>[s,states.filter(x=>x===s).length]))};
}

function keysOnly(x,keys){return object(x)&&same(Object.keys(x),keys);}
export function comparePinnedFiles(beforeText,afterText){
    check(hex(beforeText)===pin.sha256,'Use the exact reviewed OpenAPI bytes as reference.');
    return compareSpecifications(parseApiJson(beforeText,{preserveNumbers:true}),parseApiJson(afterText,{preserveNumbers:true}));
}
