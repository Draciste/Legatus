// Artifact paths are provider keys. Never join them to a local destination.
import { isDeepStrictEqual } from 'node:util';
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const key=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(x);
const bytes=x=>Number.isSafeInteger(x)&&x>=0;
const time=x=>bytes(x)&&x<=Math.floor(Date.now()/1000)+300;
const name=x=>typeof x==='string'&&x.trim().length>0&&x.isWellFormed()&&!/\p{Cc}/u.test(x);
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);

export function artifactInput(p,join){
    const allowed=['expected_sha256','expected_bytes',...(join?['turn_id','subagent_id','environment_id','path','max_pages']:['session_id'])];
    if(Object.keys(p).some(k=>!allowed.includes(k))||p.expected_bytes!==undefined&&!bytes(p.expected_bytes)||
        p.expected_sha256!==undefined&&!digest(p.expected_sha256)||
        join&&(!key(p.turn_id)||!key(p.environment_id)||!name(p.path)||p.subagent_id!==undefined&&!key(p.subagent_id)||
            p.max_pages!==undefined&&(!Number.isSafeInteger(p.max_pages)||p.max_pages<1||p.max_pages>1000)))
        throw Error('Use session identity, an exact artifact selector and optional independent byte count and lowercase SHA-256.');
}
export function artifactRow(item,session,environment){
    if(!obj(item)||item.object!=='agent.session.artifact'||!key(item.id)||item.session_id!==session||
        !key(item.environment_id)||environment!=null&&item.environment_id!==environment||
        !key(item.turn_id)||!name(item.path)||!bytes(item.size_bytes)||!time(item.created_at))
        throw Error('Invalid artifact metadata or inconsistent session, environment, turn, path, byte count or time.');
}
export function evidencePage(page,session,traces,environment){
    if(!obj(page)||page.object!=='list'||!Array.isArray(page.data)||page.data.length>2000||
        typeof page.has_more!=='boolean'||page.has_more&&!page.data.length||
        page.first_id!==(page.data[0]?.id??null)||page.last_id!==(page.data.at(-1)?.id??null))
        throw Error('Missing or inconsistent session page boundaries.');
    const seen=new Set();
    for(const row of page.data){
        if(!obj(row)||!key(row.id)||seen.has(row.id))throw Error('Missing or duplicate session record.');
        seen.add(row.id);
        if(!traces)artifactRow(row,session,environment);
        else if(row.object!=='agent.session.trace'||row.session_id!==session||!time(row.created_at)||!obj(row.otlp))
            throw Error('Invalid trace scope, time or OTLP envelope.');
    }
}

// Read only. No turn is started and a failed download never retries a producer.
export async function recoverArtifact(session,p,call,download,receipt,record){
    const evidence=receipt.artifactSelection={state:'incomplete',sessionId:session,environmentId:p.environment_id,
        turnId:p.turn_id,pages:0,observed:0,matches:0,content:'unverified'};
    const parent={session_id:session,...(p.subagent_id?{subagent_id:p.subagent_id}:{})};
    const turn=await call(p.subagent_id?'sessions.subagents.turns.retrieve':'sessions.turns.retrieve',p.turn_id,parent);
    if(turn?.object!=='agent.session.turn'||turn.session_id!==session||turn.id!==p.turn_id||
        turn.subagent_id!==(p.subagent_id??null)||turn.status!=='completed'||turn.error!=null||
        !key(turn.agent_id)||!time(turn.created_at)||!time(turn.completed_at)||turn.completed_at<turn.created_at||
        turn.started_at!==null&&(!time(turn.started_at)||turn.started_at<turn.created_at||turn.started_at>turn.completed_at))
        throw Error('The requested turn is not a verified completed turn of this session.');
    evidence.turn='completed';
    const seen=new Set();
    let after,match;
    do{
        if(evidence.pages>=(p.max_pages??50))throw Error('Artifact page limit reached. Selection is incomplete.');
        const page=await call('sessions.artifacts.list',session,{environment_id:p.environment_id,limit:100,order:'asc',...(after?{after}:{})});
        evidencePage(page,session,false,p.environment_id);
        if(page.data.length>100)throw Error('Artifact page exceeds the requested limit.');
        for(const row of page.data){
            if(seen.has(row.id))throw Error('Overlapping or repeated artifact page.');
            seen.add(row.id);
            evidence.observed++;
            if(row.turn_id!==p.turn_id||row.path!==p.path)continue;
            evidence.matches++;
            match=row;
        }
        evidence.pages++;
        after=page.has_more?page.last_id:undefined;
    }while(after);
    evidence.pagination='complete';
    if(evidence.matches!==1){
        evidence.state=match?'ambiguous':'no-match';
        throw Error('Artifact selection requires exactly one match.');
    }
    evidence.artifactId=match.id;
    const detail=await call('sessions.artifacts.retrieve',match.id,{session_id:session});
    artifactRow(detail,session,p.environment_id);
    if(['id','path','turn_id','size_bytes','created_at'].some(k=>detail[k]!==match[k])||
        p.expected_bytes!==undefined&&p.expected_bytes!==detail.size_bytes){
        evidence.state='metadata-mismatch';
        throw Error('Artifact selection, independent length and detail do not agree.');
    }
    evidence.expectedBytes=detail.size_bytes;
    evidence.state='selected';
    await record('artifact_selected');
    const saved=await download(match.id,session,detail.size_bytes,p.expected_sha256);
    evidence.length='matched';
    evidence.content=p.expected_sha256?'matched':'unverified';
    evidence.localSha256=saved.sha256;
    evidence.state='published';
    return saved;
}

// OTLP is extensible. Inventory distinct spans that are present without
// inferring child costs from their parent or exporting raw attributes.
export function traceReview({session_id:session,pages,turns=[]}){
    if(!key(session)||!Array.isArray(pages)||!pages.length||!Array.isArray(turns))
        throw Error('Provide session_id, trace pages and optionally the actual turn records.');
    const spans=new Map(),traces=new Set(),distinct=new Map(),conflicts=new Set();
    let invalid=0,empty=0,overlap=0,unclassified=0;
    const categories={agent:0,generation:0,tool:0};
    for(const page of pages){
        evidencePage(page,session,true);
        for(const tr of page.data){
            if(traces.has(tr.id))overlap++;
            traces.add(tr.id);
            const payload=tr.otlp.resourceSpans;
            if(payload===undefined||Array.isArray(payload)&&!payload.length){empty++;continue;}
            if(!Array.isArray(payload)){invalid++;continue;}
            for(const resource of payload){
                if(!Array.isArray(resource?.scopeSpans)){invalid++;continue;}
                for(const scope of resource.scopeSpans){
                    if(!Array.isArray(scope?.spans)){invalid++;continue;}
                    for(const span of scope.spans){
                        if(typeof span?.spanId!=='string'||typeof span.traceId!=='string'||
                            !/^(?!0+$)[a-f0-9]{16}$/i.test(span.spanId)||!/^(?!0+$)[a-f0-9]{32}$/i.test(span.traceId)){
                            invalid++;continue;
                        }
                        const key=(span.traceId+'/'+span.spanId).toLowerCase();
                        if(spans.has(key)){
                            if(!isDeepStrictEqual(spans.get(key),span))invalid++;
                            continue;
                        }
                        spans.set(key,span);
                        const attrs=Array.isArray(span.attributes)?span.attributes:[];
                        const op=attrs.find(a=>a?.key==='gen_ai.operation.name')?.value?.stringValue;
                        const kind={invoke_agent:'agent',execute_tool:'tool',chat:'generation',generate_content:'generation'}[op];
                        if(typeof kind==='string'&&Object.hasOwn(categories,kind))categories[kind]++;
                        else unclassified++;
                    }
                }
            }
        }
    }
    for(const turn of turns){
        if(turn?.object!=='agent.session.turn'||turn.session_id!==session||!key(turn.id)||!key(turn.agent_id)||
            turn.subagent_id!==null&&!key(turn.subagent_id))throw Error('Turn identity does not match the trace session.');
        if(distinct.has(turn.id)&&!isDeepStrictEqual(distinct.get(turn.id),turn))conflicts.add(turn.id);
        distinct.set(turn.id,turn);
    }
    const subtotals=new Map();
    let missing=0;
    for(const [id,turn] of distinct){
        const u=turn.usage;
        if(conflicts.has(id)||!bytes(u?.input_tokens)||!bytes(u.output_tokens)||!bytes(u.total_tokens)||
            u.input_tokens+u.output_tokens!==u.total_tokens){missing++;continue;}
        const agent=turn.agent_id+'/'+(turn.subagent_id??'<root>');
        const value=subtotals.get(agent)??{agentId:turn.agent_id,subagentId:turn.subagent_id,turns:0,input:0,output:0,total:0};
        value.turns++;value.input+=u.input_tokens;value.output+=u.output_tokens;value.total+=u.total_tokens;
        if(!bytes(value.total))throw Error('Turn usage is outside the safe counting range.');
        subtotals.set(agent,value);
    }
    const recorded=[...subtotals.values()];
    const tokens=recorded.reduce((n,a)=>n+a.total,0);
    if(!bytes(tokens))throw Error('Session usage is outside the safe counting range.');
    return {sessionId:session,pages:pages.length,traceRecords:traces.size,repeatedTraces:overlap,
        distinctSpans:spans.size,categories,unclassified,invalid,empty,
        moreAtLastRead:pages.at(-1).has_more,publication:'unverified',
        turns:distinct.size,repeatedTurnRows:turns.length-distinct.size,conflictingTurns:conflicts.size,
        missingUsage:missing,recorded,observedTokens:recorded.length?tokens:null,
        cost:'unverified',goal:'unverified',reviewRequired:!!(invalid||missing||empty||!spans.size||!recorded.length||pages.at(-1).has_more)};
}
