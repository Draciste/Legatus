// Evidence here is local. No second request, code generation or external schema lookup.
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
    if(!id(session)||!id(goal)||!id(e?.id)||!id(e.turn_id)||e.session_id!==session||e.outcome_id!==goal||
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
    const finished=new Map();
    return {
        waiting(){return !cleared && Boolean(goal||target);},
        observe(event,session,terminalTurn,receipt){
            if(event.type==='agent.session.outcome.set'){
                if(!id(event.outcome_id)||!id(session)||event.session_id!==session) throw Error('Missing outcome identity.');
                if(event.outcome_id===goal) return;
                if(goal||cleared) target=undefined;
                goal=event.outcome_id; completed=evaluation=undefined; iteration=0; cleared=false; finished.clear();
                receipt.evaluation={outcomeId:goal,state:'pending',artifactVerified:false,...target};
            } else if(event.type==='agent.session.outcome.cleared'){
                if(event.outcome_id!==goal||!goal||event.session_id!==session) throw Error('Unbound outcome clearance.');
                cleared=true;
                receipt.evaluation={outcomeId:goal,state:'cleared',artifactVerified:false};
                return 'cleared';
            } else if(terminalTurn && this.waiting()){
                if(event.type!=='agent.session.turn.completed') return 'turn-incomplete';
                completed=event.turn_id??event.turn?.id;
            } else if(event.type.startsWith('agent.session.outcome.evaluation.')){
                if(!goal||cleared||!completed||event.turn_id!==completed||event.session_id!==session||
                    (event.outcome_id!=null && event.outcome_id!==goal)) throw Error('Reconcile this evaluation using its session and outcome IDs.');
                const row=evaluationEvidence(event.evaluation,session,goal,completed);
                const phase=event.type.split('.').at(-1);
                const prior=finished.get(row.evaluationId);
                if(prior && isDeepStrictEqual(prior,row) && phase===event.evaluation.status) return;
                if(prior || evaluation && (evaluation.evaluationId!==row.evaluationId || evaluation.iteration!==row.iteration) ||
                    row.iteration!==iteration+1 || row.iteration>(target?.maxIterations??10) ||
                    (['started','heartbeat'].includes(phase)? !['queued','in_progress'].includes(row.state):phase!==event.evaluation.status))
                    throw Error('Conflicting or out-of-order outcome evaluation.');
                receipt.evaluation={...row,...target};
                if(['queued','in_progress'].includes(row.state)){ evaluation=row; return; }
                finished.set(row.evaluationId,row);
                iteration=row.iteration;
                evaluation=undefined;
                if(row.state==='needs_revision' && target && iteration<target.maxIterations) return;
                return row.state;
            }
        }
    };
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
    if(!types.some(t=>valid[t](value))) return false;
    if('const' in schema&&!isDeepStrictEqual(value,schema.const)) return false;
    if('enum' in schema){
        if(!Array.isArray(schema.enum)) return null;
        if(!schema.enum.some(x=>isDeepStrictEqual(x,value))) return false;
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

export function observeResponse(receipt,response,params){
    const output=Array.isArray(response?.output)?response.output:[];
    const format=params.text?.format;
    if(format?.type==='json_schema' && format.strict===true){
        const content=output.filter(x=>x?.type==='message' && x.phase!=='commentary').flatMap(x=>x.content??[]);
        let state=response.status!=='completed'?'incomplete':content.some(p=>p?.type==='refusal')?'refused':'unverified';
        if(state==='unverified' && content.length===1 && content[0]?.type==='output_text' && typeof content[0].text==='string'){
            try{
                const match=checkSchema(parseApiJson(content[0].text),format.schema);
                state=match===null?'unsupported':match?'matches-checked-subset':'mismatch';
            } catch { state='invalid-or-unverified-json'; }
        }
        receipt.schemaVerification={state,scope:'local-structural-subset'};
    }
    const calls=new Map(), issues=[], deadlines=[], ranges=[];
    let clockCount=0,videoCount=0;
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
        if(!['clock_call','clock_call_output','video_read_call','video_read_call_output'].includes(type)) continue;
        if(!id(item.call_id)){issues.push('missing-call-id');continue;}
        if(!type.endsWith('_output')){
            if(calls.has(item.call_id)) issues.push('duplicate-call');
            else calls.set(item.call_id,{item});
            continue;
        }
        const ref=calls.get(item.call_id);
        if(!ref||ref.closed||type!==ref.item.type+'_output'){ issues.push('unbound-result');continue; }
        ref.closed=true;
        if(type==='clock_call_output'){
            clockCount++;
            if(!time(item.output)) issues.push('clock-time');
        } else {
            videoCount++;
            const {start_seconds:a,end_seconds:b,execution}=ref.item;
            const frames=item.output?.frames, audio=item.output?.audio;
            const requested=ref.item.modalities;
            if(!id(ref.item.id)||!id(item.id)||ref.item.id===item.id)issues.push('video-identity');
            const source={fileId:ref.item.file_id??null,videoId:ref.item.video_id??null};
            if((source.fileId===null)===(source.videoId===null)||(source.fileId!==null&&!id(source.fileId))||(source.videoId!==null&&!id(source.videoId))||
                (item.file_id!=null&&item.file_id!==source.fileId)||(item.video_id!=null&&item.video_id!==source.videoId))
                issues.push('video-source');
            const received=[...(Array.isArray(frames)&&frames.length?['frames']:[]),...(audio?['audio']:[])];
            const validRequest=Array.isArray(requested)&&requested.length>0&&requested.length<=2&&
                new Set(requested).size===requested.length&&requested.every(x=>x==='frames'||x==='audio');
            if(!validRequest || requested.length!==received.length || !requested.every(x=>received.includes(x)))
                issues.push('video-modality');
            if(!['client','server'].includes(execution)||item.execution!==execution||item.status!=='completed'||ref.item.status!=='completed'||
                !Number.isFinite(a)||a<0||!Number.isFinite(b)||b<=a||
                !(Array.isArray(frames)&&frames.length||audio)||
                frames!=null && (!Array.isArray(frames)||frames.some((f,i)=>!Number.isFinite(f?.timestamp_seconds)||
                    f.timestamp_seconds<a||f.timestamp_seconds>b||i && f.timestamp_seconds<=frames[i-1].timestamp_seconds))||
                audio!=null && (!Number.isFinite(audio.start_seconds)||audio.start_seconds<a||audio.start_seconds>b))
                issues.push('video-result');
            else {
                const count=frames?.length??0;
                ranges.push({callId:item.call_id,source,start:a,end:b,requestedInterval:[a,b],requested:validRequest?requested:null,
                    received,frames:count,audio:Boolean(audio),audioStart:audio?.start_seconds??null,
                    frameTimes:(frames??[]).slice(0,128).map(f=>f.timestamp_seconds),frameTimesTruncated:count>128,
                    observedDuration:null});
            }
        }
    }
    if([...calls.values()].some(c=>!c.closed)) issues.push('missing-result');
    if(params.reasoning?.experimental?.persistent && !deadlines.length) issues.push('deadline-unobserved');
    if(calls.size||issues.length||deadlines.length)
        receipt.toolEvidence={state:issues.length?'review':'observed',issues:[...new Set(issues)],clockCount,videoCount,
            deadlines:deadlines.slice(-4),deadlineCount:deadlines.length,
            currentDeadline:issues.some(x=>x.startsWith('deadline'))?null:lastDeadline??null,
            ranges:ranges.slice(0,32),rangesTruncated:ranges.length>32,fullVideoCoverage:false};
}
