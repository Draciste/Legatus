import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, writeFile, rm, readFile, copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {existsSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {backupRoot,countLocal,readCount} from '../openai-tokens.mjs';
import {inputLimit,lockedBackup,runtimeRoot} from '../tokenizer-engine.mjs';
import {countPlainText} from '../openai-cli-diagnostics.mjs';
import {discover} from '../openai-workbench.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
const probe='\uFEFFKůň\r\n\0\u2029🇨🇿 <|endoftext|>\n\u200d';
const bytes=Buffer.from(probe);
const o=[5574,42,8328,4259,370,188,318,102,55506,101,55506,123,464,91,419,1440,919,91,523,2524];
const cl=[3305,42,52353,129,230,319,188,378,102,9468,229,101,9468,229,123,83739,8862,728,428,91,397,378,235];
const answers={o200k_base:o,o200k_harmony:o,cl100k_base:cl};

async function scratch(t) {
    const dir=await mkdtemp(path.join(tmpdir(),'legatus-text-'));
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:4}));
    return dir;
}

function invoke(dir,enc,input,name='-',extra={}) {
    return spawnSync(process.execPath,[path.join(root,'openai-workbench.mjs'),'tokens.local',enc,name],
        {cwd:dir,env:{...process.env,LEGATUS_UPDATE_PYTHON:path.join(dir,'missing-python'),...extra},
            encoding:'utf8',input,timeout:30000,windowsHide:true});
}

test('All fallback IDs match independent ordinary-text tiktoken vectors with BOM, controls and special text',async()=>{
    const api=await lockedBackup();
    for(const [enc,ids] of Object.entries(answers)) {
        const c=api.codec(enc);
        assert.deepEqual(c.encode(probe),ids);
        assert.equal(c.count(probe),ids.length);
        assert.notDeepEqual(c.encode(probe.replace('\r','')),ids);
        assert.notDeepEqual(c.encode(probe.slice(1)),ids);
        assert.equal(c.count(''),0);
        assert.deepEqual(c.encode(''),[]);
        assert.notEqual(c.count('hello'),c.count('hel')+c.count('lo'));
    }
});

test('The public local count chooses the locked backup without Python, preserving one exact snapshot and no secret text',async t=>{
    const dir=await scratch(t);
    const name=path.join(dir,'試 ů.txt');
    await writeFile(name,bytes);
    for(const [enc,ids] of Object.entries(answers)) {
        const useFile=enc==='o200k_base';
        const child=invoke(dir,enc,useFile?'different':bytes,useFile?name:'-');
        assert.equal(child.status,0,child.stderr);
        const row=JSON.parse(child.stdout);
        assert.equal(row.encoding,enc);
        assert.equal(row.tokens,ids.length);
        assert.equal(row.bytes,bytes.length);
        assert.equal(row.sha256,sha(bytes));
        assert.equal(row.mode,'ordinary');
        assert.equal(row.source,'gpt-tokenizer');
        assert.equal(row.installation,'direct-locked');
        assert.equal(row.fallbackReason,'tokenizer-interpreter-unavailable');
        for(const k of ['serverRequest','completeRequestCount','includesTools','billedUsage']) assert.equal(row[k],false);
        assert.ok(!child.stdout.includes('Kůň')&&!child.stderr);
    }
    const empty=invoke(dir,'cl100k_base','');
    assert.equal(empty.status,0,empty.stderr);
    assert.equal(JSON.parse(empty.stdout).tokens,0);
    const actions=discover('tokenizer',5,{readOnly:true}).matches;
    assert.deepEqual(actions.slice(0,2).map(m=>m.action),['tokens.local','cli.tokens']);
    assert.equal(actions[0].usesNetwork,false);
    assert.equal(discover('OpenAI CLI tokenizer').matches[0].action,'cli.tokens');
});

test('Invalid Unicode, model guesses and excess bytes fail before either engine can claim a count',async t=>{
    const dir=await scratch(t);
    const invalid=Buffer.from([0xc3,0x28]);
    for(const [enc,body] of [['gpt-4o',bytes],['__proto__',bytes],['o200k_base',invalid]]) {
        const result=invoke(dir,enc,body);
        assert.equal(result.status,1);
        assert.equal(result.stdout,'');
        assert.match(result.stderr,/UTF-8|supported encoding/);
        assert.doesNotMatch(result.stderr,/gpt-tokenizer|fallbackReason/);
    }
    await assert.rejects(countLocal('cl100k_base','\ud800'),/UTF-8/);
    await assert.rejects(countLocal('o200k_base',Buffer.alloc(inputLimit+1)),/32 MiB/);
    await assert.rejects(countLocal('o200k_base',invalid),/UTF-8/);
});

test('Equal length, byte count and encoding cannot rescue a digest substitution, failed process or malformed count',()=>{
    const base={encoding:'o200k_base',bytes:3,sha256:sha('abc')};
    const run=(delta,process={})=>readCount({status:0,stdout:JSON.stringify({...base,tokens:1,version:'0.14.0',...delta}),...process},base);
    assert.equal(run().tokens,1);
    for(const wrong of [{sha256:sha('def')},{bytes:2},{encoding:'cl100k_base'},{tokens:0},{tokens:4},{tokens:1.5},
        {tokens:'1'},{version:''}]) assert.equal(run(wrong).reason,'tokenizer-invalid-result');
    for(const wrong of [{status:1},{signal:'SIGABRT'},{error:{code:'ETIMEDOUT'}},{stdout:'{"tokens":0,"tokens":1}'}]) {
        assert.ok(run({},wrong).reason);
    }
});

test('Backup pin checks reject a changed merge table with identical name, size and version',async t=>{
    const dir=await scratch(t), suffix='node_modules/gpt-tokenizer/';
    const manifest=JSON.parse(await readFile(path.join(root,'tokenizer-files.json')));
    for (const f of ['package.json','package-lock.json',...Object.keys(manifest.files).map(n=>suffix+n)]) {
        await mkdir(path.dirname(path.join(dir,f)),{recursive:true});
        await copyFile(path.join(runtimeRoot,f),path.join(dir,f));
    }
    assert.equal((await lockedBackup(dir)).codec('cl100k_base').count(probe),cl.length);
    const rank=path.join(dir,suffix,'cjs/bpeRanks/cl100k_base.js');
    const before=await readFile(rank), data=Buffer.from(before);
    data[93]^=1;
    await writeFile(rank,data);
    await assert.rejects(lockedBackup(dir),/gpt-tokenizer/);
    await writeFile(rank,before);
    assert.equal((await lockedBackup(dir)).codec('cl100k_base').count(probe),cl.length);
});

test('CLI counts bind all four explicit encodings and can count zero bytes without guessing a model',async()=>{
    for(const encoding of ['o200k_base','cl100k_base','p50k_base','r50k_base']) {
        const reply=await countPlainText({text:'',encoding},async()=>process.execPath,(_file,args,input)=>{
            const out=stdout=>({status:0,stdout});
            if(args[0]==='--version')return out('openai version 1.66.1');
            if(args[0]==='--help')return out('root');
            if(args.includes('--help'))return out('openai tokenizer count\n Count locally via stdin');
            assert.equal(args[args.indexOf('--encoding')+1],encoding);
            assert.equal(input.length,0);
            return out(JSON.stringify({token_count:0,input_bytes:0,encoding}));
        });
        assert.equal(reply.tokens,0);
    }
    await assert.rejects(countPlainText({text:'abc',encoding:'o200k_harmony'}),/encoding/);
    await assert.rejects(countPlainText({text:'a'.repeat(1024**2+1)}),/1 MiB/);
});

test('Empty direct directory can use a versioned backup but damaged pins cannot redirect to a legacy or ancestor copy',async t=>{
    const temp=await scratch(t), direct=path.join(temp,'shallow'), state=path.join(temp,'managed');
    const lock=await readFile(path.join(runtimeRoot,'package-lock.json'));
    const version=JSON.parse(lock).packages['node_modules/openai'].version;
    const legacy=path.join(state,version),selected=legacy+'-'+sha(lock).slice(0,16).toUpperCase();
    await mkdir(path.join(direct,'node_modules'),{recursive:true});
    await mkdir(path.join(temp,'node_modules','gpt-tokenizer'),{recursive:true});
    await writeFile(path.join(direct,'package-lock.json'),lock);
    await assert.rejects(backupRoot(direct,state),/No matching/);
    await mkdir(legacy,{recursive:true});
    await writeFile(path.join(legacy,'package-lock.json'),lock);
    assert.deepEqual(await backupRoot(direct,state),{directory:legacy,installation:'legacy-locked'});
    await mkdir(selected);
    await assert.rejects(backupRoot(direct,state),{code:'ENOENT'});
    await writeFile(path.join(selected,'package-lock.json'),'{}');
    await assert.rejects(backupRoot(direct,state),/No matching/);
    await writeFile(path.join(selected,'package-lock.json'),lock);
    assert.deepEqual(await backupRoot(direct,state),{directory:selected,installation:'versioned-locked'});
    await mkdir(path.join(direct,'node_modules','gpt-tokenizer'));
    assert.deepEqual(await backupRoot(direct,state),{directory:direct,installation:'direct-locked'});
    await assert.rejects(lockedBackup(direct));
});

test('Offline inspection binds the table and known answer to the selected Python and imported tokenizer',async()=>{
    const {verifyTable}=await import('../openai-tokens.mjs');
    const executable=path.join(root,'selected','Scripts',process.platform==='win32'?'python.exe':'python3');
    const python={executable},sdk={installed:'0.14.0',package:path.join(root,'venv','tiktoken')};
    const encoding='o200k_harmony';
    const row={encoding,version:sdk.installed,executable,module:path.join(sdk.package,'__init__.py'),
        tableSHA256:'446a9538cb6c348e3516120d7c08b09f57c36495e2acfffe59a5bf8b0cfb1a2d',
        answer:[24912,27,91,419,1440,919,91,29,5574,370,188]};
    const run=(delta,meta=sdk)=>verifyTable(encoding,{status:0,stdout:JSON.stringify({...row,...delta})},python,meta);
    const good=run({});
    assert.equal(good.state,'verified-sample');
    assert.equal(good.module,row.module);
    assert.equal(good.tableSHA256,row.tableSHA256);
    for(const delta of [{version:'0.14.1'},{encoding:'o200k_base'},{executable:path.join(root,'python3')},
        {module:path.join(root,'different','__init__.py')},{module:'__init__.py'},{answer:row.answer.toReversed()},
        {answer:11},{answer:undefined},{tableSHA256:'0'.repeat(64)}]){
        assert.deepEqual(run(delta),{encoding,state:'unverified',reason:'tokenizer-observation-mismatch'});
    }
    assert.equal(run({},{}).state,'unverified');
    assert.equal(verifyTable(encoding,{status:1,stderr:'tokenizer-cache-corrupt'},python,sdk).reason,'tokenizer-cache-corrupt');
});

test('A slow tokenizer can wait for its parent and consume a multibyte stream larger than the pipe',async t=>{
    const dir=await scratch(t);
    const engine=pathToFileURL(path.join(root,'tokenizer-engine.mjs')).href;
    // Keep the real counter and real byte/ID checks. Only the test peer waits
    // for a parent acknowledgement before it starts to read from the pipe.
    for(const name of ['openai-tokens.mjs','openai-json.mjs'])
        await copyFile(path.join(root,name),path.join(dir,name));
    await mkdir(path.join(dir,'update'));
    await writeFile(path.join(dir,'update','inventory.mjs'),
        'export async function selectedPython(){return {interpreter:null,selected:"fixture"}}');
    await writeFile(path.join(dir,'tokenizer-engine.mjs'),`
        export * from ${JSON.stringify(engine)};
        import {boundedInput,lockedBackup,sha256,decode} from ${JSON.stringify(engine)};
        import {existsSync,writeFileSync} from 'node:fs';
        import {setTimeout as delay} from 'node:timers/promises';
        if(process.argv[2]==='count'){
            writeFileSync('ready','waiting');
            const end=performance.now()+8000;
            while(!existsSync('read')){
                if(performance.now()>end)process.exit(70);
                await delay(20);
            }
            const raw=await boundedInput(process.stdin);
            const impl=await lockedBackup(process.argv[4]);
            const encoding=process.argv[3];
            console.log(JSON.stringify({version:impl.version,encoding,bytes:raw.length,
                sha256:sha256(raw),tokens:impl.codec(encoding).count(decode(raw))}));
        }`);
    const api=await import(pathToFileURL(path.join(dir,'openai-tokens.mjs')));
    const sample=Buffer.from('Tři koně. \ufeff 123,40\u00a0€ / 10 kg «سلام» yes ů 👩‍💻 日本語\r\n<|endoftext|>.'.repeat(24000));
    assert.equal(sample.length,2232000);
    const poll=setInterval(()=>{
        if(existsSync(path.join(dir,'ready'))){
            clearInterval(poll);
            writeFileSync(path.join(dir,'read'),'proceed');
        }
    },20);
    try{
        const result=await api.countLocal('o200k_base',sample);
        assert.equal(result.source,'gpt-tokenizer');
        assert.equal(result.fallbackReason,'tokenizer-interpreter-unavailable');
        assert.equal(result.tokens,888000);
        assert.equal(result.bytes,sample.length);
        assert.equal(result.sha256,sha(sample));
    }finally{clearInterval(poll);}
});
