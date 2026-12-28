// Reviewed intersections of request variants. Preserve supported alternatives
// and future optional fields. No downloaded schema is executed at runtime.
const object=v=>v!==null && typeof v==='object' && !Array.isArray(v);
const text=v=>typeof v==='string' && v.trim().length>0;
const identifier=v=>typeof v==='string' && /^[A-Za-z0-9_-]{1,256}$/.test(v);
const list=v=>Array.isArray(v) && v.length>0;
const model='gpt-6.2-sol';
const live={model:'gpt-live-1.2'};
const image='gpt-image-2.6-flare';
const preview='Describe a quiet garden.';
const simple=Object.freeze({
    'agents.create':[{model}],
    'responses.compact':[{model,input:preview},['model']],
    'responses.multiagent.compact':[{model,input:preview},['model']],
    'images.generate':[{model:image,prompt:preview}],
    'images.edit':[{model:image,prompt:preview,images:[{file_id:'file_example'}]},['prompt'],
        {'multipart':['image','model','prompt'],'json':['prompt','one of images or previous_request_id']}],
    'environments.create':[{environment:{type:'openai_hosted'}}],
    'environments.files.create':[{path:'/workspace/example.txt',type:'file_id',file_id:'file_example'},['path','type'],
        {file_id:['file_id'],inline:['data']}],
    'vectorstores.search':[{query:'Delivery date'}],
    'vectorstores.files.create':[{file_id:'file_example'}],
    'uploads.complete':[{part_ids:['part_example']}],
    'conversations.update':[{metadata:{category:'example'}}],
    'skills.update':[{default_version:'1'}],
    'containers.create':[{name:'Review'}],
    'live.create':[{session:live,transport:{type:'webrtc',sdp:'<replace with local offer>'}}],
    'live.audio':[{session:{...live,audio:{format:{type:'audio/pcm',rate:24000}}}}],
    'automations.create':[{name:'Review',type:'once',target:{type:'existing_session',
        session_id:'sess_example',instructions:'Summarize the results.'},run_at:2000000000},['name','type','target'],
        {once:['run_at'],periodic:['expression','timezone']}],
    'vaults.credentials.create':[{name:'Example',auth:{type:'static_bearer',mcp_server_url:'https://example.invalid/mcp',
        token:'<supply privately>'}},['name','auth'],{static_bearer:['mcp_server_url','token'],
        mcp_oauth:['mcp_server_url','access_token'],environment_variable:['secret_name','secret_value','networking']}],
});
export function describeRequest(name,entry,uploadField){
    const definition=simple[name];
    if(definition) {
        const [example,fields=Object.keys(example),alternatives]=definition;
        entry.bodyRequired=fields;
        entry.required=[...new Set([...entry.required,...fields])];
        entry.exampleRequest=structuredClone(example);
        entry.schemaSource='openai@7.82.1';
        if(alternatives) entry.bodyVariants=structuredClone(alternatives);
    }
    if(uploadField) entry.launcherSupplies={[uploadField]:'inputFile'};
    if(name==='uploads.transfer') entry.launcherSupplies={bytes:'inputFile size',filename:'inputFile base name'};
    if(name==='live.audio') entry.launcherSupplies={transport:'WebSocket',audio:'inputFile'};
}
export function checkRequestFields(name,q,local=false){
    const need=(condition,field)=>{
        if(!condition) throw Error('A valid request.'+field+' is required for '+name+'.');
    };
    switch(name){
        case 'responses.multiagent.compact':
        case 'responses.compact':
        case 'agents.create':
            need(text(q.model),'model');break;
        case 'containers.create':need(text(q.name),'name');break;
        case 'skills.update': need(text(q.default_version),'default_version');break;
        case 'conversations.update':
            need(q.metadata===null || object(q.metadata) && Object.values(q.metadata).every(v=>typeof v==='string'),'metadata');break;
        case 'images.generate':
        case 'images.edit':
            if(name==='images.generate'||local||q.model!==undefined)need(text(q.model),'model');
            need(typeof q.prompt==='string' && (name!=='images.edit'||local||[...q.prompt].length>0 && [...q.prompt].length<=32000),'prompt');
            break;
        case 'vectorstores.files.create':need(identifier(q.file_id),'file_id');break;
        case 'vectorstores.search':
            need(text(q.query)||list(q.query)&&q.query.every(text),'query');break;
        case 'uploads.complete':
            need(list(q.part_ids)&&q.part_ids.every(identifier)&&new Set(q.part_ids).size===q.part_ids.length,'part_ids');break;
        case 'environments.create':
            need(object(q.environment)&&q.environment.type==='openai_hosted','environment');break;
        case 'environments.files.create':
            need(q.type==='file_id' && identifier(q.file_id) && !Object.hasOwn(q,'data') ||
                q.type==='inline' && typeof q.data==='string' && !Object.hasOwn(q,'file_id'),'type');break;
        case 'live.create':
        case 'live.audio':
            need(object(q.session)&&text(q.session.model),'session.model');break;
        case 'automations.create':
        case 'automations.update': {
            const full=name==='automations.create';
            if(full||q.name!==undefined)need(text(q.name)&&[...q.name].length<=256,'name');
            if(full||q.target!==undefined){
                const target=q.target;
                need(object(target)&&(target.type==='existing_session'&&identifier(target.session_id)&&typeof target.instructions==='string'||
                    target.type==='new_session'&&object(target.environment)&&Array.isArray(target.input)),'target');
            }
            if(full)need(['once','periodic'].includes(q.type),'type');
            if(q.type==='once' || q.run_at!==undefined)
                need(Number.isSafeInteger(q.run_at)&&q.run_at>=0 && q.type!=='periodic' && q.expression===undefined && q.timezone===undefined,'run_at');
            if(q.type==='periodic'||q.expression!==undefined)need(text(q.expression)&&q.expression.length<=256,'expression');
            if(q.type==='periodic'||q.timezone!==undefined){
                need(text(q.timezone)&&q.timezone.length<=128,'timezone');
                try { new Intl.DateTimeFormat('en',{timeZone:q.timezone}); }catch { need(false,'timezone'); }
            }
            break;
        }
        case 'vaults.credentials.create':{
            const auth=q.auth;
            need(text(q.name),'name');
            need(object(auth)&&Object.hasOwn(simple[name][2],auth.type),'auth.type');
            for(const field of simple[name][2][auth.type]) need(field==='networking'?object(auth[field]):text(auth[field]),'auth.'+field);
            break;
        }
    }
}
