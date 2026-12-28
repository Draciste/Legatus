// Read sanitized client evidence. These records are supplied by the caller.
// No path from a log is opened and no account, client or server is contacted.
import {exactZonedTime as time,parseApiJson} from './openai-json.mjs';

const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const tag=v=>typeof v==='string'&&/^[a-zA-Z0-9][\w.-]{0,189}$/.test(v);
const text=v=>typeof v==='string'&&v.isWellFormed()&&/[^\s\p{C}\p{M}]/u.test(v);
const count=n=>Number.isSafeInteger(n)&&n>=0;
const digest=h=>typeof h==='string'&&/^[0-9a-f]{64}$/.test(h);
const unique=a=>new Set(a).size===a.length;
const origin={evidence:'caller-supplied',dispatch:false,executionAuthorized:false};
const fields=(x,keys)=>obj(x)&&Object.keys(x).every(k=>keys.split(' ').includes(k));
const same=(x,y,keys)=>keys.split(' ').every(k=>x[k]===y[k]);
function need(x){if(!x)throw Error('Use a bounded, sanitized client review with the documented fields.');}

function parseEvents(stream){
    if(typeof stream==='string'){
        need(stream.length<=16*1024*1024);
        const lines=stream.replace(/^\uFEFF/,'').split(/\r?\n/);
        if(lines.at(-1)==='')lines.pop();
        need(lines.length&&lines.length<=20000);
        try{return lines.map(parse=>parseApiJson(parse));}
        catch{throw Error('Invalid Codex JSONL. Keep original event order and unique JSON keys.');}
    }
    need(Array.isArray(stream)&&stream.length>0&&stream.length<=20000);
    return stream;
}

function readBack(change,itemId,plan,checks){
    const row=checks.get(JSON.stringify([itemId,change.path]));
    if(!row)return 'unverified';
    checks.delete(JSON.stringify([itemId,change.path]));
    if(!same(row,plan,'threadId runId')||row.kind!==change.kind||row.readAfter!==true)return 'conflict';
    if(row.kind==='delete')return row.absent===true&&row.complete===true&&
        row.sha256===undefined&&row.expectedSha256===undefined?'reported-match':'unverified';
    if(!digest(row.sha256)||!digest(row.expectedSha256))return 'unverified';
    return row.absent===true||row.sha256!==row.expectedSha256?'conflict':'reported-match';
}

function itemResult(item,plan,checks){
    const {type,status}=item;
    if(['declined','failed','interrupted','cancelled'].includes(status)||type==='error')return 'failed';
    if(status!==undefined&&status!=='completed')return 'unverified';
    if(type==='command_execution')return status!=='completed'||!Number.isSafeInteger(item.exit_code)?'unverified':
        item.exit_code===0?'reported-complete':'failed';
    if(type==='file_change'){
        if(status!=='completed'||!Array.isArray(item.changes)||!item.changes.length)return 'unverified';
        const paths=new Set(),results=[];
        for(const entry of item.changes){
            if(!text(entry?.path)||!['add','update','delete'].includes(entry.kind)||paths.has(entry.path)||
                entry.move_path_uri!=null||entry.path_uri!=null)return 'unverified';
            paths.add(entry.path);
            results.push(readBack(entry,item.id,plan,checks));
        }
        return results.includes('conflict')?'conflict':results.includes('unverified')?'unverified':'reported-match';
    }
    if(type==='agent_message'||type==='reasoning')return text(item.text)?'reported-complete':'unverified';
    if(type==='mcp_tool_call'){
        if(item.error!=null||item.result?.isError===true||item.result?.is_error===true)return 'failed';
        return status==='completed'&&obj(item.result)?'reported-complete':'unverified';
    }
    return 'unverified';
}

export function reviewExec(plan){
    need(fields(plan,'threadId runId exitCode events files')&&tag(plan.threadId)&&tag(plan.runId)&&
        (plan.exitCode===null||Number.isSafeInteger(plan.exitCode)));
    const events=parseEvents(plan.events);
    const files=plan.files===undefined?[]:plan.files;
    need(Array.isArray(files)&&files.length<=10000);
    const checks=new Map();
    for(const f of files){
        need(fields(f,'threadId runId itemId kind path readAfter complete absent sha256 expectedSha256')&&
            tag(f.itemId)&&text(f.path)&&f.path.length<=4096);
        const key=JSON.stringify([f.itemId,f.path]);need(!checks.has(key));checks.set(key,f);
    }
    const torn=new Set(), turns=[], items=new Map();
    let turn,errors=0;
    for(const [i,e] of events.entries()){
        if(!obj(e)||!text(e.type)){torn.add('unknown-event');continue;}
        if(!i&&e.type!=='thread.started'||e.thread_id!==undefined&&e.thread_id!==plan.threadId)torn.add('thread');
        if(e.type==='thread.started'){
            if(i!==0||e.thread_id!==plan.threadId)torn.add('thread');
        }else if(e.type==='error')errors++;
        else if(e.type==='turn.started'){
            if(turn)torn.add('turn-order');
            turn={ordinal:turns.length+1,state:'interrupted',items:[],usage:null};
            turns.push(turn);
        }else if(!turn)torn.add('outside-turn');
        else if(e.type==='turn.failed'||e.type==='turn.completed'){
            turn.state=e.type.slice(5);
            if(turn.state==='completed'&&e.usage!=null){
                const u=e.usage;
                if(count(u.input_tokens)&&count(u.cached_input_tokens)&&count(u.output_tokens)&&
                    u.cached_input_tokens<=u.input_tokens&&['reasoning_output_tokens','cache_write_tokens'].every(k=>u[k]===undefined||count(u[k])))
                    turn.usage={input:u.input_tokens,cached:u.cached_input_tokens,output:u.output_tokens};
                else torn.add('usage');
            }
            turn=null;
        }else if(['item.started','item.updated','item.completed'].includes(e.type)){
            const x=e.item;
            if(!tag(x?.id)||!tag(x.type)){torn.add('item-identity');continue;}
            let item=items.get(x.id);
            if(item&&(item.type!==x.type||item.turn!==turn.ordinal||item.state!=='open'||e.type==='item.started')){
                torn.add('item-order');continue;
            }
            if(!item){
                if(e.type==='item.updated')torn.add('item-order');
                item={id:x.id,type:x.type,turn:turn.ordinal,state:'open'};
                items.set(x.id,item);turn.items.push(item);
            }
            if(e.type==='item.completed')item.state=itemResult(x,plan,checks);
            else if(['declined','failed','interrupted','cancelled'].includes(x.status))torn.add('item-failure');
        }else torn.add('unknown-event');
    }
    if(checks.size)torn.add('unbound-readback');
    if(!turns.length)torn.add('no-turn');
    const outcomes=new Set([...items.values()].map(x=>x.state));
    if(outcomes.has('conflict'))torn.add('readback-conflict');
    const failed=turns.some(t=>t.state==='failed')||plan.exitCode!==null&&plan.exitCode!==0;
    return {...origin,turns,exitCode:plan.exitCode,errors,problems:[...torn],
        state:torn.size?'inconsistent':failed?'failed':turn||outcomes.has('open')||plan.exitCode===null?'interrupted':
            errors||outcomes.has('failed')||outcomes.has('unverified')||!items.size?'review':'reported-complete',
        goalMet:'unverified',balance:'unknown'};
}

// Compare declarations without ever using them to configure the API client.
const providerFields='provider endpoint account payer billing region model capability network';
function route(x){
    if(!providerFields.split(' ').every(k=>tag(x?.[k]))||
        !['openai','aws-bedrock','aws-bedrock-agents','google-cloud'].includes(x.provider)||
        !['public','private-link'].includes(x.network))return false;
    try{return new URL('https://'+x.endpoint).hostname===x.endpoint&&
        x.endpoint.split('.').every(t=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(t));}
    catch{return false;}
}
export function reviewProvider({expected,observed},now=Date.now()){
    need(fields(expected,providerFields)&&route(expected));
    const valid=fields(observed,providerFields+' checkedAt validUntil supported')&&route(observed);
    const differs=valid?providerFields.split(' ').filter(k=>expected[k]!==observed[k]):[];
    const stamp=BigInt(now)*1000000n,at=time(observed?.checkedAt),until=time(observed?.validUntil);
    const current=valid&&at!==null&&until!==null&&at<=stamp&&stamp<until;
    const state=!valid?'unverified':differs.length?'different-route':!current?'unverified':
        observed.supported===false?'unavailable':observed.supported===true?'declared-match':'unverified';
    return {...origin,state,requested:expected,observed:valid?
        Object.fromEntries(providerFields.split(' ').map(k=>[k,observed[k]])):null,
        differs,current,automaticFallback:false,credentialsInherited:false,creditsVerified:false};
}

export function reviewChatKit({expected,opened,resumed,trace}){
    const scope='account project user jobId threadId';
    const match=x=>fields(x,scope)&&same(x,expected,scope);
    need(fields(expected,scope)&&scope.split(' ').every(k=>tag(expected[k])));
    const fresh=match(opened),continued=match(resumed);
    const traceBound=fields(trace,scope+' traceId')&&tag(trace.traceId)&&same(trace,expected,scope);
    return {...origin,fresh,continued,traceBound,grade:'unverified',
        state:fresh&&continued&&(trace===undefined||traceBound)?'bound-as-declared':'review'};
}

function measure(r,scope){
    const measured=x=>Number.isFinite(x)&&x>=0&&x<=Number.MAX_SAFE_INTEGER;
    if(!fields(r,scope+' attempt session startedMs firstAudioMs endMs dropouts features after')||
        !tag(r.attempt)||!tag(r.session)||!scope.split(' ').every(k=>tag(r[k]))||
        !measured(r.startedMs)||!measured(r.endMs)||r.endMs<=r.startedMs||
        (r.firstAudioMs===null?r.dropouts!==null:!measured(r.firstAudioMs)||r.startedMs>r.firstAudioMs||
            r.firstAudioMs>=r.endMs||!count(r.dropouts))||
        !Array.isArray(r.features)||!r.features.every(x=>['dtls13','sped','snap','negotiated-channel'].includes(x))||
        !unique(r.features))return;
    return {firstAudioMs:r.firstAudioMs===null?null:r.firstAudioMs-r.startedMs,
        measuredMs:r.firstAudioMs===null?0:r.endMs-r.firstAudioMs,
        dropouts:r.dropouts,features:r.features,reportedFullWarp:r.features.length===4};
}
export function compareWebRTC({standard,variant,fallback}){
    const scope='device network client model input format';
    const a=measure(standard,scope),b=measure(variant,scope),c=measure(fallback,scope);
    const distinct=(...records)=>['attempt','session'].every(field=>unique(records.map(r=>r[field])));
    const comparable=Boolean(a&&b&&distinct(standard,variant)&&!a.features.length&&standard.after===undefined&&variant.after===undefined&&
        b.features.length&&same(standard,variant,scope));
    const recovered=Boolean(comparable&&c&&c.firstAudioMs!==null&&!c.features.length&&distinct(standard,variant,fallback)&&
        same(standard,fallback,scope)&&fallback.after===variant.attempt&&fallback.startedMs>=variant.endMs);
    const rate=m=>m.dropouts*60000/m.measuredMs;
    const audible=comparable&&a.firstAudioMs!==null&&b.firstAudioMs!==null;
    const rates=audible&&[a,b].every(m=>Number.isFinite(rate(m)));
    return {...origin,state:!comparable?'incomparable':!audible||fallback!==undefined&&!recovered?'review':'observed-pair',
        standard:a??null,variant:b??null,fallback:c??null,sameDeviceReturn:recovered?'reported':'unverified',
        deltaFirstAudioMs:audible?b.firstAudioMs-a.firstAudioMs:null,
        deltaDropoutsPerMinute:rates?rate(b)-rate(a):null,transportAuthenticated:false,causationEstablished:false};
}
