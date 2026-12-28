import test from 'node:test';
import assert from 'node:assert/strict';
import {countPlainText,inspectClients,inspectConfig,inspectInventory} from '../openai-cli-diagnostics.mjs';
import {selectedCompanion} from '../update/inventory.mjs';

const doctor={offline:true,checks:['configuration','transport','api_credential','network'].map((name,i)=>({
    name,status:['ok','ok','warning','skipped'][i],detail:'REDACT'}))};
const auth={offline:true,verified:false,api_credential:{configured:false},profile:{value:'REDACT'}};
const ok=stdout=>({status:0,stdout,stderr:'REDACT'});
const resolver=async()=>process.execPath;
test('CLI health and actual help identify zero-exit warnings, absent credentials and root fallbacks',async()=>{
    assert.equal(inspectConfig(doctor,auth).state,'needs-review');
    const active=structuredClone(doctor);
    active.checks[2].status='ok';
    assert.equal(inspectConfig(active,auth).state,'conflict');
    const config=inspectConfig(active,{...auth,api_credential:{configured:true}});
    assert.equal(config.state,'configured-offline');
    assert.equal(config.verified,false);
    active.checks.push(active.checks[2]);
    assert.equal(inspectConfig(active,auth).state,'unverified');
    const replies={
        '--version':'openai version 1.66.1','--help':'root','doctor --help':'openai doctor [FLAGS]\nOffline by default',
        'auth status --help':'openai auth status\nwithout network access',
        'inventory export --help':'openai inventory export --project-id',
        'doctor --format json':JSON.stringify(doctor),'auth status --format json':JSON.stringify(auth)};
    let n=0;
    const r=await inspectClients({includeCodex:true},{openai:resolver,codex:resolver},(file,args)=>{
        const id=args.join(' ');
        if(id==='--version'&&n++===1)return ok('codex-cli 0.180.0-alpha.5.1');
        if(n===2)return ok(['--help','mcp-server --help'].includes(id)?'Usage: codex [OPTIONS]':'Usage: codex '+args[0]+' [OPTIONS]');
        assert.ok(Object.hasOwn(replies,id));
        return ok(replies[id]);
    });
    assert.equal(r.openai.exits.status,0);
    assert.equal(r.openai.state,'needs-review');
    assert.equal(r.codex.help.mcp,'help-observed');
    assert.equal(r.codex.help['mcp-server'],'root-fallback');
    assert.doesNotMatch(JSON.stringify(r),/REDACT/);
    await assert.rejects(inspectClients({includeCodex:'true'}));
    await assert.rejects(selectedCompanion('../../cmd'));
});

test('Local tokenizer sends bytes on stdin and checks encoding, digital size and status',async()=>{
    const text='Ž🕊い\n';
    const probe=(mutate={})=>countPlainText({text},resolver,(bin,args,input)=>{
        assert.ok(!args.join(' ').includes('Ž'));
        if(args[0]==='--version')return ok('openai version 1.66.1');
        if(args[0]==='--help')return ok('root');
        if(args.includes('--help'))return ok('openai tokenizer count\n Count locally via stdin');
        assert.equal(input.toString(),text);
        return ok(JSON.stringify({token_count:5,input_bytes:10,encoding:'o200k_base',...mutate}));
    });
    assert.equal((await probe()).completeRequestCount,false);
    for(const delta of [{input_bytes:5},{token_count:-1},{token_count:1.5},{encoding:'other'}])
        await assert.rejects(probe(delta),/Unverified/);
    await assert.rejects(countPlainText({text:'\udc00'}),/UTF-8/);
});

test('CLI inventory reconciles independent projects and selected families even on partial process failure',()=>{
    const id='proj_a';
    const one={schema_version:1,scope:{project_id:id},complete:true,families_requested:['project','files'],families:[
        {name:'project',complete:true,pages:1,selected:true,status:'complete',items:[{id}]},
        {name:'files',complete:true,pages:1,selected:true,status:'complete',items:[{id:'file_local',secret:'REDACT'}]}]};
    const plan={projects:[id],families:['project','files'],exitCode:0,report:one};
    assert.equal(inspectInventory(plan).state,'reported-complete');
    const multi={...plan,report:{schema_version:1,projects:[one],discovery:{count:1,status:'explicit'},complete:true}};
    const ok=inspectInventory(multi);
    assert.equal(ok.state,'reported-complete');
    assert.doesNotMatch(JSON.stringify(ok),/REDACT|file_local/);
    for(const mutate of [x=>x.report.projects[0].families[0].items[0].id='proj_other',
        x=>x.exitCode=1,x=>x.report.projects[0].families[0].status='permission_denied',
        x=>x.report.projects[0].families[1].items.push({id:'file_local'}),x=>x.report.projects[0].families.pop(),
        x=>x.report.projects.push(one),x=>x.report.discovery.count=2,x=>x.projects.push('proj_b')]){
        const bad=structuredClone(multi);
        mutate(bad);
        assert.equal(inspectInventory(bad).state,'incomplete');
    }
});
