// An explicit local count must never fall through to a network client.
// The caller supplies one immutable UTF-8 snapshot, never a child command or a model alias.
import {execFile} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {readFile,lstat,access} from 'node:fs/promises';
import {existsSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {selectedPython} from './update/inventory.mjs';
import {parseApiJson} from './openai-json.mjs';
import {runtimeRoot,inputLimit,encodings,knownAnswer,sha256,boundedInput,decode} from './tokenizer-engine.mjs';

const worker = fileURLToPath(new URL('./tokenizer-engine.mjs',import.meta.url));
const pythonHelper = fileURLToPath(new URL('./offline_tokens.py',import.meta.url));
const budget = 120000;
const address = (folder,...parts) => folder && path.isAbsolute(folder) ? path.join(folder,...parts) : null;

function managedSdk() {
    // The same versioned layout as Get-OpenAiRuntime.ps1. For the Node counter a direct
    // installation wins. Never search ancestor node_modules or global npm.
    const {LEGATUS_STATE_DIR,LOCALAPPDATA,XDG_STATE_HOME} = process.env;
    if (LEGATUS_STATE_DIR) return address(LEGATUS_STATE_DIR,'AgentsSdk');
    if (process.platform==='win32') return address(LOCALAPPDATA,'Programs','OpenAI-Local-API','AgentsSdk');
    if (process.platform==='darwin') return address(homedir(),'Library','Application Support','Legatus','AgentsSdk');
    return address(XDG_STATE_HOME,'legatus','AgentsSdk') ?? address(homedir(),'.local','state','legatus','AgentsSdk');
}

export async function backupRoot(direct=runtimeRoot,root=managedSdk()) {
    // An empty node_modules directory can survive a cancelled installation.
    // Once a direct package exists, require that exact copy to pass all pins.
    const exists=async file=>{
        try { await lstat(file);return true; }
        catch(e){if(e.code!=='ENOENT')throw e;return false;}
    };
    if (await exists(path.join(direct,'node_modules','gpt-tokenizer')))
        return {directory:direct,installation:'direct-locked'};
    if (root) {
        const lock=await readFile(path.join(direct,'package-lock.json'));
        const version=parseApiJson(lock.toString('utf8')).packages['node_modules/openai'].version;
        if(!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw Error('Invalid runtime pin.');
        const digest=sha256(lock);
        for (const leaf of [version+'-'+digest.slice(0,16).toUpperCase(),version]) {
            const directory=path.join(root,leaf);
            if(!await exists(directory))continue;
            if(sha256(await readFile(path.join(directory,'package-lock.json')))!==digest)break;
            return {directory,installation:leaf===version?'legacy-locked':'versioned-locked'};
        }
    }
    throw Error('No matching backup installation.');
}

// Keep the event loop responsive while the other process imports the codec.
// An input can exceed the kernel pipe buffer on every supported platform.
async function isolated(file,args,input,timeout) {
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
        /^(?:SystemRoot|WINDIR|TMPDIR|TEMP|TMP|LANG|LC_ALL)$/i.test(k)));
    function* chunks(){
        for(let i=0;i<input.length;i+=65536)yield input.subarray(i,i+65536);
    }
    let child;
    const completion=new Promise(resolve=>{
        child=execFile(file,args,{env,cwd:path.dirname(worker),encoding:'utf8',shell:false,
            timeout,killSignal:'SIGKILL',maxBuffer:8192,windowsHide:true},(error,stdout,stderr)=>{
            const timedOut=error?.killed && error.signal==='SIGKILL';
            resolve({error:timedOut?{code:'ETIMEDOUT'}:error,stdout,stderr,
                status:error?.code??0,signal:error?.signal});
        });
    });
    const sending=child?.stdin ? pipeline(chunks(),child.stdin).then(()=>null,e=>e) : null;
    const [result,sendError]=await Promise.all([completion,sending]);
    // Preserve a specific interpreter/worker fault. Never credit an incomplete send.
    if(sendError&&!result.error)result.error=sendError;
    return result;
}

export function readCount(r, expected) {
    if (r?.error || r?.signal || r?.status!==0) {
        const reason=r?.stderr?.trim();
        if(/^tokenizer-(?:cache-(?:missing|corrupt)|wrong-answer|import-unavailable)$/.test(reason)) return {reason};
        if(r?.error?.code==='ETIMEDOUT') return {reason:'tokenizer-timeout'};
        if(['ENOENT','EACCES','ENOEXEC'].includes(r?.error?.code))return {reason:'tokenizer-interpreter-unavailable'};
        return {reason:'tokenizer-execution-failed'};
    }
    let row;
    try { row=parseApiJson(r.stdout); } catch { /* malformed worker result */ }
    if (!row || row.encoding!==expected.encoding || row.sha256!==expected.sha256 || row.bytes!==expected.bytes ||
        !Number.isSafeInteger(row.tokens) || row.tokens<0 || row.tokens>row.bytes || (row.tokens===0)!==(row.bytes===0) ||
        typeof row.version!=='string' || !/^\d[\w.+-]{0,62}$/.test(row.version)) return {reason:'tokenizer-invalid-result'};
    return {tokens:row.tokens,version:row.version};
}

// Bind the independent Node known answer to the exact Python process, module
// and BPE table. A matching distribution version alone is insufficient.
export function verifyTable(encoding,r,python,sdk) {
    const reject=reason=>({encoding,state:'unverified',reason});
    if (r?.error || r?.signal || r?.status!==0)
        return reject(readCount(r,{}).reason);
    try {
        const observed=parseApiJson(r.stdout);
        const expected=encoding==='cl100k_base'
            ? '223921b76ee99bde995b7ff738513eef100fb51d18c93597a113bcffe865b2a7'
            : '446a9538cb6c348e3516120d7c08b09f57c36495e2acfffe59a5bf8b0cfb1a2d';
        const same=(a,b)=>path.isAbsolute(a) && path.isAbsolute(b) && path.relative(a,b)==='';
        if (observed.encoding===encoding && sdk.installed && sdk.installed===observed.version &&
            same(observed.executable,python.executable) && path.isAbsolute(sdk.package) &&
            same(observed.module,path.join(sdk.package,'__init__.py')) &&
            observed.tableSHA256===expected && knownAnswer(encoding,observed.answer))
            return {encoding,state:'verified-sample',version:observed.version,executable:observed.executable,
                module:observed.module,tableSHA256:expected,answer:observed.answer};
    } catch { /* Treat a damaged or incomplete observation as unverified. */ }
    return reject('tokenizer-observation-mismatch');
}

// Explicit local inspection only. Never copy a user's text into diagnostics.
export async function inspectTables(rows) {
    const python=rows.find(x=>x.name==='Python'),sdk=rows.find(x=>x.name==='tiktoken');
    const {interpreter,cache}=await selectedPython();
    const reason=!interpreter ? 'tokenizer-interpreter-unavailable' :
        !cache ? 'tokenizer-cache-unavailable' :
        !python?.executable ? 'tokenizer-interpreter-unavailable' :
        !sdk?.installed ? 'tokenizer-import-unavailable' : null;
    sdk.encodingChecks=[];
    for(const encoding of encodings){
        if(reason)sdk.encodingChecks.push({encoding,state:'unverified',reason});
        else{
            const r=await isolated(interpreter,['-I','-B','-X','utf8',pythonHelper,cache,encoding,'--table-json'],Buffer.alloc(0),8000);
            sdk.encodingChecks.push(verifyTable(encoding,r,python,sdk));
        }
    }
    sdk.probe='Offline ordinary-text sample for each encoding, separate from installation metadata';
}

export async function countLocal(encoding, data) {
    if (!encodings.includes(encoding)) throw Error('Supply o200k_base, cl100k_base or o200k_harmony, not a model name.');
    if (typeof data==='string' && !data.isWellFormed()) throw Error('Expected well-formed UTF-8 text.');
    if (typeof data!=='string' && !(data instanceof Uint8Array)) throw Error('Expected text or UTF-8 bytes.');
    if (Buffer.byteLength(data)>inputLimit) throw Error('Plain text exceeds 32 MiB.');
    const input=Buffer.from(data);
    try { decode(input); } catch { throw Error('Invalid UTF-8. No token count was attempted.'); }
    const base={encoding,bytes:input.length,sha256:sha256(input),mode:'ordinary',scope:'plain-text-only',
        completeRequestCount:false,includesTools:false,serverRequest:false,billedUsage:false};
    const {interpreter,cache,selected}=await selectedPython();
    const primary=!interpreter ? {reason:'tokenizer-interpreter-unavailable'} :
        !cache ? {reason:'tokenizer-cache-unavailable'} :
        readCount(await isolated(interpreter,['-I','-B','-X','utf8',pythonHelper,cache,encoding,'--stdin-json'],input,budget),base);
    if(!primary.reason) return {...base,source:'tiktoken',selection:selected,...primary};
    let backup,installation;
    try {
        const selectedBackup=await backupRoot();
        const dir=selectedBackup.directory;
        installation=selectedBackup.installation;
        backup=readCount(await isolated(process.execPath,['--max-old-space-size=768',worker,'count',encoding,dir],input,budget),base);
    } catch { backup={reason:'tokenizer-runtime-unavailable'}; }
    if(backup.reason)
        throw Error('tiktoken: '+primary.reason+'. gpt-tokenizer: '+backup.reason+
            '. Check the selected interpreter and cache or repair the locked runtime. No count is available.');
    return {...base,source:'gpt-tokenizer',installation,fallbackReason:primary.reason,selection:selected,...backup};
}

export async function countFile(encoding, filename, localText) {
    if(!encodings.includes(encoding)) throw Error('Expected a supported encoding and a UTF-8 file or - for stdin.');
    if(filename==='-' && process.stdin.isTTY) throw Error('Pipe UTF-8 bytes to stdin or select a file.');
    const data=filename==='-'?await boundedInput(process.stdin):await localText(filename,inputLimit,undefined,true);
    return countLocal(encoding,data);
}

// PowerShell readiness tests the same selection and fallback as tokens.local.
// Status only. No path, token ID, input text or exception crosses this interface.
if(process.argv[2]==='--probe' && process.argv.length===3 && existsSync(process.argv[1]) &&
    realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
    try {
        const row=await countLocal('o200k_base','hello<|endoftext|>\uFEFF\r\n\0');
        if(row.tokens!==11 || row.serverRequest!==false)throw Error();
        process.stdout.write([row.source,row.version,row.selection,row.installation??'primary',row.fallbackReason??'none'].join(' '));
    } catch { process.exitCode=1; }
}
