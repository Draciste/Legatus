// Compare explicit echoes. A missing property is not the same as a null
// value. No message text, arbitrary nested data or unbounded IDs in receipts.
const links=[
    ['previous_response_id','previousResponse',/^resp_[A-Za-z0-9_-]{1,235}$/],
    ['conversation','conversation',/^conv_[A-Za-z0-9_-]{1,235}$/],
];

function normalize(key,value,pattern) {
    if (key==='conversation' && value!==null && typeof value==='object' && !Array.isArray(value)) {
        if(typeof value.id!=='string') return undefined;
        value=value.id;
    }
    return value===null || typeof value==='string' && pattern.test(value) ? value : undefined;
}

export function observeHistory(receipt,request={},response={},newRequest=false) {
    let compared=false,missing=false,observed=false;
    for(const [key,name,pattern] of links) {
        const requested=name+'Requested',reported=name+'Observed';
        if(request[key]!==undefined) {
            const value=normalize(key,request[key],pattern);
            if(value===undefined) receipt.historyIssue??=name+'-invalid-request';
            else receipt[requested]=value;
        }
        if(response[key]!==undefined) {
            const value=normalize(key,response[key],pattern);
            if(value===undefined) receipt.historyIssue??=name+'-invalid-report';
            else {
                if(Object.hasOwn(receipt,reported) && receipt[reported]!==value) {
                    receipt.historyIssue??=name+'-changed';
                } else receipt[reported]=value;
                if(Object.hasOwn(receipt,requested) && value!==receipt[requested]) receipt.historyIssue??=name+'-mismatch';
                if(newRequest && value!=null && !Object.hasOwn(receipt,requested))
                    receipt.historyIssue??=name+'-not-requested';
            }
        }
        if(Object.hasOwn(receipt,requested)) {
            if(Object.hasOwn(receipt,reported)) compared=true;
            else if(receipt[requested]!==null) missing=true;
        }
        if(receipt[reported]!=null) observed=true;
    }
    if ((receipt.conversationRequested ?? receipt.conversationObserved) &&
        (receipt.previousResponseRequested ?? receipt.previousResponseObserved)) receipt.historyIssue??='ambiguous-history';
    if(receipt.historyIssue) receipt.historyVerification='conflicting';
    else if(missing) receipt.historyVerification='not-reported';
    else if(compared) receipt.historyVerification='matching';
    else if(observed) receipt.historyVerification='observed';
    return receipt.historyIssue;
}

// Do not let a later correct value conceal an earlier conflict.
export function observeStorage(receipt,response) {
    if(receipt.storeVerification==='conflicting') return;
    if(response.store!=null && (typeof response.store!=='boolean' ||
        typeof receipt.storeObserved==='boolean' && receipt.storeObserved!==response.store)) {
        receipt.storeVerification='conflicting';
        if(typeof response.store==='boolean') receipt.storeObserved=response.store;
        return;
    }
    if (typeof response.store==='boolean') receipt.storeObserved=response.store;
    if (typeof receipt.storeRequested==='boolean') receipt.storeVerification =
        typeof receipt.storeObserved!=='boolean' ? 'not-reported' :
        receipt.storeRequested===receipt.storeObserved?'matching':'conflicting';
}

export const tierName=t=>t==='fast'?'priority':t;
export function observeSettings(row,request,response) {
    row.storeRequested=request.store;
    row.requestedModel=request.model;
    observeStorage(row,response);
    if(response.model!=null) {
        if(typeof response.model!=='string'||!/^[\w.:-]{1,256}$/.test(response.model)) row.modelVerification='invalid';
        else {
            if(row.reportedModel && row.reportedModel!==response.model) row.modelVerification='conflicting';
            row.reportedModel=response.model;
            if(!['conflicting','invalid'].includes(row.modelVerification))
                row.modelVerification=row.reportedModel===row.requestedModel?'exact':'different-identifier';
        }
    }
    row.modelVerification??='not-reported';
    if (request.service_tier!=null) row.requestedServiceTier=request.service_tier;
    if(response.service_tier!=null) {
        const next=response.service_tier;
        if(typeof next!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(next)) row.tierVerification='invalid';
        else {
            if(row.reportedServiceTier && tierName(row.reportedServiceTier)!==tierName(next))
                row.tierVerification='conflicting';
            row.reportedServiceTier=next;
            if(!['conflicting','invalid'].includes(row.tierVerification))
                row.tierVerification=row.requestedServiceTier==null?'observed':
                    tierName(row.requestedServiceTier)===tierName(next)?'matching':'different';
        }
    }
    row.tierVerification??='not-reported';
    observeHistory(row,request,response);
}
