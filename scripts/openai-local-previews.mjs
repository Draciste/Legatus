// Diagnostic probes only. Never substitute a live request for an unavailable preview.
import {spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parseApiJson} from './openai-json.mjs';
import {selectedCli} from './update/inventory.mjs';

const check=(ok,message)=>{if(!ok)throw Error(message);};
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);

export async function previewCli({action,request},file,run=spawnSync){
    file??=await selectedCli();
    check(file&&path.isAbsolute(file),'Choose a trusted OpenAI CLI installation.');
    const schema=action==='schema.check',count=action==='responses.inputtokens';
    check((schema||count||action==='responses.create')&&object(request),'Choose a supported local preview with one JSON object.');
    const body=JSON.stringify(request);
    check(Buffer.byteLength(body)<=1024*1024,'Narrow the diagnostic request.');
    const dir=await mkdtemp(path.join(tmpdir(),'legatus-preview-'));
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(path|systemroot|windir|lang)$/i.test(k)));
    Object.assign(env,{HOME:dir,USERPROFILE:dir,XDG_CONFIG_HOME:dir,APPDATA:dir,LOCALAPPDATA:dir});
    const invoke=(args,input)=>run(file,args,{cwd:dir,env,input,stdio:['pipe','pipe','pipe'],timeout:10000,
        encoding:'utf8',maxBuffer:2*1024*1024,windowsHide:true});
    try{
        const version=invoke(['--version']);
        const v=version.stdout?.trim().match(/^openai version (\d+\.\d+\.\d+)$/i)?.[1];
        check(version.status===0&&v,'OpenAI CLI not identified.');
        const command=schema?['schema','check']:count?['responses','input-tokens','count']:['responses','create'];
        const help=invoke([...command,'--help']);
        check(help.status===0&&(schema?help.stdout.includes('--file')&&/locally/i.test(help.stdout):
            help.stdout.includes('--dry-run')&&help.stdout.includes('--request-file')),'Local CLI preview unavailable.');
        if(schema)await writeFile(path.join(dir,'schema.json'),body,{flag:'wx',mode:0o600});
        const result=invoke([...command,...(schema?['--file','schema.json']:['--dry-run','--request-file','-']),
            '--format','json'],schema?undefined:body);
        const facts={action,version:v,providerAcceptance:'unverified',dispatched:false};
        if(result.status!==0)return {...facts,state:'check-failed',exitCode:result.status};
        let row;
        try{row=parseApiJson(result.stdout);}catch{throw Error('Unrecognized CLI response.');}
        if(schema){
            check(row.status==='checked'&&row.local_checks==='passed'&&row.structured_outputs==='unchecked',
                'Unrecognized schema check.');
            return {...facts,state:'local-check-passed'};
        }
        check(row.dry_run===true&&row.method==='POST'&&row.path===(count?'/responses/input_tokens':'/responses')&&
              object(row.body),'Missing preview evidence.');
        // Omit values and untrusted key names, even if the CLI supplied an unredacted body.
        const known=['model','input','tools','service_tier','reasoning','stream','store'];
        return {...facts,state:'preview',method:row.method,path:row.path,
            visibleFields:known.filter(k=>Object.hasOwn(row.body,k)),fields:Object.keys(row.body).length};
    }finally{await rm(dir,{recursive:true,force:true,maxRetries:3});}
}

export function estimateAudio({model,clips,response,expectedId}){
    check(model==='gpt-6.3-astra'&&Array.isArray(clips)&&clips.length&&clips.length<=512,
        'Use the supported Responses model and all clips retained in context.');
    let durationMs=0,decoded=0,known=true;
    const issues=[];
    const MiB=1024**2;
    for(const [index,c] of clips.entries()){
        check(object(c)&&Number.isSafeInteger(c.durationMs)&&c.durationMs>0&&c.durationMs<=86400000&&
            ['inline','file','retained','tool'].includes(c.source),'Supply each source and positive recording duration in milliseconds.');
        durationMs+=c.durationMs;
        if(c.durationMs>1200000)issues.push({index,reason:'duration'});
        if(c.decodedBytes==null)known=false;
        else{
            check(Number.isSafeInteger(c.decodedBytes)&&c.decodedBytes>0&&Number.isSafeInteger(decoded+c.decodedBytes),'Invalid decoded byte count.');
            decoded+=c.decodedBytes;
        }
        if(['file','inline'].includes(c.source)){
            if(c.sourceBytes==null)issues.push({index,reason:'unknown-source-size'});
            else{
                check(Number.isSafeInteger(c.sourceBytes)&&c.sourceBytes>0,'Invalid source size.');
                if(c.sourceBytes>(c.source==='file'?100:50)*MiB)issues.push({index,reason:'source-size'});
            }
        }
    }
    if(!known)issues.push({reason:'unknown-decoded-size'});
    if(decoded>64*MiB)issues.push({reason:'decoded-limit'});
    let observation;
    if(response!==undefined) {
        const reported=response?.usage?.input_tokens_details?.audio_tokens;
        const id=typeof expectedId==='string'&&/^resp_[A-Za-z0-9_-]+$/.test(expectedId) && response?.id===expectedId;
        const ok=id&&response.model===model&&response.status==='completed'&&response.object==='response'&&
            Number.isSafeInteger(reported)&&reported>=0 && Number.isSafeInteger(response.usage.input_tokens) && reported<=response.usage.input_tokens;
        observation={state:ok?'compared':'unverified',audioTokens:ok?reported:null,
            deltaFromApproximateContext:ok?reported-Math.ceil(durationMs/100):null,
            basis:'response-input-audio-tokens',clipIdentityVerified:false};
    }
    return {model,durationMs,...(observation?{observation}:{}),approximateContextTokens:Math.ceil(durationMs/100),
        approximateInputPriceUnits:Math.ceil(durationMs/50),includesAudioMultiplier:true,scope:'audio-only-before-cache',
        serviceAcceptance:'unverified',actualCharge:null,issues,
        state:issues.some(i=>!i.reason.startsWith('unknown'))?'over-limit':issues.length?'unknown':'within-supplied-bounds'};
}
