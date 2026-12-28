// Evidence here is local. No second request, code generation or external schema lookup.
import {userAnswer} from './openai-response-dialogue.mjs';
import {videoShape,mediaUrl} from './openai-media-values.mjs';
import { parseApiJson, exactZonedTime } from './openai-json.mjs';
import { isDeepStrictEqual } from 'node:util';

const id=v=>typeof v==='string' && /^[A-Za-z0-9._-]{1,256}$/.test(v);
const time=value=>typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,19)===value.slice(0,19);

export function lifecycle(model,now=Date.now()){
    const date=model.shutdown_date;
    if(date==null) return {model:model.id,state:date===null?'no-date-announced':'unknown'};
    if(typeof date!=='string'||!time(date+'T00:00:00Z')) return {model:model.id,state:'invalid-date'};
    return {model:model.id,shutdownDate:date,state:date<=new Date(now).toISOString().slice(0,10)?'date-reached':'scheduled'};
}

export function evaluationEvidence(e,session,goal,turn){
    if(!id(session)||!id(goal)||!id(e?.id)||!id(e.turn_id)||
        ['agent.session.turn','agent.session','response'].includes(e.object)||e.session_id!==session||e.outcome_id!==goal||
        (turn!=null && e.turn_id!==turn)||!Number.isInteger(e.iteration)||e.iteration<1||e.iteration>10||
        !['queued','in_progress','completed','interrupted','failed'].includes(e.status)||
        (e.status==='completed'? e.error!=null||!['pass','needs_revision'].includes(e.verdict):e.verdict!=null))
        throw Error('Inconsistent evaluation identity, iteration, status or verdict.');
    return {sessionId:session,outcomeId:goal,turnId:e.turn_id,evaluationId:e.id,iteration:e.iteration,
        state:e.status==='completed'?e.verdict:e.status,artifactVerified:false};
}

export function outcomePolicy(events){
    let target;
    for(const ev of Array.isArray(events)?events:[]){
        if(ev?.type==='agent.session.input.clear_outcome') target=undefined;
        if(ev?.type!=='agent.session.input.set_outcome') continue;
        const o=ev.outcome;
        if(!id(o?.model)||!(typeof o.input==='string'?o.input.trim():Array.isArray(o.input)&&o.input.length)||
            !Number.isInteger(o.max_iterations)||o.max_iterations<1||o.max_iterations>10)
            throw Error('An outcome needs a model, criteria and max_iterations from 1 to 10.');
        target={maxIterations:o.max_iterations};
    }
    return target;
}

// A configured goal can outlive a turn. Only bind a verdict to a completed,
// observed main turn. Explicitly resuming midway requires a scoped GET.
export function outcomeTracker(target){
    let goal, completed, evaluation, cleared=false, iteration=0;
    const finished=new Map(), consumed=new Set(), goals=new Set();
    return {
        waiting(){return !cleared && Boolean(goal||target);},
        observe(event,session,terminalTurn,receipt){
            if(event.type==='agent.session.outcome.set'){
                if(!id(event.outcome_id)||!id(session)||event.session_id!==session) throw Error('Missing outcome identity.');
                if(event.outcome_id===goal&&!cleared) return;
                if(goals.has(event.outcome_id)) throw Error('A previous outcome cannot be reopened by a delayed event.');
                goals.add(event.outcome_id);
                if(goal||cleared) target=undefined;
                goal=event.outcome_id; completed=evaluation=undefined; iteration=0; cleared=false;
                receipt.evaluation={outcomeId:goal,state:'pending',artifactVerified:false,...target};
            } else if(event.type==='agent.session.outcome.cleared'){
                if(event.outcome_id!==goal||!goal||event.session_id!==session) throw Error('Unbound outcome clearance.');
                cleared=true;
                receipt.evaluation={outcomeId:goal,state:'cleared',artifactVerified:false};
                return 'cleared';
            } else if(terminalTurn && this.waiting()){
                if(event.type!=='agent.session.turn.completed') return 'turn-incomplete';
                const turn=event.turn_id??event.turn?.id;
                if(!id(turn)||consumed.has(turn)||completed && completed!==turn)
                    throw Error('A verdict needs a fresh, unambiguous main turn.');
                completed=turn;
            } else if(event.type.startsWith('agent.session.outcome.evaluation.')){
                const phase=event.type.split('.').at(-1);
                if(phase==='completed' && event.error!=null)
                    throw Error('A completion error contradicts the verdict.');
                const prior=finished.get(event.evaluation?.id);
                // Deduplicate the full verdict, not a projection that discards feedback.
                if(prior && event.session_id===session && event.turn_id===prior.turn_id &&
                    (event.outcome_id==null || event.outcome_id===prior.outcome_id) &&
                    phase===prior.status && isDeepStrictEqual(prior,event.evaluation)) return;
                if(!goal||cleared||!completed||event.turn_id!==completed||event.session_id!==session||
                    (event.outcome_id!=null && event.outcome_id!==goal)) throw Error('Reconcile this evaluation using its session and outcome IDs.');
                const row=evaluationEvidence(event.evaluation,session,goal,completed);
                if(prior || evaluation && (evaluation.evaluationId!==row.evaluationId || evaluation.iteration!==row.iteration) ||
                    row.iteration!==iteration+1 || row.iteration>(target?.maxIterations??10) ||
                    (['started','heartbeat'].includes(phase)? !['queued','in_progress'].includes(row.state):phase!==event.evaluation.status))
                    throw Error('Conflicting or out-of-order outcome evaluation.');
                receipt.evaluation={...row,...target};
                if(['queued','in_progress'].includes(row.state)){ evaluation=row; return; }
                finished.set(row.evaluationId,structuredClone(event.evaluation));
                consumed.add(completed);
                completed=undefined;
                iteration=row.iteration;
                evaluation=undefined;
                if(row.state==='needs_revision' && target && iteration<target.maxIterations) return;
                return row.state;
            }
        }
    };
}

// JSON values have no signed zero, prototype identity or ordering of object keys.
function equalJson(a,b){
    if(a===b) return true;
    if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b)) return false;
    const keys=Object.keys(a);
    return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k)&&equalJson(a[k],b[k]));
}

function checkSchema(value,schema,budget={left:4096},depth=0){
    if(--budget.left<0||depth>32||!schema||typeof schema!=='object'||Array.isArray(schema)) return null;
    const keys=['type','title','description','properties','additionalProperties','required','items','enum','const'];
    if(Object.keys(schema).some(k=>!keys.includes(k))) return null;
    const types=Array.isArray(schema.type)?schema.type:[schema.type];
    const valid={number:Number.isFinite,integer:Number.isSafeInteger,string:x=>typeof x==='string',
        boolean:x=>typeof x==='boolean',null:x=>x===null,array:Array.isArray,
        object:x=>x!==null&&typeof x==='object'&&!Array.isArray(x)};
    if(!types.length||types.some(t=>!Object.hasOwn(valid,t))) return null;
    if(types.includes('integer')&&!types.includes('number')&&Number.isInteger(value)&&!Number.isSafeInteger(value)) return null;
    if(!types.some(t=>valid[t](value))) return false;
    if('const' in schema&&!equalJson(value,schema.const)) return false;
    if('enum' in schema){
        if(!Array.isArray(schema.enum)) return null;
        if(!schema.enum.some(x=>equalJson(x,value))) return false;
    }
    if(valid.object(value)){
        const props=schema.properties??{};
        if(!valid.object(props)||schema.additionalProperties!==false||!Array.isArray(schema.required)||
            schema.required.some(k=>typeof k!=='string'||!Object.hasOwn(props,k))) return null;
        if(schema.required.some(k=>!Object.hasOwn(value,k))) return false;
        for(const [key,v] of Object.entries(value)){
            if(!Object.hasOwn(props,key)) return false;
            const result=checkSchema(v,props[key],budget,depth+1);
            if(result!==true) return result;
        }
    }
    if(Array.isArray(value)) for(const v of value){
        const result=checkSchema(v,schema.items,budget,depth+1);
        if(result!==true) return result;
    }
    return true;
}

// A pending call can be correctly linked yet carry invalid arguments. Check
// the request's contract first. Never authorize execution from an echoed schema.
function observeFunctionArguments(receipt,response,params,output){
    if(!output.some(item=>item?.type==='function_call'))return;
    const echo=params.tools===undefined&&['responses.retrieve','responses.multiagent.retrieve'].includes(receipt.action);
    const tools=echo?response.tools:params.tools;
    const history=Array.isArray(params.input)?params.input:[];
    const changes=history.filter(item=>item?.type==='configuration_update'&&item.tools!=null);
    const additions=history.filter(item=>item?.type==='additional_tools'&&Array.isArray(item.tools));
    if(!Array.isArray(tools)&&!changes.length&&!additions.length)return;
    const declared=new Map();
    const add=(tool,namespace)=>{
        if(tool?.type!=='function'||typeof tool.name!=='string')return;
        const key=JSON.stringify([namespace,tool.name]);
        declared.set(key,declared.has(key)?null:tool);
    };
    for(const t of [...(Array.isArray(tools)?tools:[]),...additions.flatMap(x=>x.tools)]){
        if(t?.type==='namespace'&&typeof t.name==='string'&&Array.isArray(t.tools))
            for(const nested of t.tools)add(nested,t.name);
        else add(t,null);
    }
    const items=[],budget={left:4096};
    let total=0,review=false;
    for(const [index,c] of output.entries()){
        if(c?.type!=='function_call')continue;
        if(++total>64){review=true;continue;}
        const tool=declared.get(JSON.stringify([c.namespace??null,c.name]));
        let state=tool===null?'ambiguous':!tool?'undeclared':tool.strict===true?'unsupported':'not-strict';
        // A later tool replacement may refer to a definition absent from
        // this request. A same-name older declaration is not authoritative.
        if(changes.length)state='requires-effective-tools';
        else if(tool?.strict===true&&tool.parameters!=null){
            try{
                const match=checkSchema(parseApiJson(c.arguments),tool.parameters,budget);
                state=match===null?'unsupported':match?'matches-checked-subset':'mismatch';
            }catch{state='invalid-or-unverified-json';}
        }
        const caller=c.caller?.type==='program'?'programmatic':
            c.caller==null||c.caller.type==='direct'?'direct':null;
        const allowed=changes.length||!tool||!caller||!Array.isArray(tool.allowed_callers)?null:tool.allowed_callers.includes(caller);
        if(state!=='matches-checked-subset'||!id(c.call_id)||allowed===false||!caller)review=true;
        items.push({index,callId:id(c.call_id)?c.call_id:null,state,callerAllowed:allowed});
    }
    receipt.functionArguments={state:review?'review':'matches-checked-subset',source:echo?'provider-echo':'request',
        scope:'local-structural-subset',total,omitted:total-items.length,items,approved:false};
}

export function observeResponse(receipt,response,params){
    const output=Array.isArray(response?.output)?response.output:[];
    observeFunctionArguments(receipt,response,params,output);
    const input=Array.isArray(params.input)?params.input:[];
    const clips=input.flatMap(item=>Array.isArray(item?.content)?item.content:[]).filter(p=>p?.type==='input_audio');
    const audioCount=response?.usage?.input_tokens_details?.audio_tokens;
    if(clips.length || audioCount!==undefined){
        const valid=Number.isSafeInteger(audioCount)&&audioCount>=0 && Number.isSafeInteger(response.usage.input_tokens)&&
            response.usage.input_tokens>=audioCount;
        receipt.inputAudio={directParts:clips.length,files:clips.filter(p=>p.file_id!=null).length,
            tokens:valid?audioCount:null,state:audioCount===undefined?'not-reported':!valid?'invalid':
                audioCount>0?'audio-tokens-reported':'no-audio-tokens',contentVerified:false,billing:'unverified'};
    }
    // A GET may echo a contract. Check against it, but mark its origin so
    // consumers with the original request can independently bind the digest.
    const fromEcho=!params.text?.format && ['responses.retrieve','responses.multiagent.retrieve'].includes(receipt.action);
    const format=params.text?.format ?? (fromEcho ? response.text?.format : undefined);
    if(format?.type==='json_schema' && format.strict===true){
        const content=output.filter(userAnswer).flatMap(x=>x.content??[]);
        let state=response.status!=='completed'?'incomplete':content.some(p=>p?.type==='refusal')?'refused':'unverified';
        if(state==='unverified' && content.length===1 && content[0]?.type==='output_text' && typeof content[0].text==='string'){
            try{
                const match=checkSchema(parseApiJson(content[0].text),format.schema);
                state=match===null?'unsupported':match?'matches-checked-subset':'mismatch';
            } catch { state='invalid-or-unverified-json'; }
        }
        receipt.schemaVerification={state,scope:'local-structural-subset',source:fromEcho?'provider-echo':'request'};
    }
    const calls=new Map(), issues=[], deadlines=[], ranges=[];
    let clockCount=0,videoCount=0;
    const videos=inspectVideoCalls(output);
    issues.push(...videos.issues);
    videoCount=videos.reads;
    ranges.push(...videos.ranges);
    const seenDeadlines=new Set();
    let lastDeadline;
    for(const item of output){
        const type=item?.type;
        if(type==='reasoning_deadline'){
            const previous=deadlines.at(-1);
            if(!time(item.deadline)||!['activated','updated','turn_start'].includes(item.reason)||
               !id(item.id)) issues.push('deadline');
            else if((item.id && seenDeadlines.has(item.id)) ||
                    (previous && (item.reason==='activated'||exactZonedTime(item.deadline)<exactZonedTime(previous.deadline)||
                     (previous.reason===item.reason && exactZonedTime(item.deadline)===exactZonedTime(previous.deadline))))) issues.push('deadline-order');
            else {
                if(item.id) seenDeadlines.add(item.id);
                lastDeadline={deadline:item.deadline,reason:item.reason};
                deadlines.push(lastDeadline);
            }
        }
        if(type==='current_time_reminder'&&!time(item.current_time)) issues.push('clock-time');
        if(type!=='clock_call'&&type!=='clock_call_output')continue;
        if(!id(item.call_id)){issues.push('missing-call-id');continue;}
        if(!type.endsWith('_output')){
            if(calls.has(item.call_id)) issues.push('duplicate-call');
            else calls.set(item.call_id,{item});
            continue;
        }
        const ref=calls.get(item.call_id);
        if(!ref||ref.closed||type!==ref.item.type+'_output'){ issues.push('unbound-result');continue; }
        ref.closed=true;
        clockCount++;
        if(!time(item.output)) issues.push('clock-time');
    }
    if([...calls.values()].some(c=>!c.closed)) issues.push('missing-result');
    if(params.reasoning?.experimental?.persistent && !deadlines.length) issues.push('deadline-unobserved');
    if(calls.size||issues.length||deadlines.length||videos.count)
        receipt.toolEvidence={state:issues.length?'review':'observed',issues:[...new Set(issues)],clockCount,videoCount,
            deadlines:deadlines.slice(-4),deadlineCount:deadlines.length,
            currentDeadline:issues.some(x=>x.startsWith('deadline'))?null:lastDeadline??null,
            ...(videos.count?{videoCalls:videos.calls,videoCallsTruncated:videos.count>32,metadataCount:videos.metadata}:{}),
            ranges:ranges.slice(0,32),rangesTruncated:ranges.length>32,fullVideoCoverage:false};
}

// Resolve each metadata/read pair independently. Link *reported* evidence
// only by the same execution and typed source ID. A request may legitimately
// extend past EOF. A returned frame past that point warrants review.
function inspectVideoCalls(output){
    const paired=new Map(), seen=new Map(), sources=new Map(), rows=[], issues=new Set(), ranges=[];
    let reads=0,metadata=0;
    function mark(row,reason){
        row.issues.add(reason);
        issues.add(reason);
    }
    function bindIdentity(row,item){
        if(!id(item.id))return mark(row,'video-identity');
        if(seen.has(item.id)){
            mark(seen.get(item.id),'video-identity');
            mark(row,'video-identity');
        }else seen.set(item.id,row);
    }
    const sourceKey=({file_id,video_id,execution})=>{
        if(execution==='server'&&id(file_id)&&video_id==null)return 'file:'+file_id;
        if(execution==='client'&&id(video_id)&&file_id==null)return 'client:'+video_id;
    };
    for(const item of output) {
        const type=item?.type;
        if(!['video_read_call','video_metadata_call','video_read_call_output','video_metadata_call_output'].includes(type))continue;
        const key=id(item.call_id)?item.call_id:null;
        const prev=key&&paired.get(key);
        const result=type.endsWith('_output');
        if(result&&prev&&!prev.reply&&type===prev.call.type+'_output'){
            prev.reply=item;
            bindIdentity(prev,item);
            continue;
        }
        const row={key,call:item,issues:new Set()};
        rows.push(row);
        if(!key)mark(row,'missing-call-id');
        if(result){
            mark(row,'unbound-result');
            if(prev)mark(prev,'unbound-result');
        } else if(prev){
            mark(row,'duplicate-call');
            mark(prev,'duplicate-call');
        } else if(key)paired.set(key,row);
        bindIdentity(row,item);
    }
    for(const row of rows){
        const {call,reply}=row;
        if(!reply){if(!call.type.endsWith('_output'))mark(row,'missing-result');continue;}
        const key=sourceKey(call);
        row.source=key;
        if(call.execution!==reply.execution||!['server','client'].includes(call.execution))mark(row,'video-execution');
        if(call.error!=null||reply.error!=null||reply.output?.error!=null)mark(row,'video-error');
        if(reply.file_id!=null&&reply.file_id!==call.file_id||reply.video_id!=null&&reply.video_id!==call.video_id)
            mark(row,'video-source');
        if(call.type==='video_read_call'){
            reads++;
            if(!key)mark(row,'video-source');
            continue;
        }
        metadata++;
        if(!key&&(call.file_id!=null||call.video_id!=null))mark(row,'video-source');
        if(!videoShape(reply.output)||[call,reply].some(x=>x.status!==undefined&&x.status!=='completed'))
            mark(row,'video-metadata');
        if(!key||row.issues.size)continue;
        const source=sources.get(key);
        const value=reply.output;
        if(!source){
            sources.set(key,{value,row});
        }else if(['duration_seconds','has_audio','width','height','source_fps'].some(k=>
            source.value[k]!==undefined&&value[k]!==undefined&&source.value[k]!==value[k])){
            mark(row,'video-conflicting-metadata');
            mark(source.row,'video-conflicting-metadata');
        }else if(value.source_fps!==undefined)source.value=value;
    }
    for(const row of rows){
        if(!row.reply||row.call.type!=='video_read_call')continue;
        const {call,reply}=row;
        const {start_seconds:a,end_seconds:b,modalities:requested}=call;
        const {frames,audio}=reply.output??{};
        const hasFrames=Array.isArray(frames)&&frames.length>0;
        const received=[...(hasFrames?['frames']:[]),...(audio?['audio']:[])];
        const validRequest=Array.isArray(requested)&&requested.length>0&&requested.length<=2&&
            new Set(requested).size===requested.length&&requested.every(x=>x==='frames'||x==='audio');
        if(!validRequest||requested.length!==received.length||!requested.every(x=>received.includes(x)))
            mark(row,'video-modality');
        if(call.status!=='completed'||reply.status!=='completed'||!Number.isFinite(a)||a<0||!Number.isFinite(b)||b<=a||
            !received.length||frames!=null&&(!Array.isArray(frames)||frames.some((f,i)=>!Number.isFinite(f?.timestamp_seconds)||
                f.timestamp_seconds<a||f.timestamp_seconds>b||i&&f.timestamp_seconds<=frames[i-1].timestamp_seconds||
                f.image_url!==undefined&&!mediaUrl(f.image_url)))||
            audio!=null&&(!Number.isFinite(audio.start_seconds)||audio.start_seconds<a||audio.start_seconds>b||
                audio.audio_url!==undefined&&!mediaUrl(audio.audio_url))){
            mark(row,'video-result');
            continue;
        }
        const bound=sources.get(row.source);
        if(bound?.row.issues.size)mark(row,'video-conflicting-metadata');
        const meta=bound?.value;
        const latest=hasFrames?frames.at(-1).timestamp_seconds:0;
        if(meta&&latest>meta.duration_seconds)mark(row,'video-frame-past-duration');
        if(meta&&audio&&audio.start_seconds>meta.duration_seconds)mark(row,'video-audio-past-duration');
        if(meta&&audio&&!meta.has_audio)mark(row,'video-audio-absent');
        const count=frames?.length??0;
        if(ranges.length<=32)ranges.push({callId:row.key,source:{fileId:id(call.file_id)?call.file_id:null,videoId:id(call.video_id)?call.video_id:null},
            start:a,end:b,requestedInterval:[a,b],requested:validRequest?requested:null,received,
            frames:count,audio:Boolean(audio),audioStart:audio?.start_seconds??null,
            frameTimes:(frames??[]).slice(0,128).map(f=>f.timestamp_seconds),frameTimesTruncated:count>128,
            observedDuration:null,sourceDuration:meta?.duration_seconds??null,issues:[...row.issues]});
    }
    const calls=rows.slice(0,32).map(r=>({callId:r.key,type:r.call.type,
        execution:['server','client'].includes(r.call.execution)?r.call.execution:null,
        resultObserved:Boolean(r.reply),sourceBound:Boolean(r.source),
        state:r.issues.size?'review':'observed',issues:[...r.issues]}));
    return {issues:[...issues],reads,metadata,ranges,count:rows.length,calls};
}
