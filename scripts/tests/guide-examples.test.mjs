import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {resolve,dirname,join,relative,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {checkIndex} from '../render-index.mjs';
import {inspectPins} from '../qualification-portable.mjs';
import {digest} from '../update/core.mjs';
import {fundingReview} from '../openai-funding.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const read=file=>readFileSync(join(root,file),'utf8').replace(/\r\n/g,'\n');
const docs=['README.md','SKILL.md',...readdirSync(join(root,'references')).filter(n=>n.endsWith('.md')).map(n=>'references/'+n)];
const examples=new Map();
for(const doc of docs){
    const text=read(doc);
    const blocks=[...text.matchAll(/<!-- legatus-example ([\w.-]+) -->\n```json\n([\s\S]*?)\n```/g)];
    assert.equal(blocks.length,text.split('<!-- legatus-example ').length-1,doc);
    for(const [,name,body] of blocks){
        assert.ok(!examples.has(name),name);
        examples.set(name,JSON.parse(body));
    }
}

test('published funding examples cross the time and overrun boundaries using the original observations',()=>{
    const now=Date.parse('2026-12-28T10:01:00Z');
    const panel=examples.get('panel'), daily=examples.get('daily');
    const amount=time=>fundingReview(panel,Date.parse('2026-12-16T10:0'+time+':00Z')).organizationBalance;
    assert.equal(amount(1).state,'observed');
    assert.equal(amount(1).remaining,12.5);
    assert.equal(amount(1).freePortion,null);
    assert.equal(amount(6).state,'unknown');
    assert.equal(amount(6).remaining,null);
    assert.match(amount(6).panelIssue,/stale/);
    const atLimit=fundingReview(daily,now);
    assert.equal(atLimit.dailyCoverage.qualification.estimatedTokens,80);
    assert.equal(atLimit.dailyCoverage.state,'estimated-fit');
    assert.equal(atLimit.freeOnly.dispatchAuthorized,false);
    const edge=expectedFinish=>fundingReview({...daily,expectedFinish},now).dailyCoverage;
    assert.equal(edge('2026-12-28T10:04:59.999Z').state,'estimated-fit');
    assert.ok(edge('2026-12-28T10:05:00Z').missing.includes('observation-expires-before-finish'));
    const unlabelled=fundingReview({...daily,panel:{...daily.panel,label:'Offer'}},now);
    assert.equal(unlabelled.organizationBalance.state,'unknown');
    assert.ok(!unlabelled.dailyCoverage.missing.includes('observation-expires-before-finish'));
    assert.equal(fundingReview({...daily,inputTokens:51},now).dailyCoverage.state,'exceeds-allowance');
    assert.equal(fundingReview(daily,now+300000).dailyCoverage.state,'unknown');
    assert.equal(fundingReview({...daily,request:{...daily.request,tools:[{type:'web_search'}]}},now).freeOnly.state,'blocked');
});

test('release examples execute at the CLI with realistic files and discriminating outputs',t=>{
    const dir=mkdtempSync(join(tmpdir(),'Legatus Ž-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const path=join(dir,'request.json');
    const checks={
        'codex.review':v=>{assert.equal(v.turns[0].state,'completed');assert.equal(v.state,'review');
            assert.equal(v.turns[0].items[0].state,'failed');},
        'provider.review':v=>{assert.equal(v.state,'different-route');assert.deepEqual(v.differs,['payer']);assert.equal(v.dispatch,false);},
        'chatkit.review':v=>{assert.ok(v.fresh&&!v.continued);assert.equal(v.state,'review');},
        'webrtc.compare':v=>{assert.equal(v.deltaFirstAudioMs,-100);assert.equal(v.deltaDropoutsPerMinute,6);
            assert.equal(v.sameDeviceReturn,'reported');assert.equal(v.variant.reportedFullWarp,false);},
        'work.plan.preview':v=>{
            assert.equal(v.state,'review');assert.equal(v.dispatch,false);
            assert.ok(v.unresolved.includes('token-forecast'));
            assert.equal(v.inputCounting.api.action,'responses.inputtokens');
            assert.equal(v.costs.subtotalUsd,null);assert.equal(v.context.state,'unverified');
        },
        'work.plan':v=>{assert.equal(v.dispatch,false);assert.equal(v.state,'blocked');assert.ok(v.unresolved.includes('no-guaranteed-free-reservation'));},
        'responses.continue':v=>{assert.equal(v.state,'prepare');assert.equal(v.action,'responses.compact');
            assert.deepEqual(v.request.input,[{role:'user',content:'Remember the label Ž.'}]);},
        'retention.plan':v=>{assert.equal(v.policy,'unknown');assert.equal(v.recommendation,'read-effective-policy');assert.equal(v.authorized,false);},
        'lanes.plan':v=>{assert.equal(v.named,1);assert.equal(v.maximumOutputTokens,192);assert.equal(v.steps.length,2);},
        'automations.preview':v=>{assert.equal(v.mayIncurCharges,true);assert.equal(v.skippedWallTimes,1);
            assert.equal(v.next[0].utc,'2026-03-30T00:30:00.000Z');assert.equal(v.providerDstPolicy,'unverified');},
        'session.audit':v=>{assert.equal(v.publication,'unverified');assert.equal(v.traceRecords,0);},
        'controls.compare':v=>{assert.equal(v.state,'unknown');assert.equal(v.applied,false);},
        'calls.review':v=>{assert.equal(v.termination,'unverified');assert.equal(v.request,'acknowledged');},
        'audio.verify':v=>{assert.equal(v.state,'review');assert.equal(v.structure.validation,'wave-structure');
            assert.equal(v.playback.state,'unavailable');assert.equal(v.contentVerified,false);}
    };
    assert.deepEqual([...examples.keys()].sort(),['daily','panel',...Object.keys(checks)].sort());
    const wave=Buffer.alloc(4844);
    wave.write('RIFF');wave.writeUInt32LE(4836,4);wave.write('WAVEfmt ',8);
    wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);
    wave.writeUInt32LE(24000,24);wave.writeUInt32LE(48000,28);wave.writeUInt16LE(2,32);
    wave.writeUInt16LE(16,34);wave.write('data',36);wave.writeUInt32LE(4800,40);
    writeFileSync(join(dir,'sample.wav'),wave);
    for(const [name,check] of Object.entries(checks)){
        writeFileSync(path,JSON.stringify(examples.get(name)));
        const command=name==='work.plan.preview'?'work.plan':name;
        const result=spawnSync(process.execPath,[join(root,'scripts/openai-workbench.mjs'),command,path],{
            cwd:dir,encoding:'utf8',timeout:30000,env:{...process.env,LEGATUS_UPDATE_MODE:'manual',
                LEGATUS_FFMPEG_EXECUTABLE:join(dir,'no-ffmpeg.exe')}});
        assert.equal(result.status,name==='audio.verify'?1:0,name+' '+(result.stderr??result.error));
        check(JSON.parse(result.stdout));
    }
});

function references(load){
    let fragments=0;
    for(const doc of docs){
        const text=load(doc);
        for(const [,link] of text.matchAll(/\]\(([^ )\n]+)\)/g)){
            if(/^[a-z][\w+.-]*:\/\//i.test(link))continue;
            const [file,fragment]=link.split('#').map(decodeURIComponent);
            const target=file?resolve(dirname(join(root,doc)),file):join(root,doc);
            const local=relative(root,target);
            assert.ok(local&&!local.startsWith('..'),doc+' '+link);
            let dir=root;
            for(const name of local.split(sep)){
                assert.ok(readdirSync(dir).includes(name),doc+' '+link);
                dir=join(dir,name);
            }
            if(!fragment)continue;
            const headings=[...load(local.split(sep).join('/')).matchAll(/^#{1,6}\s+(.+)$/gm)]
                .map(([,s])=>s.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M} _-]/gu,'').replace(/ /g,'-'));
            assert.ok(headings.includes(fragment),doc+' '+link);
            fragments++;
        }
    }
    return fragments;
}

test('published local links target existing files and headings and action metadata is current',()=>{
    const source=read('references/action-index.md');
    assert.deepEqual(checkIndex(source),{actions:289,groups:11});
    assert.throws(()=>checkIndex(source.replace('network','offline')),/regenerate/);
    assert.ok(references(read)>35);
    assert.throws(()=>references(file=>file==='references/workbench.md'?
        read(file).replace('### Select an MCP protocol','### No such section'):read(file)),/select-an-mcp-protocol/);
});

test('each portable package must match its target even if the local lock digest was also replaced',async()=>{
    const version=await inspectPins();
    const meta=JSON.parse(read('scripts/update/verifier-files.json'));
    const entries=Object.keys(meta.node.packages);
    assert.equal(entries.length,6);
    for(const entry of entries){
        const lock=JSON.parse(read('scripts/update/portable-node/package-lock.json'));
        const row=lock.packages['node_modules/'+entry];
        assert.equal(row.version,version);
        row.cpu=entry.endsWith('x64')?['arm64']:['x64'];
        const replaced=Buffer.from(JSON.stringify(lock));
        meta.node.lock=digest(replaced);
        await assert.rejects(inspectPins(async name=>name==='portable-node/package-lock.json'?replaced:
            name==='verifier-files.json'?JSON.stringify(meta):readFileSync(join(root,'scripts/update',name))),e=>
                e.code==='ERR_ASSERTION'&&e.actual?.[0]===row.cpu[0]&&e.expected?.[0]!==row.cpu[0]);
    }
});

test('published counter and Havana examples run offline on the documented inputs',t=>{
    const temp=mkdtempSync(join(tmpdir(),'legatus-guides-'));
    t.after(()=>rmSync(temp,{recursive:true,force:true,maxRetries:5}));
    const invoke=(...args)=>{
        const run=spawnSync(process.execPath,[join(root,'scripts/openai-workbench.mjs'),...args],{
            cwd:root,env:{...process.env,LEGATUS_UPDATE_MODE:'manual',LEGATUS_UPDATE_DIR:temp,
                LEGATUS_UPDATE_PYTHON:join(temp,'missing-python')},
            timeout:45000,encoding:'utf8',windowsHide:true});
        assert.equal(run.status,0,String(run.error??run.stderr));
        return JSON.parse(run.stdout);
    };
    const manual=read('references/dependencies.md');
    const commands=Array.from(manual.matchAll(/^node scripts\/openai-workbench\.mjs (tokens\.local \w+ README\.md)$/gm),m=>m[1]);
    assert.deepEqual(commands.map(x=>x.split(' ')[1]),['o200k_base','cl100k_base','o200k_harmony']);
    assert.ok(read('README.md').includes(commands[0]));
    for(const command of commands){
        const result=invoke(...command.split(' '));
        assert.equal(result.encoding,command.split(' ')[1]);
        assert.equal(result.source,'gpt-tokenizer');
        assert.equal(result.serverRequest,false);
        assert.equal(result.sha256,digest(readFileSync(join(root,'README.md'))));
        assert.equal(result.fallbackReason,'tokenizer-interpreter-unavailable');
    }
    const example=read('references/public-sources.md').split('```json\n')[1].split('\n```')[0];
    const file=join(temp,'preview.json');
    writeFileSync(file,example);
    const preview=invoke('automations.preview',file);
    assert.equal(preview.simulation,true);
    assert.equal(preview.next[0].local,'2026-12-29T14:00');
    assert.equal(preview.next[0].utc,'2026-12-29T18:00:00.000Z');
    assert.equal(preview.zoneRules.provider,'unverified');
    const control=JSON.parse(example);
    control.request.timezone='UTC';
    writeFileSync(file,JSON.stringify(control));
    assert.equal(invoke('automations.preview',file).next[0].utc,'2026-12-29T14:00:00.000Z');
});
