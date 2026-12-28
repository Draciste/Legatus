// Compare independent process entry points against a small reviewed key and the full SDK surface.
// Times describe cold local catalogue access only. No credentials or paid requests.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {operationCatalog,operationCatalogueRevision} from './openai-agents.mjs';
import {inspectIndex} from './openai-interface-check.mjs';
import {compactCatalog} from './openai-workbench.mjs';

export function compareInterfaces(){
    const cwd=fileURLToPath(new URL('../',import.meta.url));
    const version=JSON.parse(readFileSync(new URL('./RELEASE.json',import.meta.url))).version;
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(?:OPENAI_|LEGATUS_|NODE_|CODEX_API_KEY|QUALIFICATION_)/i.test(k)));
    Object.assign(env,{LEGATUS_UPDATE_MODE:'manual',LEGATUS_NODE_EXECUTABLE:process.execPath});
    const ms={};
    function measure(name,fn){
        const at=performance.now(),value=fn();
        ms[name]=Math.round(100*(performance.now()-at))/100;
        return value;
    }
    function run(command,args,input){
        const p=spawnSync(command,args,{cwd,input,encoding:'utf8',env,timeout:60000,maxBuffer:8*1024*1024,windowsHide:true});
        assert.ifError(p.error && new Error(p.error.code==='ETIMEDOUT'
            ? command+' exceeded the 60 second interface probe timeout.'
            : command+' interface probe could not start: '+p.error.code,{cause:p.error}));
        if (p.signal) throw Error(command+' interface probe stopped by '+p.signal);
        assert.equal(p.status,0,command+' exited '+p.status+': '+p.stderr.slice(0,200));
        return p.stdout.replace(/^\uFEFF/,'');
    }
    const actions=measure('module',()=>JSON.parse(JSON.stringify(operationCatalog())));
    const provider=inspectIndex(actions,JSON.parse(readFileSync(new URL('./tests/http-routes.json',import.meta.url))));
    const cli=measure('cli',()=>JSON.parse(run(process.execPath,['scripts/openai-agents.mjs','catalog'])));
    const ps=measure('powershell',()=>JSON.parse(run('pwsh',['-NoProfile','-NonInteractive','-File','scripts/openai-agents.ps1','catalog'])));
    const index=new Map(compactCatalog().map(x=>[x.action,x]));
    const flags=['usesNetwork','mutatesRemoteState','startsRemoteWork','credential'];
    const revision=operationCatalogueRevision();
    for(const entry of [ps,cli]){
        assert.equal(entry.version,version);
        assert.equal(entry.catalogueRevision,revision);
        assert.deepEqual(entry.actions,actions);
    }
    for(const [id,facts] of Object.entries(actions)){
        for(const field of flags)assert.equal(index.get(id)?.[field],facts[field],id+' '+field);
        assert.deepEqual(index.get(id).provider,facts.provider,id);
    }
    const cases=[
        ['spusť diagnostiku selhání GitHub Actions','agent.review'],['spusť nezávislou revizi PR','agent.review'],
        ["I would rather you didn't delete files",null],['Cancel batch is off limits',null],
        ['OpenAI CI Diagnosis','agent.prepare'],['OpenAI Code Review','agent.prepare'],
        ['ověř doručení webhooku','webhook.review'],['bez mazání vypiš soubory','files.list'],
        ...['inventory.review','cli.probe','cli.tokens','interfaces.check','interfaces.compare','work.plan','admin.spend.retrieve','admin.projects.spend.retrieve','admin.projects.rates.list',
            'responses.pilot','responses.create','batches.retrieve','live.create','live.video',
            'recipes.watch','funding.scan','costs.collect','cache.compare','remote.recover','agent.review',
            'daybreak.access','webhook.reconcile','audio.estimate','audio.captions','cli.preview'].map(id=>[id,id])
    ];
    const requests=[['initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'qualification',version:'1'}}],
        ...cases.map(([query])=>['tools/call',{name:'find_action',arguments:{query,limit:1}}])];
    const input=requests.map(([method,params],id)=>JSON.stringify({id,method,params,jsonrpc:'2.0'})+'\n').join('');
    const results=measure('mcp',()=>new Map(run(process.execPath,['scripts/openai-workbench-mcp.mjs'],input)
        .trim().split(/\r?\n/).map(line=>{const msg=JSON.parse(line);return [msg.id,msg.result];})));
    assert.equal(results.size,requests.length);
    assert.equal(results.get(0).serverInfo.version,version);
    for(const [i,[q,id]] of cases.entries()){
        const result=JSON.parse(results.get(i+1).content[0].text);
        assert.equal(result.version,version);
        assert.equal(result.catalogueRevision,revision);
        const first=result.matches[0];
        if(id===null){assert.ok(result.matches.every(x=>!x.mutatesRemoteState&&!x.startsRemoteWork&&!['files.delete','batches.cancel'].includes(x.action)),q);continue;}
        assert.equal(first.action,id,q);
        for(const field of flags)assert.equal(first[field],index.get(id)[field],id+' '+field);
        if(id==='remote.recover')assert.equal(first.mcp.available,false);
        if(!actions[id])assert.ok(first.summary?.trim(),id);
    }
    return {os:process.platform,arch:process.arch,node:process.version,version,actions:Object.keys(actions).length,
        provider,probes:cases.length,elapsedMs:ms,scope:'local-catalogue-only',meteredRequests:0};
}
