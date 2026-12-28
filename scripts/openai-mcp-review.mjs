// Compare supplied, sanitized MCP records, independently of the local stdio
// tools. Identity and a successful transport alone never close this check.
import {isDeepStrictEqual as same} from 'node:util';
import {parseApiJson} from './openai-json.mjs';
import {visibleText} from './openai-stream-integrity.mjs';

const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const text=x=>typeof x==='string'&&visibleText(x)&&x.trim()===x&&x.length<=4096;
const names=a=>Array.isArray(a)&&a.length>0&&a.length<=2000&&a.every(text)&&new Set(a).size===a.length;
const sameSet=(x,y)=>names(x)&&names(y)&&x.length===y.length&&x.every(k=>y.includes(k));
function args(x){
    if(object(x))return x;
    if(typeof x==='string'){
        try{const row=parseApiJson(x);if(object(row))return row;}catch{}
    }
    return null;
}
function usable(value){
    if(typeof value==='string'){
        if(!visibleText(value))return false;
        if(!/^[\s]*[{[]/.test(value))return true;
        try{return usable(parseApiJson(value));}catch{return false;}
    }
    if(!object(value)||value.error!=null||value.isError!=null&&value.isError!==false)return false;
    if(value.content!=null)return Array.isArray(value.content)&&value.content.some(p=>p?.type==='text'&&visibleText(p.text));
    return Object.keys(value).some(k=>k!=='isError'&&value[k]!=null);
}

function destination(tool){
    if(!object(tool)||tool.type!=='mcp')return null;
    const {server_url,connector_id,tunnel_id,transport}=tool;
    if([server_url,connector_id,tunnel_id,transport].filter(x=>x!=null).length!==1)return null;
    if(connector_id!=null)return text(connector_id)&&/^connector_[\w-]+$/.test(connector_id)?{connector_id}:null;
    if(tunnel_id!=null)return text(tunnel_id)&&/^tunnel_[\w-]+$/.test(tunnel_id)?{tunnel_id}:null;
    if(transport!=null){
        if(transport.type==='stdio'&&text(transport.command)&&Array.isArray(transport.args)&&transport.args.every(text))
            return {command:transport.command,args:transport.args};
        if(transport.type!=='http')return null;
    }
    const url=server_url??transport?.server_url;
    if(!text(url))return null;
    try{
        const u=new URL(url);
        return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash?{server_url:url}:null;
    }catch{return null;}
}

export function reviewMcp({expected,evidence}){
    const base={localComparison:true,dispatched:false,serviceVerified:false,authorizationGranted:false};
    const issue=reason=>({...base,state:'unverified',reason});
    if(!object(expected)||!object(evidence)||!['responses','realtime','agents','live'].includes(expected.surface)||
        !text(expected.scopeId)||!text(expected.project)||!text(expected.serverLabel)||!text(expected.name)||
        !object(expected.arguments)||!['deny','cancel'].includes(expected.approval)&&!text(expected.callId)||!names(expected.allowedTools)||
        !expected.allowedTools.includes(expected.name)||!['approve','deny','cancel','none'].includes(expected.approval))
        return issue('expected-scope');
    const {surface,project,scopeId,turnId,tool,inventory,approvalRequest:request,approvalResponse:decision,call}=evidence;
    const agent=surface==='agents';
    if(surface!==expected.surface||project!==expected.project||scopeId!==expected.scopeId||
        agent&&(!text(turnId)||turnId!==expected.turnId))return issue('context');
    const target=destination(tool);
    if(!target||!same(target,expected.destination)||tool.server_label!==expected.serverLabel||
        agent!==Boolean(tool.transport))return issue('server');
    if(Object.hasOwn(tool,'headers')||Object.hasOwn(tool,'authorization'))return issue('remove-sensitive-fields');
    if(target.tunnel_id){
        const {tunnel}=evidence;
        if(!text(expected.organization)||tunnel?.organization!==expected.organization||tunnel.id!==target.tunnel_id||
            !text(tunnel.connectionId)||tunnel.connectionId!==expected.connectionId||tunnel.state!=='connected'||
            tunnel.project!==project||tunnel.scopeId!==scopeId)return issue('tunnel');
    }
    const allowed=Array.isArray(tool.allowed_tools)?tool.allowed_tools:tool.allowed_tools?.tool_names;
    if(!sameSet(allowed,expected.allowedTools)||
        (tool.allowed_tools?.read_only??false)!==(expected.readOnly??false))return issue('tool-scope');
    const tools=Array.isArray(inventory?.tools)?inventory.tools.map(r=>r?.name):[];
    if(!Array.isArray(inventory?.tools)||inventory.server_label!==expected.serverLabel||
        inventory.error!=null||inventory.isError!=null&&inventory.isError!==false||inventory.nextCursor!=null||
        !sameSet(tools,allowed))return issue('inventory');
    const identity=x=>x?.name===expected.name&&x.server_label===expected.serverLabel&&same(args(x.arguments),expected.arguments);
    if(expected.approval==='none'){
        if(request!=null||decision!=null||call?.approval_request_id!=null||!agent&&tool.require_approval!=='never'||
            agent&&evidence.approvalRequired!==false)return issue('approval-policy');
    }else{
        const id=expected.approvalId;
        if(!text(id)||request?.type!=='mcp_approval_request'||!identity(agent?request.request:request)||
            (agent?request.request_id:request.id)!==id||
            agent&&(request.turn_id!==turnId||request.request.type!=='mcp_tool_call')||
            !agent&&tool.require_approval!=null&&tool.require_approval!=='always')return issue('approval-request');
        const ok=agent?decision?.type==='agent.session.input.mcp_approval_request_result'&&decision.request_id===id&&
                decision.response?.type==='mcp_tool_call'&&decision.response.decision===expected.approval:
            decision?.type==='mcp_approval_response'&&decision.approval_request_id===id&&(!Object.hasOwn(decision,'request_id')||decision.request_id===id)&&
                expected.approval!=='cancel'&&decision.approve===(expected.approval==='approve');
        if(!ok)return issue('approval-decision');
        if(expected.approval!=='approve')return call==null?{...base,state:'decline-recorded',execution:'unverified'}:issue('call-after-decline');
        if(!agent&&call?.approval_request_id!==id)return issue('approval-link');
    }
    if(call?.type!=='mcp_call'||call.id!==expected.callId||!identity(call)||agent&&call.turn_id!==turnId)
        return issue('call');
    if(call.error!=null||call.isError!=null&&call.isError!==false||
        (['responses','agents'].includes(surface)||call.status!==undefined)&&call.status!=='completed'||
        !usable(call.output)||!same(expected.output,call.output))return issue('outcome');
    return {...base,state:'matched',surface,scope:'recorded-call-only'};
}
