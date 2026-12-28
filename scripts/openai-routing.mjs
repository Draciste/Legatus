// Public model and endpoint facts are planning evidence, never authority to
// change a request's origin or a project's residency policy.
export const routingSnapshot='2026-12-28';
const fast=new Set(('gpt-4.1 gpt-4.1-mini gpt-4o gpt-4o-mini gpt-5.1 gpt-5.2 gpt-5.4 gpt-5.4-mini '+
    'gpt-5.5 gpt-5.6-sol gpt-5.6-terra gpt-5.6-luna gpt-6-astra gpt-6-sol gpt-6-luna gpt-6.1-sol '+
    'gpt-6.1-terra gpt-6.2-sol gpt-6.2-astra gpt-6.3-astra').split(' '));
const regions=new Map(Object.entries({
    us:'us',usa:'us','united states':'us',eu:'eu',europe:'eu',au:'au',australia:'au',jp:'jp',japan:'jp',
    in:'in',india:'in',ca:'ca',canada:'ca',sg:'sg',singapore:'sg',kr:'kr','south korea':'kr',
    gb:'gb',uk:'gb','united kingdom':'gb',ae:'ae',uae:'ae','united arab emirates':'ae',global:'global'
}));
export function baseModel(model){
    return typeof model==='string'? model.replace(/-\d{4}-\d\d-\d\d$/,'') : '';
}
export const supportsFast=model=>fast.has(baseModel(model));
export function normalizedTier(value,model){
    if(['standard','default','background'].includes(value)) return 'standard';
    return value==='priority' && supportsFast(model)?'fast':value;
}
function regionFromHost(host){
    if(host==='api.openai.com')return 'global';
    const prefix=/^([a-z]{2})\.api\.openai\.com$/.exec(host)?.[1];
    return prefix && regions.get(prefix)===prefix ? prefix:null;
}
export function normalizedRegion(raw){
    if(typeof raw!=='string') return null;
    const value=raw.trim().toLowerCase();
    return regions.get(value)??regionFromHost(value);
}
export function endpointInfo(endpoint){
    if(endpoint==null)return {};
    if(typeof endpoint!=='string')return {issue:'unknown-endpoint'};
    const raw=endpoint.trim();
    if(/[\s\\?#%]|(?:^|\/)\.{1,2}(?:\/|$)/.test(raw))return {issue:'unknown-endpoint'};
    let pathname=raw,origin;
    if(/^https:\/\//i.test(raw)){
        if(!/^https:\/\/[a-z0-9.-]+(?::443)?\//i.test(raw))return {issue:'unknown-host'};
        let url;
        try{url=new URL(raw);}catch{return {issue:'unknown-endpoint'};}
        origin=regionFromHost(url.hostname);
        if(!origin || url.port || url.username || url.password) return {issue:'unknown-host'};
        pathname=url.pathname;
    }
    if(!/^\/(?:[a-zA-Z0-9._-]+\/)*[a-zA-Z0-9._-]+\/?$/.test(pathname))return {issue:'unknown-endpoint'};
    if(/^\/v\d+\//.test(pathname) && !pathname.startsWith('/v1/'))return {issue:'unknown-api-version'};
    return {path:(pathname.startsWith('/v1/')?'':'/v1')+pathname.replace(/\/$/,''),origin};
}
export function routeAssessment(input){
    const {region:raw,model,tools,mode,service_tier:tier}=input;
    const api=endpointInfo(input.endpoint);
    const region=raw==null?api.origin??null:normalizedRegion(raw);
    const issues=[];
    const name=baseModel(model);
    const selected=normalizedTier(mode??tier,model);
    if(api.issue)issues.push(api.issue);
    if(raw!=null && !region) issues.push('unknown-region');
    if(api.origin && region && api.origin!==region)issues.push('region-host-conflict');
    if(selected==='ultrafast' && !['gpt-6-astra','gpt-6.1-sol','gpt-6.2-sol','gpt-6.2-astra'].includes(name))issues.push('ultrafast-support-unverified');
    if(region==='eu' && selected==='fast' && ['gpt-6-astra','gpt-6-sol'].includes(name))issues.push('eu-fast-unavailable');
    if(region && !['us','global'].includes(region) && selected==='ultrafast' &&
        !(region==='eu'&&name==='gpt-6.1-sol'))issues.push('ultrafast-region-unavailable');
    if(region && !['us','eu','global'].includes(region)){
        if(['au','in','jp'].includes(region) && name==='gpt-6-luna'){
            if(selected!=='standard')issues.push('regional-standard-only');
            if(input.context?.usesTools || input.context?.uses_tools || tools!==undefined &&
                (!Array.isArray(tools) || tools.some(tool=>!['function','custom'].includes(tool?.type))))
                issues.push('regional-hosted-tools-unavailable');
            if(api.path && !['/v1/responses','/v1/chat/completions'].includes(api.path)) issues.push('regional-endpoint-unverified');
        }else issues.push('regional-processing-unverified');
    }
    return {region,normalizedEndpoint:api.path,issues};
}
export const euFastDeadline=model=>/^gpt-5\.(?:2|4(?:-mini)?)(?:-\d{4}-\d\d-\d\d)?$/.test(model)?'2027-01-11':null;
export function assessPricing(input){
    const route=routeAssessment(input), {region,issues}=route;
    const {model,mode,regionalProcessing:regional,fedRAMP:fed,privateInference:confidential}=input;
    const tier=normalizedTier(mode,model),name=baseModel(model);
    const residency=regional===true || region && region!=='global';
    const flags=['regionalProcessing','fedRAMP','privateInference'];
    for(const key of flags)if(input[key]!==undefined && typeof input[key]!=='boolean')issues.push('invalid-'+key);
    for(const key of Object.keys(input)) if(/^(?:regional|residency|fedramp|private[_-]?inference|region$)/i.test(key) &&
        ![...flags,'region'].includes(key))issues.push('unrecognized-routing-field');
    if(regional===false && residency || region==='global' && regional)issues.push('regional-scope-conflict');
    if(regional && !region)issues.push('region-required');
    if((mode==='priority'||mode==='fast') && !supportsFast(model))issues.push('fast-support-unverified');
    if(input.reportedServiceTier!==undefined && normalizedTier(input.reportedServiceTier,model)!==tier)
        issues.push('effective-tier-conflict');
    if(confidential && (residency||fed||tier!=='standard'||input.background_options!=null))issues.push('private-combination-unverified');
    if(residency && fed && name!=='gpt-6.3-astra')issues.push('combined-premium-unverified');
    const premiumEligible=/^gpt-(?:5\.(?:4(?:-(?:mini|nano|pro))?|5(?:-pro)?|6-(?:sol|terra|luna))|6(?:\.[123])?-(?:astra|sol|terra|luna))$/.test(name);
    const earlier=/^gpt-(?:4(?:\.1|o)(?:-mini)?|5\.[12](?:-pro)?)$/.test(name);
    if(residency && !premiumEligible && !earlier)issues.push('regional-price-unverified');
    if((residency||fed||confidential) && (['regionalIncluded','premiumIncluded'].some(k=>input.pricing?.[k]!==undefined && input.pricing[k]!==false) ||
        input.pricing?.scope!=null && input.pricing.scope!=='global-only'))
        issues.push('supply-global-base-rates');
    const percent=confidential?40:fed||residency && premiumEligible?10:0;
    return {...route,snapshot:routingSnapshot,requestedTier:input.service_tier??null,reportedTier:input.reportedServiceTier??null,
        normalizedMode:tier,scope:issues.length?'unverified':confidential?'private-inference':residency?
            fed?'regional-fedramp':'regional':fed?'fedramp':'global-only',premiumPercent:issues.length?null:percent,
        tokenRatesOnly:true,dispatchRegionChanged:false,accessVerified:false};
}
