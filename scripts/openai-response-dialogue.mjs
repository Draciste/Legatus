// Typed history and hosted collaboration. None of the returned programs or
// functions are executed here. Keep identity evidence separate from content.
import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import {parseApiJson} from './openai-json.mjs';
import {dictionary, visibleText} from './openai-media-values.mjs';
import {toolsIssue} from './openai-contracts.mjs';

const has=(v,k)=>Object.hasOwn(v,k);
const token=v=>typeof v==='string' && /^[a-zA-Z0-9._:-]{1,256}$/.test(v);
const agentName = v => typeof v==='string' && v.length<=1024 &&
    /^\/root(?:\/[^\/\s\p{Cc}]+)*$/u.test(v) && !v.split('/').some(s=>s==='.'||s==='..');
const actions = new Set(['spawn_agent','interrupt_agent','list_agents','send_message','followup_task','wait_agent']);
const collaboration = new Set(['multi_agent_call','multi_agent_call_output','agent_message']);
const actor = item=>item.agent?.agent_name;
export const userAnswer = item=>item?.type==='message' &&
    (item.agent==null ? item.phase!=='commentary' : actor(item)==='/root' && item.phase==='final_answer');
export function agentTag(tag) {
    return dictionary(tag) && agentName(tag.agent_name);
}
function content(p) {
    if (!dictionary(p)) return false;
    switch(p.type) {
        case 'encrypted_content': return visibleText(p.encrypted_content);
        case 'input_text': case 'text': case 'reasoning_text': case 'summary_text': return visibleText(p.text);
        case 'output_text': return typeof p.text==='string' && p.text.isWellFormed() &&
            Array.isArray(p.annotations) && Array.isArray(p.logprobs);
        case 'refusal': return visibleText(p.refusal);
        case 'input_image': case 'computer_screenshot': return visibleText(p.file_id) || visibleText(p.image_url);
        case 'input_file': return ['file_id','file_data','file_url'].some(k=>visibleText(p[k]));
        default: return false;
    }
}
export function hostedAgentIssue(output, beta) {
    const pending = new Map(), seen = new Set();
    for(const item of output) {
        if(item.agent!=null && (!beta || !agentTag(item.agent))) return 'output-agent-tag';
        if(!collaboration.has(item.type))continue;
        if(!beta)return 'output-beta-required';
        if(!token(item.id) || !agentTag(item.agent))return 'output-agent-identity';
        const name=actor(item);
        if(item.type==='agent_message') {
            if(!agentName(item.author) || !agentName(item.recipient) || name!==item.recipient ||
                !Array.isArray(item.content) || !item.content.length || !item.content.every(content))
                return 'output-agent-message';
            continue;
        }
        if(!token(item.call_id) || !actions.has(item.action))return 'output-agent-action';
        if(item.type==='multi_agent_call') {
            if(seen.has(item.call_id))return 'output-duplicate-call-id';
            try {
                if(typeof item.arguments!=='string' || !dictionary(parseApiJson(item.arguments)))return 'output-agent-arguments';
            } catch {return 'output-agent-arguments';}
            seen.add(item.call_id);
            pending.set(item.call_id,item);
        } else {
            const request=pending.get(item.call_id);
            if(!request || request.action!==item.action || actor(request)!==name) return 'output-agent-call-binding';
            if(!Array.isArray(item.output) || !item.output.length ||
                !item.output.every(p=>p?.type==='output_text' && content(p))) return 'output-agent-result';
            pending.delete(item.call_id);
        }
    }
    return pending.size?'output-agent-result-missing':undefined;
}
export function agentOutcome(output) {
    const root=output.filter(x=>actor(x)==='/root' && userAnswer(x));
    const parts=root.flatMap(x=>x.content);
    const state=parts.some(p=>p.type==='refusal')?'refused':
        parts.some(p=>p.type==='output_text' && visibleText(p.text))?'root-final':'no-root-final';
    return {state,rootMessages:root.map(x=>x.id).filter(token).slice(0,32),
        internalMessages:output.filter(i=>i.type==='agent_message').length,
        calls:output.filter(i=>i.type==='multi_agent_call').length,taskVerified:false};
}

const efforts=new Set(['none','minimal','low','medium','high','xhigh','max',null]);
const only=(v,keys)=>dictionary(v) && Object.keys(v).every(k=>keys.includes(k));
function validUpdate(item,returned=false) {
    if(!only(item,['type','id','reasoning','text','tools','agent']) ||
        (returned || item.id!=null) && !token(item.id))return false;
    if(has(item,'reasoning')){
        const r=item.reasoning;
        if(!only(r,['effort','experimental']) || !Object.keys(r).length ||
            has(r,'effort') && !efforts.has(r.effort) ||
            has(r,'experimental') && (has(r,'effort') || !only(r.experimental,['persistent']) ||
            !only(r.experimental.persistent,['deadline']) || r.experimental.persistent.deadline!=='24h'))return false;
    }
    if(has(item,'text')){
        const f=item.text?.format;
        if(!only(item.text,['format']) || !dictionary(f) ||
            !(f.type==='text' || f.type==='json_schema' && visibleText(f.name) && dictionary(f.schema) &&
                (f.strict==null || typeof f.strict==='boolean')))return false;
    }
    if(has(item,'tools') && toolsIssue({input:[item]}))return false;
    return ['reasoning','text','tools'].some(k=>has(item,k));
}
export function hasDeferredTool(body) {
    const found=d=>d?.async===true || d?.type==='namespace' && Array.isArray(d.tools)&&d.tools.some(found);
    return Array.isArray(body.tools)&&body.tools.some(found) ||
        Array.isArray(body.input)&&body.input.some(x=>x?.type==='additional_tools' && Array.isArray(x.tools)&&x.tools.some(found) ||
            x?.type==='configuration_update' && ['add','replace'].some(k=>Array.isArray(x.tools?.[k])&&x.tools[k].some(d=>found(d?.definition))));
}
export function dialogueInputIssues(body,{compact=false,multiAgent=false,count=false}={}) {
    const issues=[];
    const multi=multiAgent || body.multi_agent?.enabled===true;
    if(body.multi_agent!==undefined && (!multi || !dictionary(body.multi_agent) || body.multi_agent.enabled===false))issues.push('multi_agent');
    function inspect(def,path) {
        if(!dictionary(def))return;
        if(def.type==='namespace' && Array.isArray(def.tools))def.tools.forEach((v,i)=>inspect(v,path+'.tools['+i+']'));
        if(def.allowed_callers!==undefined && (!Array.isArray(def.allowed_callers)||!def.allowed_callers.length||
            def.allowed_callers.some(a=>!['direct','programmatic'].includes(a))))issues.push(path+'.allowed_callers');
        if(def.async===undefined)return;
        if(typeof def.async!=='boolean'||!['function','custom'].includes(def.type))issues.push(path+'.async');
        if(def.async===true) {
            if(def.allowed_callers?.includes?.('programmatic'))issues.push(path+'.async-programmatic');
            if(/^(?:gpt-[1-5](?:[.-]|$)|o[1-4](?:-|$))/.test(body.model))issues.push(path+'.async-model');
            if(multi&&body.parallel_tool_calls===true)issues.push('parallel_tool_calls');
        }
    }
    if(Array.isArray(body.tools))body.tools.forEach((d,i)=>inspect(d,'tools['+i+']'));
    if(!Array.isArray(body.input)){
        if(body.input!==undefined && typeof body.input!=='string' && !(body.input===null&&(count||compact)))issues.push('input');
        return issues;
    }
    for(const [i,x] of body.input.entries()){
        const path='input['+i+']';
        if(!dictionary(x))continue;
        if(!multiAgent && !count && (collaboration.has(x.type)||x.agent!=null))issues.push(path+'.requires-beta');
        if(x.type==='compaction_trigger' && (compact || i!==body.input.length-1))issues.push(path+'.compaction_trigger');
        if(x.type==='configuration_update') {
            if(compact || !validUpdate(x))issues.push(path+'.configuration_update');
            for(const k of ['add','replace'])if(Array.isArray(x.tools?.[k])) x.tools[k].forEach((d,n)=>inspect(d?.definition,path+'.tools.'+k+'['+n+']'));
        }
        if(x.type==='additional_tools'){
            if(x.role!=='developer'||!Array.isArray(x.tools)||!x.tools.length)issues.push(path+'.additional_tools');
            else x.tools.forEach((d,n)=>inspect(d,path+'.tools['+n+']'));
        }
    }
    return issues;
}
function effectiveConfiguration(input) {
    const settings={};
    for (const x of input) if(x?.type==='configuration_update'){
        for(const k of ['reasoning','text'])if(has(x,k))settings[k]=x[k];
    }
    return settings;
}
export function configurationIssue(output,request={},standalone=false){
    const inputs=Array.isArray(request.input)?request.input:[];
    const explicit=inputs.at(-1)?.type==='compaction_trigger';
    const settings=effectiveConfiguration(inputs);
    for(const [i,item] of output.entries()){
        if(item.type==='configuration_update' && (explicit||standalone||output[i-1]?.type!=='compaction'||!validUpdate(item,true)))
            return 'output-configuration-update';
        if(item.type!=='compaction' || explicit || standalone)continue;
        const fresh=output[i+1];
        for(const key of Object.keys(settings)){
            if(fresh?.type!=='configuration_update'||!isDeepStrictEqual(fresh[key],settings[key])) return 'output-configuration-mismatch';
        }
    }
}
export function planContinuation({mode,history,completeHistory,output,next,tools,model,previousResponseId}){
    if(!['automatic','explicit','standalone'].includes(mode) || !Array.isArray(history) ||
        history.some(x=>!dictionary(x)) || !visibleText(model) || !visibleText(next) ||
        tools!=null&&!Array.isArray(tools))throw Error('Use mode, model, history, next and optional current tools.');
    if(dialogueInputIssues({input:history,tools,model}).length || toolsIssue({input:history,tools}))throw Error('Invalid history or tools.');
    const settings=effectiveConfiguration(history);
    const explicit=mode==='explicit', automatic=mode==='automatic';
    const needTools=history.some(x=>x.type==='additional_tools' || x.tools || x.type==='mcp_call');
    const unresolved=history.some(x=>x.type==='configuration_update' && x.tools);
    const mcpTools=history.flatMap(x=>x.type==='additional_tools' && Array.isArray(x.tools)?x.tools.filter(t=>t.type==='mcp'):[]);
    if(mcpTools.length && !mcpTools.every(d=>tools?.some(t=>t.type==='mcp'&&t.server_label===d.server_label)))
        return {state:'review',required:['current-tools-including-mcp'],dispatch:'not-attempted'};
    const required=[];
    if(completeHistory!==true)required.push('complete-history');
    if((!automatic && needTools || unresolved || history.some(x=>x.type==='mcp_call'||x.tools?.some?.(t=>t.type==='mcp'))) && tools===undefined)
        required.push('current-tools-including-mcp');
    if(previousResponseId!==undefined)required.push('resolve-inherited-history-first');
    if(required.length)return {state:'review',required,dispatch:'not-attempted'};
    const input=history.filter(x=>x.type!=='compaction_trigger' && (mode!=='standalone'||x.type!=='configuration_update'));
    const request={model,input,...(tools?{tools}:{})};
    if(explicit)input.push({type:'compaction_trigger'});
    if(output===undefined)return {state:'prepare',action:mode==='standalone'?'responses.compact':'responses.create',
        request,needsThreshold:automatic,dispatch:'not-attempted'};
    if(!Array.isArray(output)||output.some(x=>!dictionary(x)))throw Error('Supply the complete returned output array.');
    const pos=output.findLastIndex(i=>i.type==='compaction');
    if(pos<0||!visibleText(output[pos].encrypted_content)||!token(output[pos].id)||!automatic&&pos!==output.length-1 ||
        configurationIssue(output,request,mode==='standalone'))throw Error('Compaction history or settings mismatch.');
    const replay=mode==='standalone'?[...output]:output.slice(pos);
    if(!automatic && Object.keys(settings).length)replay.push({type:'configuration_update',...settings});
    replay.push({role:'user',content:next});
    return {state:'ready-for-review',action:'responses.create',request:{...request,input:replay},
        restoredFields:Object.keys(settings),dispatch:'not-attempted',toolState:tools?'caller-supplied':'check-request-level-tools'};
}

// A call may continue from a previous turn. Missing history never establishes
// a pair. This receipt never includes tool arguments, results or program code.
export function callEvidence(output,responseId,previous=[]) {
    const programs=new Map(),calls=new Map(),handled=new Set(),problems=new Set();
    const seen=new Set(),digest=v=>createHash('sha256').update(v).digest('hex');
    const input=Array.isArray(previous)?previous:[];
    for(const item of [...input,...output]){
        if(!dictionary(item))continue;
        const {id,call_id:key,type}=item;
        if(!['function_call','custom_tool_call','program','program_output','function_call_output','custom_tool_call_output'].includes(type))continue;
        if(!token(key)){problems.add('call-id');continue;}
        if(type==='program'){
            if(!token(id)||!visibleText(item.fingerprint)||!visibleText(item.code)||programs.has(key))problems.add('program');
            else programs.set(key,{id,callId:key,fingerprintSha256:digest(item.fingerprint),codeSha256:digest(item.code),state:'pending'});
        } else if(type==='program_output'){
            const prog=programs.get(key);
            if(!prog||prog.state!=='pending'||!token(id)||typeof item.result!=='string' || !['completed','incomplete'].includes(item.status))problems.add('program-output');
            else {prog.state=item.status;prog.resultId=id;prog.resultSha256=digest(item.result);}
        } else if(type.endsWith('_call')){
            const nested=item.caller?.type==='program';
            if(seen.has(key)||!token(item.name)||item.async!==undefined&&typeof item.async!=='boolean'||
                item.caller!=null && !['direct','program'].includes(item.caller.type) ||
                nested && (item.async===true || programs.get(item.caller.caller_id)?.state!=='pending') ||
                !nested && item.caller?.caller_id!=null)problems.add('caller');
            seen.add(key);
            calls.set(key,{callId:key,kind:type,name:token(item.name)?item.name:null,
                ...(nested && token(item.caller.caller_id)?{programCallId:item.caller.caller_id}:{}),
                wait:item.async===true?'deferred':'blocking'});
        } else {
            const call=calls.get(key);
            if(!call || call.kind+'_output'!==type || handled.has(key) ||
                !(typeof item.output==='string'|| Array.isArray(item.output)&&item.output.length&&item.output.every(content)) ||
                (item.status!=null && item.status!=='completed'))problems.add('call-output');
            else handled.add(key);
        }
    }
    if(!programs.size && !calls.size && !problems.size)return;
    for(const c of calls.values())if(c.programCallId && programs.get(c.programCallId)?.state==='completed' && !handled.has(c.callId))
        problems.add('program-child-result-missing');
    if(!token(responseId))problems.add('response-id');
    const pending=[...calls.values()].filter(c=>!handled.has(c.callId));
    if([...programs.values()].some(p=>p.state==='incomplete'))problems.add('program-incomplete');
    const count=pending.length + [...programs.values()].filter(p=>p.state==='pending').length;
    return {state:problems.size?'unverified':count?'pending':'paired',responseId:token(responseId)?responseId:null,
        pendingCount:count, pending:pending.slice(0,64), programs:[...programs.values()].slice(0,64),
        issues:[...problems],executedLocally:false,taskVerified:false};
}
