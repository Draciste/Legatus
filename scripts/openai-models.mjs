import {lifecycle} from './openai-observations.mjs';

// A model name is a single literal path segment, not a resumable API job ID.
export const modelIdentifier=value=>typeof value==='string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,255}$/.test(value);
export const modelMetadata=m=>m?.object==='model' && modelIdentifier(m.id) &&
    (m.created===undefined || Number.isSafeInteger(m.created) && m.created>=0) &&
    (m.owned_by===undefined || typeof m.owned_by==='string' && /[^\p{White_Space}\p{C}]/u.test(m.owned_by));

export function modelQuery(params) {
    const {limit,order,after,max_pages:budget,...unknown}=params;
    if(Object.keys(unknown).length || limit!==undefined && (!Number.isSafeInteger(limit)||limit<1||limit>10000) ||
        order!==undefined && !['asc','desc'].includes(order) || after!==undefined && !modelIdentifier(after) ||
        budget!==undefined && (!Number.isSafeInteger(budget)||budget<1||budget>100))
        throw Error('Use limit 1–10000, order asc or desc, an optional model after and max_pages 1–100.');
    return {limit,order,after};
}

const compare=(a,b)=>a.created-b.created || Number(a.id>b.id)-Number(a.id<b.id);
export async function collectModels(params,first,response,fetchNext,receipt){
    const pages=[],data=[],seen=new Set(), order=params.order??'desc', limit=params.limit??10000;
    let page=first, after=params.after, prior, scope, bytes=0;
    if(after) seen.add(after);
    const summary=receipt.pagination={order,limit,startedAfter:after??null,pages,
        state:'unverified',complete:false,availabilityVerified:false};
    const fail=reason=>{ summary.issue=reason; throw Error('Model page '+(pages.length+1)+': '+reason+'.'); };
    for(;;){
        const headers=response.headers;
        const identity=JSON.stringify(['openai-project','openai-organization'].map(k=>headers.get(k)));
        if(scope!==undefined && identity!==scope) fail('account or project observation changed');
        scope=identity;
        if(page?.object!=='list' || page.error!=null || !Array.isArray(page.data) ||
            page.data.length>limit || page.data.some(m=>!modelMetadata(m))) fail('invalid page or model shape');
        bytes+=Buffer.byteLength(JSON.stringify(page));
        if(bytes>64*1024*1024 || data.length+page.data.length>100000) fail('aggregate read budget reached');
        const legacy=(page.has_more===false || !Object.hasOwn(page,'has_more')) && !Object.hasOwn(page,'first_id') && !Object.hasOwn(page,'last_id');
        const firstId=page.data[0]?.id??null,lastId=page.data.at(-1)?.id??null;
        if(!legacy && (typeof page.has_more!=='boolean'||page.first_id!==firstId||page.last_id!==lastId||
            page.has_more&&!lastId)) fail('invalid cursor or continuation metadata');
        for(const row of page.data){
            if(seen.has(row.id)) fail('repeated model or cursor');
            seen.add(row.id);
            if(!legacy && (row.created===undefined||row.owned_by===undefined)) fail('missing model creation time or owner');
            if(!legacy && prior && compare(prior,row)*(order==='asc'?1:-1)>=0) fail('creation time or tie order changed');
            prior=row;
        }
        data.push(...page.data);
        pages.push({after:after??null,firstId,lastId,hasMore:page.has_more??null,count:page.data.length,
            requestId:headers.get('x-request-id')??undefined});
        if(legacy || !page.has_more || pages.length>=(params.max_pages??1)){
            const state=legacy?'legacy-unverified':page.has_more?'partial':params.after?'suffix':'complete';
            Object.assign(summary,{state,complete:state==='complete',hasMore:page.has_more??null,
                nextPage:page.has_more?lastId:null,verifiedPages:pages.length-Number(legacy),
                scope:'one credential, observed headers and order; no snapshot guarantee'});
            receipt.modelLifecycle=data.map(m=>lifecycle(m));
            if(pages.length===1) return page;
            return {object:'list',data,first_id:data[0]?.id??null,last_id:lastId,has_more:page.has_more??null};
        }
        after=lastId;
        ({response,page}=await fetchNext({limit,order,after}));
    }
}

const optionalLimits=['max_images_per_1_minute','max_audio_megabytes_per_1_minute','max_requests_per_1_day','batch_1_day_max_input_tokens'];
export function rateEvidence(rows,projectId) {
    const entries=rows.map(row=>{
        const counters=Object.fromEntries(optionalLimits.map(key=>{
            const value=row[key];
            return [key,!Object.hasOwn(row,key)?{state:'unknown'}:Number.isSafeInteger(value)&&value>=0?
                {state:'verified',value}:{state:'invalid'}];
        }));
        return {id:row.id,model:row.model,counters,requestsPerMinute:row.max_requests_per_1_minute,
            tokensPerMinute:row.max_tokens_per_1_minute};
    });
    const invalid=entries.flatMap(row=>optionalLimits.filter(k=>row.counters[k].state==='invalid').map(k=>({id:row.id,field:k})));
    return {projectId,scope:'request-only',models:rows.length,entries,invalid,
        optionalCounters:invalid.length?'partial':'checked-when-present',unlimitedInferred:false};
}
