import assert from 'node:assert/strict';
import test from 'node:test';
import {spawn,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {copyFile,cp,mkdir,mkdtemp,realpath,readdir,readFile,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {nodeSupport,describe,inspectRuntime} from '../update/runtime.mjs';
import {checkQualification} from '../update/process.mjs';
import {portableHome,portableID,portablePath} from '../portable-media.mjs';
import {cacheOf,status as checkStatus} from '../update/cli.mjs';
import {dependencies,stableRelease,lineVersion,stableLine,applyHostInventory} from '../update/inventory.mjs';

const cli=fileURLToPath(new URL('../openai-agents.mjs',import.meta.url));
const dir=fileURLToPath(new URL('../',import.meta.url));
const offline={CI:'1',LEGATUS_UPDATE_MODE:'manual',PATH:'',LEGATUS_UPDATE_PYTHON:'relative',
    LEGATUS_FFMPEG_EXECUTABLE:'relative', ...Object.fromEntries(Object.entries(process.env)
      .filter(([k])=>/^(?:SystemRoot|WINDIR|TMP|TEMP|TMPDIR)$/i.test(k)))};
// These two checks use the real installed readers. Resolve their directory
// before dropping HOME, XDG_DATA_HOME and LOCALAPPDATA. Keep all other
// isolated profiles, optional tools and credentials out of the subprocess.
const mediaProfile=(env=process.env)=>({...offline,DRACISTE_MEDIA_HOME:portableHome(env)});
async function workspace(t) {
    const home=await realpath(await mkdtemp(join(tmpdir(),'legatus-profily-Č-')));
    t.after(()=>rm(home,{recursive:true,force:true}));
    return home;
}
function execute(argv,env=offline) {
    const p=spawnSync(process.execPath,argv,{windowsHide:true,env,encoding:'utf8',timeout:45000,maxBuffer:2**21});
    assert.ifError(p.error);
    assert.equal(p.status,0,p.stderr);
    return JSON.parse(p.stdout);
}

test('Node requirements stay specific to the pinned consumer and release line',()=>{
    for(const [floor,below] of [['22.22.2','22.22.1'],['24.15.0','24.14.99'],['26.0.0','25.9.9']]){
        for(const target of ['verifier','npm12','codexSecurity017']){
            assert.equal(nodeSupport(floor)[target],true);
            assert.equal(nodeSupport(below)[target],false);
        }
    }
    for(const [floor,below] of [['22.23.4','22.23.3'],['24.22.1','24.22.0'],['26.12.1','26.12.0']]){
        assert.equal(nodeSupport(floor).inspector221,true);
        assert.equal(nodeSupport(below).inspector221,false);
    }
    assert.equal(nodeSupport('22.0.0').core,true);
    assert.equal(nodeSupport('22.0.0').npm11,false);
    assert.equal(nodeSupport('27.0.0').codexSecurity017,false);
    assert.equal(nodeSupport('27.0.0').verifier,true);
    assert.equal(nodeSupport('26.0.0-rc.1').verifier,false);
    assert.equal(nodeSupport('22.0.0\n').core,false);
    assert.equal(nodeSupport('21.99.0').core,false);
    assert.equal(describe({name:'PowerShell',installed:'7.3.2'}).meetsLauncherMinimum,process.platform==='win32');
});

test('local inspection works without optional tools or credentials and never asserts account access',async t=>{
    const home=await workspace(t);
    const result=execute([cli,'update','inspect'],{...offline,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,LEGATUS_UPDATE_DIR:home});
    assert.equal(result.process.node,process.versions.node);
    assert.equal(result.process.libuv,process.versions.uv);
    assert.equal(result.process.arch,process.arch);
    assert.notEqual(result.process.pid,process.pid);
    assert.equal(result.scope,'fresh-local-inventory');
    const get=n=>result.dependencies.find(row=>row.name===n);
    assert.equal(get('Node.js').source,process.execPath);
    assert.deepEqual(get('tiktoken').encodingChecks,['o200k_base','cl100k_base','o200k_harmony']
        .map(encoding=>({encoding,state:'unverified',reason:'tokenizer-interpreter-unavailable'})));
    for(const name of ['openai','ajv','saxes','gpt-tokenizer']){
        assert.equal(get(name).required,true);
        assert.equal(get(name).scope,'core');
        assert.equal(get(name).observation,'version-matches');
    }
    for(const name of ['OpenAI CLI','OpenAI Developers / OpenAI Platform']){
        assert.equal(get(name).required,true);
        assert.equal(get(name).scope,'codex-profile');
        assert.equal(get(name).installed,null);
    }
    for(const name of ['Python','PowerShell','FFmpeg','tiktoken','Codex CLI','codex-security','tunnel-client',
        'Daybreak Defense Factory','OpenAI Plugin Eval']){
        assert.equal(get(name).required,false);
        assert.equal(get(name).scope,'feature');
        assert.equal(get(name).installed,null);
    }
    assert.deepEqual(result.account,{authentication:'unverified',permission:'unverified',credits:'unknown',requestSent:false});
    assert.equal(result.locks.length,3);
    const pins=JSON.parse(await readFile(join(dir,'update','verifier-files.json'))).runtime;
    assert.deepEqual(result.installedTree,{state:'verified', packages:Object.keys(pins.packages).length,
        files:Object.values(pins.packages).reduce((sum,p)=>sum+p.files,0)});
    for (const lock of result.locks) assert.equal(lock.matchesReviewedPins,true);
    for(const lock of result.locks){
        assert.equal(lock.state,'pins-consistent');
        assert.equal(lock.sha256,createHash('sha256').update(await readFile(lock.file)).digest('hex'));
    }
    const portable=result.locks.find(l=>l.where==='portable-verifier-node');
    assert.equal(portable.packages.length,6);
    if(['x64','arm64'].includes(process.arch)&&['linux','darwin','win32'].includes(process.platform))
        assert.equal(portable.packages.filter(x=>x.selected).length,1);
    assert.equal(result.dependencies.some(x=>x.latest),false);
});

test('a same-version package with another identity cannot establish a trusted install',async t=>{
    const home=await workspace(t), runtime=join(home,'scripts','agents-sdk');
    await mkdir(join(runtime,'node_modules','gpt-tokenizer'),{recursive:true});
    const manifest=JSON.parse(await readFile(join(dir,'agents-sdk','package.json')));
    await writeFile(join(runtime,'package.json'),JSON.stringify(manifest));
    await writeFile(join(runtime,'node_modules','gpt-tokenizer','package.json'),
        JSON.stringify({name:'another',version:manifest.dependencies['gpt-tokenizer']}));
    const ctx={root:home,stateDir:home};
    const oldEnv=process.env, orig=globalThis.fetch;
    try {
        let calls=0;
        globalThis.fetch=async()=>{calls++;throw Error('offline inspection attempted a refresh');};
        process.env={...offline,HOME:home,USERPROFILE:home,LOCALAPPDATA:home};
        const rows=await dependencies(ctx,{offline:true}), result=await inspectRuntime(ctx,rows);
        const row=n=>rows.find(x=>x.name===n);
        assert.equal(row('gpt-tokenizer').observation,'unverified');
        assert.equal(row('openai').observation,'missing');
        assert.ok(result.next.some(x=>x.name==='gpt-tokenizer'&&/repair/.test(x.action)));
        assert.ok(result.locks.every(x=>x.state==='unverified'));
        assert.equal(calls,0);
    } finally {process.env=oldEnv;globalThis.fetch=orig;}
});

test('runtime qualification checks the loaded entries, lock and independent backup controls',async t=>{
    const [doctor,smoke]=['doctor','qualify'].map(op=>execute([cli,op],mediaProfile()));
    for (const row of [doctor,smoke]) assert.equal(row.portableMedia.dir,portablePath());
    const current=checkQualification(doctor.version,doctor,smoke);
    assert.equal(current.portableMedia.pack,portableID);
    assert.throws(()=>checkQualification(doctor.version,doctor,{...smoke,portableMedia:undefined}),
        {code:'MEDIA_QUALIFICATION_FAILED'});

    // A valid default pack must never mask a missing explicitly selected pack.
    const absent=join(await workspace(t),'missing-音');
    const invalid=spawnSync(process.execPath,[cli,'doctor'],{windowsHide:true,encoding:'utf8',
        timeout:45000,maxBuffer:2**21,env:mediaProfile({DRACISTE_MEDIA_HOME:absent})});
    assert.ifError(invalid.error);
    assert.equal(invalid.status,1,invalid.stderr);
    const rejected=JSON.parse(invalid.stdout);
    assert.equal(rejected.localCode,'MEDIA_REQUIRED');
    assert.equal(rejected.ready,false);
    assert.equal(rejected.portableMedia.dir,join(absent,portableID));
    assert.equal(rejected.portableMedia.ready,false);

    // Keep the first tokenizer-aware qualification contract covered as well.
    const version='0.1.42', a={...doctor,version}, b={...smoke,version};
    const read=()=>checkQualification(version,a,b);
    const {loaded,tokenizerBackup}=read();
    assert.equal(loaded.lockSha256,createHash('sha256').update(await readFile(join(dir,'agents-sdk','package-lock.json'))).digest('hex'));
    for(const [name,x] of Object.entries(loaded.packages)){
        assert.equal(x.loaded,true);
        assert.equal(x.entry,await realpath(x.entry));
        assert.equal(x.version,JSON.parse(await readFile(join(loaded.root,'node_modules',name,'package.json'))).version);
    }
    assert.equal(tokenizerBackup.name,'gpt-tokenizer');
    const reject=(d,s)=>assert.throws(()=>checkQualification(version,d,s),{code:'SDK_QUALIFICATION_FAILED'});
    for(const change of [{name:'other'},{knownAnswers:'skipped'},{integrity:'unverified'},{version:''},{required:false},
        {encodings:['cl100k_base','cl100k_base','o200k_base']},{mode:'special'},{role:'preferred'}]){
        const tokenizerBackup={...a.tokenizerBackup,...change};
        reject({...a,tokenizerBackup},{...b,tokenizerBackup});
    }
    for (const change of [{node:'0.0.1'},{libuv:'invalid'},{platform:'other'},{executable:'other'}, {lockSha256:''},
        {packages:{...a.loaded.packages,ajv:{...a.loaded.packages.ajv,entry:a.loaded.packages.openai.entry}}},
        {packages:{...a.loaded.packages,saxes:{...a.loaded.packages.saxes,loaded:false}}}]){
        const loaded={...a.loaded,...change};
        reject({...a,loaded},{...b,loaded});
    }
    reject({...a,tokenizerBackup:{...tokenizerBackup,version:'0.0.1'}},b);
    reject(a,{...b,loaded:{...loaded,lockSha256:'0'.repeat(64)}});
});

test('live MCP distinguishes in-place replacement, unreadable metadata and a new connection',async t=>{
    const home=await workspace(t), root=join(home,'scripts');
    for(const directory of ['','update','agents-sdk']){
        const target=join(root,directory);
        await mkdir(target,{recursive:true});
        for (const x of await readdir(join(dir,directory),{withFileTypes:true}))
            if (x.isFile() && /\.(?:mjs|json)$/.test(x.name))
                await copyFile(join(dir,directory,x.name),join(target,x.name));
    }
    const open=()=>{
        const child=spawn(process.execPath,[join(root,'openai-workbench-mcp.mjs'),home],{
            env:{...offline,HOME:home,USERPROFILE:home,LEGATUS_UPDATE_DIR:join(home,'state')},windowsHide:true});
        const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
        let id=0,errors='';
        child.stderr.on('data',x=>errors+=x);
        const exited=new Promise(resolve=>child.once('close',resolve));
        return {async read(){
            const ns='io.modelcontextprotocol/';
            const _meta={[ns+'protocolVersion']:'2026-07-28',[ns+'clientCapabilities']:{}};
            child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method:'tools/call',
                params:{name:'update_status',arguments:{},_meta}})+'\n');
            const line=await lines.next();
            assert.ok(!line.done,errors);
            const {result}=JSON.parse(line.value);
            assert.ok(result&&!result.isError,line.value.slice(0,320));
            const status=JSON.parse(result.content[0].text);
            assert.equal(status.clientObservation.pid,child.pid);
            assert.equal(status.clientObservation.process.pid,child.pid);
            assert.equal(relative(status.clientObservation.root,home),'');
            return status;
        },async end(){
            child.stdin.end();
            assert.equal(await exited,0,errors);
        }};
    };
    const first=open();
    let launch;
    try {
        launch=await first.read();
        assert.equal(launch.clientObservation.drift.state,'unchanged');
        const cli=join(root,'openai-agents.mjs');
        await writeFile(cli,'\n// profile\n',{flag:'a'});
        const after=await first.read();
        assert.equal(after.installed,launch.installed);
        assert.deepEqual(after.clientObservation.drift.changed,['scripts/openai-agents.mjs']);
        assert.equal(after.clientObservation.reconnectRequired,true);
        const meta=join(root,'RELEASE.json'), bytes=await readFile(meta);
        await writeFile(meta,'{');
        const missing=await first.read();
        assert.equal(missing.clientObservation.version,launch.installed);
        assert.equal(missing.installed,null);
        assert.equal(missing.clientObservation.reconnectRequired,null);
        await writeFile(meta,bytes);
    } finally { await first.end(); }
    const second=open();
    try {
        const after=await second.read();
        assert.equal(after.clientObservation.reconnectRequired,false);
        assert.equal(after.clientObservation.drift.state,'unchanged');
    } finally { await second.end(); }
});

test('physical dependencies, same-version shadows and modified locks are distinguished locally',async t=>{
    const home=await workspace(t), scripts=join(home,'scripts'), sdk=join(scripts,'agents-sdk');
    const ctx={root:home,stateDir:home}, modules=join(sdk,'node_modules');
    const {inspectSdk}=await import('../update/verifier-cache.mjs');
    await mkdir(scripts);
    await cp(join(dir,'agents-sdk'),sdk,{recursive:true});
    const updater=join(scripts,'update');
    await mkdir(join(updater,'portable-node'),{recursive:true});
    for (const key of ['verifier-files.json','package-lock.json','package.json','portable-node/package-lock.json','portable-node/package.json'])
        await copyFile(join(dir,'update',key),join(updater,key));
    const probe=()=>{
        const result=spawnSync(process.execPath,[cli,sdk],{env:mediaProfile(),windowsHide:true,encoding:'utf8',
            input:'{"action":"doctor"}\n',timeout:45000,maxBuffer:2**21});
        assert.ifError(result.error);
        assert.equal(result.signal,null);
        const row=JSON.parse(result.stdout);
        if (result.status===0 && row.ready===true) assert.equal(row.portableMedia.dir,portablePath());
        return {ok:result.status===0&&row.ready===true,details:result.stdout};
    };
    assert.equal(probe().ok,true);
    for(const [parent,name] of [['ajv','fast-deep-equal'],['saxes','xmlchars']]){
        const child=join(modules,parent,'node_modules',name);
        await cp(join(modules,name),child,{recursive:true});
        const check=probe();
        assert.equal(check.ok,false);
        assert.ok(check.details.includes('Resolved '+name+' is outside'),check.details);
        await assert.rejects(inspectSdk(sdk),{code:'VERIFIER_INCOMPLETE'});
        await rm(join(modules,parent,'node_modules'),{recursive:true});
    }
    const file=join(modules,'ajv','dist','ajv.js');
    const bytes=await readFile(file), changed=Buffer.from(bytes);
    changed[0]^=1;
    await writeFile(file,changed);
    await assert.rejects(inspectSdk(sdk,{schemaOnly:true}),{code:'VERIFIER_INCOMPLETE'});
    await writeFile(file,bytes);
    assert.equal((await inspectSdk(sdk,{schemaOnly:true})).packages,5);
    for (const root of [sdk,updater,join(updater,'portable-node')]){
        const lock=join(root,'package-lock.json'), raw=await readFile(lock);
        const other=JSON.parse(raw);
        const item=Object.values(other.packages).find(p=>p.integrity);
        item.integrity='sha512-'+Buffer.alloc(64,7).toString('base64');
        await writeFile(lock,JSON.stringify(other));
        const obs=await inspectRuntime(ctx,[]);
        const bad=obs.locks.filter(r=>r.state!=='pins-consistent');
        assert.equal(bad.length,1);
        assert.equal(bad[0].file,lock);
        assert.equal(bad[0].matchesReviewedPins,false);
        if(root===sdk) assert.equal(obs.installedTree.state,'unverified');
        await writeFile(lock,raw);
    }
    const original=join(modules,'gpt-tokenizer'), moved=join(home,'other');
    await rename(original,moved);
    await symlink(moved,original,process.platform==='win32'?'junction':'dir');
    await assert.rejects(inspectSdk(sdk),{code:'VERIFIER_UNSAFE_PATH'});
    const linked=probe();
    assert.equal(linked.ok,false);
    assert.match(linked.details,/gpt-tokenizer backup is incomplete/);
    await rm(original);
    await rename(moved,original);
    assert.equal(probe().ok,true);
    assert.equal((await inspectRuntime(ctx,[])).installedTree.state,'verified');
});

test('dependency checks stay on the installed stable line and archive family even after a cached selection',async t=>{
    const candidates=[{version:'v27.0.0-alpha.0.5.0',files:['win-arm64-zip']},
        {version:'v26.15.0',files:['win-arm64-zip','linux-arm64']},
        {version:'v26.15.12',files:['win-arm64-zip','osx-x64-tar']},
        {version:'v26.99.0',files:['linux-x64']},null,{version:'v26.20.0-rc.3',files:['win-arm64-zip']},
        {version:'v26.15.2',files:['win-arm64-zip']},{version:'v24.24.0',files:['win-arm64-zip']}];
    const inspect=(os,cpu,version='26.15.1')=>lineVersion(candidates,version,'node',os,cpu);
    assert.equal(inspect('darwin','x64'),'26.15.12');
    assert.equal(inspect('darwin','arm64'),null);
    assert.equal(inspect('win32','arm64'),'26.15.12');
    assert.equal(inspect('win32','arm64','27.0.0-alpha.0.5.0'),null);
    assert.equal(inspect('win32','arm64','24.1.0'),'24.24.0');
    assert.equal(inspect('linux','arm64'),'26.15.0');
    assert.equal(inspect('linux','x64'),'26.99.0');
    const py=(version,extra={})=>({version:3,name:'Python '+version,is_published:true,pre_release:false,...extra});
    const p=[py('3.12.20',{is_published:false}),py('3.12.19',{pre_release:true}),py('3.12.18a1'),py('3.15.3'),
        py('3.12.11'),py('3.12.2'),py('3.12.14'),py('3.12.17',{name:'Python install manager 3.12.17'})];
    assert.equal(lineVersion(p,'3.12.2','python'),'3.12.14');
    assert.equal(lineVersion(p,'3.13.3','python'),null);
    assert.equal(stableLine('3.15.3','python')('3.12.16'),false);
    assert.equal(stableLine('26.0.0','node')('24.24.0'),false);
    assert.equal(stableLine('26.0.0','node')('26.2.0-rc1'),false);
    const release={tag_name:'v1.66.1',draft:false,prerelease:false};
    assert.equal(stableRelease(release),'1.66.1');
    for (const edit of [{draft:true},{prerelease:true},{tag_name:'action-v1.66.1'},
        {tag_name:'v1.66.1-rc.0'},{tag_name:'x1.66.1'},{tag_name:'v1.1.1.0'}])
        assert.equal(stableRelease({...release,...edit}),null);
    const home=await workspace(t), base=process.env, orig=globalThis.fetch;
    try {
        process.env={...offline,HOME:home,USERPROFILE:home,LOCALAPPDATA:home};
        const url='https://nodejs.org/dist/index.json', now=Date.now();
        const prior={[url]:{value:{latest:'1.0.0'},until:now+5e4}};
        const calls=[];
        globalThis.fetch=async target=>{
            calls.push(target.href);
            return Response.json(target.href===url?candidates:{name:'unrelated',version:'9.9.9'});
        };
        const rows=await dependencies({root:join(dir,'..'),stateDir:home},{now,prior});
        assert.ok(calls.includes(url));
        assert.notEqual(rows.find(r=>r.name==='Node.js').latest,'1.0.0');
        for (const name of ['openai','saxes','ajv','gpt-tokenizer']){
            const row=rows.find(r=>r.name===name);
            assert.equal(row.latest,null);
            assert.match(row.diagnostic,/usable version/);
        }
    } finally {process.env=base;globalThis.fetch=orig;}
});

test('host reports distinguish local installation, current agent exposure, stale evidence and account access',async t=>{
    const home=await workspace(t), file=join(home,'host.json'), config=join(home,'settings.json');
    const root=join(dir,'..'), ctx={root,stateDir:home,local:JSON.parse(await readFile(join(dir,'RELEASE.json'))).version};
    const name='OpenAI Developers / OpenAI Platform', latest='7.8.9', stamp=Date.now();
    const snapshot={observedAt:new Date(stamp).toISOString(),
        components:[{name,present:true,installed:'7.8.8',latest,agentAvailable:false},
            {name:'Daybreak Defense Factory',present:false,agentAvailable:true}]};
    const oldEnv=process.env, orig=globalThis.fetch;
    try {
        process.env={...offline,HOME:home,USERPROFILE:home,LOCALAPPDATA:home};
        globalThis.fetch=()=>{throw Error('offline inspection must not request account or package data');};
        await writeFile(file,JSON.stringify(snapshot));
        await writeFile(config,JSON.stringify({mode:'notify',pin:null,inventory:file}));
        const rows=await dependencies(ctx,{offline:true,now:stamp});
        const found=list=>list.find(x=>x.name===name);
        const info=await inspectRuntime(ctx,rows);
        const row=found(info.dependencies);
        assert.equal(row.installed,null);
        assert.equal(row.observation,'reported-only');
        assert.equal(row.host.present,true);
        assert.equal(row.host.agentAvailable,false);
        assert.equal(row.host.agentSignal,'reported-unavailable');
        assert.equal(row.host.freshness,'fresh');
        assert.equal(found(info.next).action,'check-agent-exposure');
        const other=rows.find(x=>x.name==='Daybreak Defense Factory');
        assert.equal(other.host.present,false);
        assert.equal(other.host.agentSignal,'reported-available');
        assert.equal(other.observation,'not-observed');
        assert.deepEqual(info.account,{authentication:'unverified',permission:'unverified',credits:'unknown',requestSent:false});
        const cache={dependencies:{at:stamp,checked:stamp,value:rows}};
        const corrupt=structuredClone(cache);
        found(corrupt.dependencies.value).host.agentAvailable='false';
        await writeFile(join(home,'cache.json'),JSON.stringify(corrupt));
        assert.deepEqual((await cacheOf(ctx)).cacheIssues,['dependencies']);
        await writeFile(join(home,'cache.json'),JSON.stringify(cache));
        const active=await checkStatus(ctx,await cacheOf(ctx));
        assert.equal(found(active.dependencies).host.agentSignal,'reported-unavailable');
        assert.ok(active.notifications.some(x=>x.name===name&&x.version===latest));
        row.host.observedAt=new Date(stamp-7*86400000).toISOString();
        const old=await checkStatus(ctx,cache);
        assert.equal(found(old.dependencies).host.freshness,'stale');
        assert.equal(found(old.dependencies).host.agentSignal,'unknown');
        assert.equal(found(old.dependencies).observation,'not-observed');
        assert.ok(!old.notifications.some(x=>x.name===name));
        const expired=structuredClone(snapshot);
        expired.observedAt=row.host.observedAt;
        await writeFile(file,JSON.stringify(expired));
        const inspect=await inspectRuntime(ctx,await dependencies(ctx,{offline:true,now:stamp}));
        assert.equal(found(inspect.next).action,'refresh-host-observation');
        row.host.observedAt=snapshot.observedAt;
        await writeFile(config,JSON.stringify({mode:'notify',pin:null,inventory:null}));
        const reset=await checkStatus(ctx,cache);
        assert.equal(found(reset.dependencies).host,undefined);
        assert.equal(found(reset.dependencies).observation,'not-observed');
        assert.ok(!reset.notifications.some(x=>x.name===name));
        for(const agentAvailable of [0,null,'false',{},[]])
            assert.throws(()=>applyHostInventory([{name}],{...snapshot,components:[{name,present:true,agentAvailable}]},file),/agentAvailable/);
        const missing=[{name}];
        applyHostInventory(missing,{...snapshot,components:[{name,present:true}]},file);
        assert.equal(missing[0].host.agentSignal,'unknown');
    } finally {process.env=oldEnv;globalThis.fetch=orig;}
});
