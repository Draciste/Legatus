// Distinguish client intent, acknowledgement and evidence of the final effect.
import { isDeepStrictEqual } from 'node:util';
const text=v=>typeof v==='string' && v.trim().length>0;
const safe=v=>typeof v==='string' && /^[\w.-]{1,256}$/.test(v)?v:null;
const object=v=>v && typeof v==='object' && !Array.isArray(v);
// Responses ToolReference, ToolDefinition, Tool and ReplayTool have different
// discriminants in the bundled SDK. In particular video_read is definition-only
// for updates and local_shell is never a configuration update.
const referenceKinds=new Set(['function','namespace','custom','mcp','code_interpreter','programmatic_tool_calling',
    'clock','tool_search','file_search','web_search','web_search_preview','web_search_preview_2025_03_11',
    'web_search_2025_08_26','image_generation','computer','computer_use_preview','shell','apply_patch']);
const definitionKinds=new Set([...referenceKinds,'video_read']);
const initialKinds=new Set([...definitionKinds,'local_shell']);
const replayKinds=new Set([...initialKinds].filter(type=>!['clock','video_read'].includes(type)));
function knownTool(tool,kinds) {
    if(!object(tool)||!kinds.has(tool.type))return false;
    if(['function','namespace','custom'].includes(tool.type)&&!text(tool.name))return false;
    if(tool.type==='mcp'&&!text(tool.server_label))return false;
    if(kinds===referenceKinds){
        const allowed=tool.type==='mcp'?['server_label','name']:tool.type==='namespace'?['name']:
            ['function','custom'].includes(tool.type)?['name','namespace']:[];
        return Object.keys(tool).every(k=>k==='type'||allowed.includes(k)&&text(tool[k]));
    }
    return tool.type!=='namespace'||Array.isArray(tool.tools)&&tool.tools.every(t=>
        ['function','custom'].includes(t?.type)&&text(t.name));
}
export function toolsIssue(body) {
    const servers=new Map();
    function changed(tool) {
        if(tool?.type!=='mcp') return false;
        const key=tool.server_label;
        if(!text(key) || servers.has(key) && !isDeepStrictEqual(servers.get(key),tool)) return true;
        servers.set(key,tool);
        return false;
    }
    // Agent configuration also reuses the server-label check, with a different
    // tool vocabulary and no Responses input.
    if(Object.hasOwn(body,'input')&&body.tools!=null&&
        (!Array.isArray(body.tools)||body.tools.some(t=>!knownTool(t,initialKinds))))return 'tools';
    if(Array.isArray(body.tools) && body.tools.some(changed)) return 'tools.server_label';
    if(!Array.isArray(body.input)) return;
    for (const [i,item] of body.input.entries()) {
        if(item?.type==='additional_tools'){
            if(!Array.isArray(item.tools)||item.tools.some(t=>!knownTool(t,replayKinds)))return 'input['+i+'].tools';
            if(item.tools.some(changed))return 'input['+i+'].tools.server_label';
        }
        if(item?.type!=='configuration_update'||item.tools===undefined) continue;
        const update=item.tools, fields=Object.keys(update??{}), at='input['+i+'].tools';
        if(!object(update)||!fields.length || fields.includes('replace') && fields.length!==1 ||
            fields.some(k=>!['replace','add','remove'].includes(k)||!Array.isArray(update[k]))) return at;
        const names=new Set(),mcp=new Map();
        for(const key of fields) for(const entry of update[key]){
            if(!object(entry)) return at+'.'+key;
            if(key!=='remove' && (Object.keys(entry).length!==1||
                Number(Object.hasOwn(entry,'definition'))+Number(Object.hasOwn(entry,'reference'))!==1)) return at+'.'+key;
            const tool=key==='remove'?entry:entry.definition??entry.reference;
            const definition=key!=='remove'&&Object.hasOwn(entry,'definition');
            if(!knownTool(tool,definition?definitionKinds:referenceKinds) || definition&&changed(tool)) return at+'.'+key;
            if(tool.type==='mcp'){
                if(!text(tool.server_label) || tool.name!=null && !text(tool.name)) return at+'.'+key;
                if(mcp.has(tool.server_label) && (!tool.name || !mcp.get(tool.server_label)))return at+'.conflict';
                mcp.set(tool.server_label,tool.name);
            }
            const id=JSON.stringify([tool.type,tool.namespace,tool.server_label,tool.name]);
            if (names.has(id)) return at+'.conflict';
            names.add(id);
        }
    }
}

import {supportsFast} from './openai-routing.mjs';
export function tierEvidence(receipt,request,result) {
    const requested=safe(request.service_tier), actual=safe(result?.service_tier);
    if(requested===null && actual===null && !request.background_options) return;
    const deferred=['2h','8h'].includes(request.background_options?.completion_window);
    const inherited=requested==null || requested==='auto';
    const equivalent=requested===actual || (supportsFast(request.model??result?.model) &&
        ['priority','fast'].includes(requested) && ['priority','fast'].includes(actual));
    const state=!actual?'not-reported':(deferred && actual!=='default' || !inherited && !equivalent)?'mismatch':inherited?'project-selected':'matched';
    receipt.serviceTier={requested,reported:actual,source:inherited?'project':'explicit',
        completionWindow:safe(request.background_options?.completion_window),state};
    if(state==='mismatch'|| state==='not-reported' && (!inherited||deferred)) receipt.reviewConfiguration=true;
}

export function agentEvidence(receipt,q,res) {
    const inline=!q.agent_id;
    // A replay of session.created cannot erase a contradictory earlier acknowledgement.
    const issues=[...(receipt.agentConfiguration?.issues??[])],unreported=[];
    function check(k,want,got){
        if(want===undefined) return;
        if(got==null) unreported.push(k);
        else if(!isDeepStrictEqual(want,got)) issues.push(k);
    }
    if(q.stream===true && res.status==='failed') issues.push('session.status');
    if(res.error!=null && (q.stream===true || res.status!=='failed')) issues.push('session.error');
    check('agent_id',q.agent_id,res.agent?.id??res.agent_id);
    if(res.agent && res.agent_id!=null) check('agent_id',q.agent_id,res.agent_id);
    check('environment.type',q.environment?.type,res.environment?.type);
    check('environment.id',q.environment?.id,res.environment?.id);
    check('agent.model',q.agent?.model,res.agent?.model);
    check('agent.reasoning.effort',q.agent?.reasoning?.effort,res.agent?.reasoning?.effort);
    if(Array.isArray(q.vault_ids)) check('vault_ids',[...q.vault_ids].sort(),
        Array.isArray(res.vault_ids)?[...res.vault_ids].sort():res.vault_ids);
    // Inline definitions can be expanded by the provider. Compare the execution
    // coordinates, never require input and normalized tool objects to be identical.
    if(!inline) for(const key of ['tools','permissions','instructions','service_tier'])
        check('agent.'+key,q.agent?.[key],res.agent?.[key]);
    receipt.agentConfiguration={requested:safe(q.agent_id),reported:safe(res.agent?.id??res.agent_id),
        scope:inline?'inline-execution':'managed-agent',
        state:issues.length?'mismatch':unreported.length?'unverified':'matched',
        issues:[...new Set(issues)],unreported};
    if(issues.length || !inline && unreported.length) receipt.reviewConfiguration=true;
}

export function checkLive(q) {
    if(q.dcid!==undefined||q.transport?.dcid!==undefined&&!validDcid(q.transport.dcid))
        throw Error('Use Live transport.dcid from 0 to 65534 or omit it.');
    const session=q.session??{};
    checkMediaOptions(session);
    if(session.speech_eagerness!==undefined && !['low','medium','high'].includes(session.speech_eagerness))
        throw Error('Use speech_eagerness low, medium or high.');
    const d=session.delegation?.responses;
    if(d?.include_input_audio!==undefined && (typeof d.include_input_audio!=='boolean' ||
        d.include_input_audio && (!text(d.model)||session.delegation.type!=='responses')))
        throw Error('Audio delegation needs a boolean option and a named Responses model.');
}

function media(sdp,answer=false) {
    const parts=String(sdp??'').split(/^m=/m), head=parts.shift();
    const direction=/^a=(sendonly|recvonly|sendrecv|inactive)\s*$/m;
    const usable=(part)=>!/^\S+\s+0(?:\s|$)/.test(part) &&
        !['inactive',answer?'sendonly':'recvonly'].includes((part.match(direction)??head.match(direction))?.[1]);
    const audio=parts.some(part=>part.startsWith('audio ') && usable(part));
    const video=parts.filter(part=>part.startsWith('video ') && usable(part));
    const h264=video.some(part=>[...part.matchAll(/^a=rtpmap:(\d+) H264\/90000\s*$/gim)]
        .some(m=>part.split(/\r?\n/,1)[0].split(/\s+/).slice(3).includes(m[1])));
    return {audio,video:video.length>0,h264};
}

import {checkMediaOptions,liveChoices,gainEvidence,validDcid} from './openai-live-video.mjs';
export function liveEvidence(receipt,q,answer){
    const session=q.session??{},d=session.delegation?.responses, reported=answer.session??{};
    // LiveCreateResponse explicitly permits a session containing only its
    // id. Wait for the data channel. Missing echoes in a richer response
    // still require review, as do an invalid id or unusable media.
    const idOnly=typeof reported.id==='string'&&Object.keys(reported).length===1;
    const problems=liveChoices(session,reported,idOnly);
    const offer=media(q.transport?.sdp),accepted=media(answer.transport?.sdp,true);
    if(answer.transport?.dcid!==undefined&&answer.transport.dcid!==q.transport?.dcid)problems.push('dcid-mismatch');
    const normalize=s=>String(s??'').replaceAll('\r\n','\n').trim();
    if(q.transport&&normalize(q.transport.sdp)===normalize(answer.transport?.sdp))problems.push('echoed-offer');
    if (offer.video && !(offer.audio && offer.h264 && accepted.audio && accepted.video && accepted.h264))
        problems.push('video-unconfirmed');
    const gainDb=gainEvidence(session,reported);
    receipt.liveConfiguration={state:problems.length?'review':idOnly||gainDb.state==='unconfirmed'?'unconfirmed':'observed',problems,gainDb,
        handshake:idOnly?'session-id-only':'session-fields',activeConfiguration:'await-session-started',
        speechEagerness:{requested:safe(session.speech_eagerness),reported:safe(reported.speech_eagerness)},
        ...(q.transport?{offer,accepted,mediaFlow:'unverified'}:{}),
        ...(q.transport?.dcid===undefined?{}:{requestedDcid:q.transport.dcid}),
        ...(session.store!=null?{storage:{requested:session.store,reported:reported.store??null}}:{}),
        ...(d?.include_input_audio!=null?{delegatedAudio:{requested:d.include_input_audio,reported:reported.delegation?.responses?.include_input_audio??null,model:safe(d.model),delivery:'unverified'}}:{})};
    if(problems.length||gainDb.state==='unconfirmed'){receipt.reviewConfiguration=true;receipt.nextStep='review';}
    if(idOnly&&!problems.length){receipt.reviewConfiguration=true;receipt.nextStep='verify-session-started';}
}

export function validImageReference(reference) {
    if (!object(reference) || Object.keys(reference).length !== 1) return false;
    if (Object.hasOwn(reference, 'file_id')) return typeof reference.file_id === 'string' &&
        /^file[-_][A-Za-z0-9_-]{1,250}$/.test(reference.file_id);
    if (typeof reference.image_url !== 'string' || reference.image_url.length > 8192 || /[\s\u0000-\u001f]/u.test(reference.image_url) || !URL.canParse(reference.image_url)) return false;
    const url = new URL(reference.image_url);
    return url.protocol === 'https:' && !url.username && !url.password;
}

export function editSourceIssue(q, local=false){
    if(Object.hasOwn(q,'image'))return 'image';
    if(local) return Object.hasOwn(q,'images')?'images':undefined;
    if(q.previous_request_id && !Object.hasOwn(q,'images'))return;
    if(!Array.isArray(q.images)||q.images.length<1||q.images.length>16)return 'images';
    const bad=q.images.findIndex(v=>!validImageReference(v));
    if(bad>=0)return 'images['+bad+']';
}

export function checkImageEdit(q,local,markup) {
    const prev=q.previous_request_id,state=q.encrypted_edit_state;
    if(prev!==undefined && (local || !text(prev) || !/^[A-Za-z0-9._-]{1,128}$/.test(prev)))
        throw Error('Stored edits need the previous x-request-id and a JSON request.');
    if(q.store!==undefined && (local || typeof q.store!=='boolean')) throw Error('Image edit store requires a boolean in a JSON edit.');
    if(state!==undefined && (!text(state) || state.length>33555456 || prev!==undefined || q.store===true ||
        (q.images && q.images.length!==1) || (q.n??1)!==1 || q.stream || q.partial_images!=null || q.mask!=null ||
        markup || q.markup!=null || !['png','jpeg','webp'].includes(q.output_format??'png')))
        throw Error('Encrypted edit state requires the matching single image, without stored history, streaming, partial images, mask or markup.');
}
