// Isolated test clients. Run after npm ci here, separate from the SDK and updater.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {join,resolve,relative} from 'node:path';
import {readFileSync,realpathSync} from 'node:fs';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';

const from=createRequire(import.meta.url);
const local=fileURLToPath(new URL('.',import.meta.url));
const root=resolve(process.argv[2] || resolve(local,'../..'));
const expected=JSON.parse(readFileSync(join(local,'package.json'),'utf8')).dependencies;
const release=JSON.parse(readFileSync(join(root,'scripts','RELEASE.json'),'utf8')).version;
async function load(id){
    const name='@modelcontextprotocol/'+id.split('/')[0];
    const dir=realpathSync(join(local,'node_modules',name));
    const file=realpathSync(from.resolve('@modelcontextprotocol/'+id));
    assert.ok(!relative(dir,file).startsWith('..'));
    const item=JSON.parse(readFileSync(join(dir,'package.json'),'utf8'));
    assert.equal(item.version,expected[name]);
    return import(pathToFileURL(file));
}
const legacy='2025-11-25',modern='2026-07-28',ns='io.modelcontextprotocol/';
const server=join(root,'scripts','openai-workbench-mcp.mjs');
function cachePolicy(message) {
    assert.equal(message?.cacheScope,'private');
    assert.equal(message.ttlMs,0);
    assert.equal(message.resultType,'complete');
    assert.equal(message._meta[ns+'serverInfo'].name,'legatus-mcp');
    assert.equal(message._meta[ns+'serverInfo'].version,release);
}
async function check(clientSDK,mode,profile) {
    const {Client}=await load(clientSDK===1?'sdk/client/index.js':'client');
    const {StdioClientTransport}=await load(clientSDK===1?'sdk/client/stdio.js':'client/stdio');
    const options=mode==='default'?{}:{versionNegotiation:{mode:mode==='pin'?{pin:modern}:mode}};
    const client=new Client({name:'legatus-protocol-check',version:'1.0.0'},options);
    const dir=await mkdtemp(join(tmpdir(),'legatus-mcp-č-'));
    const env={LEGATUS_UPDATE_MODE:'manual',LEGATUS_STATE_DIR:dir,LEGATUS_UPDATE_DIR:join(dir,'update'),
        LEGATUS_MCP_REMOTE_PROJECT:'',LEGATUS_MCP_REMOTE_IDS:'',LEGATUS_MCP_TASK_DIR:''};
    const folders=[join(dir,'jobs'),join(dir,'results')].slice(0,profile);
    const transport=new StdioClientTransport({command:process.execPath,args:[server,...folders],env,cwd:dir,stderr:'pipe'});
    const sent=[],received=[];
    const send=transport.send.bind(transport),start=transport.start.bind(transport);
    transport.send=async (m,...rest)=>{sent.push(m);return send(m,...rest);};
    transport.start=async()=>{
        const receive=transport.onmessage;
        transport.onmessage=(m,...rest)=>{received.push(m);return receive(m,...rest);};
        return start();
    };
    const call=(name,args={},opts={})=>clientSDK===2?client.callTool({name,arguments:args},opts):client.callTool({name,arguments:args},undefined,opts);
    const value=row=>{assert.ok(!row.isError);return JSON.parse(row.content[0].text);};
    try {
        for(const folder of folders) await mkdir(folder,{mode:0o700});
        await client.connect(transport);
        const tools=(await client.listTools()).tools;
        const want=['find_action','update_status','review_funding','plan_work'];
        if(profile>0)want.push('list_jobs');
        if(profile>1)want.push('read_result','list_results');
        assert.deepEqual(tools.map(t=>t.name).sort(),want.sort());
        const era=['auto','pin'].includes(mode)?'modern':'legacy';
        const version=clientSDK===2?client.getNegotiatedProtocolVersion():received.find(m=>m.result?.protocolVersion)?.result.protocolVersion;
        assert.equal(version,era==='modern'?modern:legacy);
        if(clientSDK===2)assert.equal(client.getProtocolEra(),era);
        assert.equal(client.getServerVersion().name,'legatus-mcp');
        assert.equal(client.getServerVersion().version,release);
        if(era==='modern') {
            assert.ok(!sent.some(m=>m.method==='initialize'));
            const discovery=await client.discover();
            assert.ok(discovery.supportedVersions.includes(modern));
            await client.listTools();
            assert.ok(sent.filter(m=>m.method==='tools/list').length>=2);
            for(const method of ['server/discover','tools/list']){
                const requests=sent.filter(m=>m.method===method);
                assert.ok(requests.length>0,method);
                for(const request of requests){
                    assert.equal(request.params._meta[ns+'protocolVersion'],modern);
                    cachePolicy(received.find(m=>m.id===request.id)?.result);
                }
            }
        } else {
            assert.ok(sent.some(m=>m.method==='notifications/initialized'));
            await client.setLoggingLevel('notice');
            const list=sent.find(m=>m.method==='tools/list');
            assert.ok(!Object.hasOwn(received.find(m=>m.id===list.id).result,'ttlMs'));
        }
        const data=value(await call('update_status'));
        assert.equal(data.installed,release);
        assert.equal(data.clientObservation.version,release);
        const discovery=value(await call('find_action',{query:'models.retrieve',limit:1}));
        assert.equal(discovery.version,release);
        assert.equal(discovery.matches[0].action,'models.retrieve');
        const plan={action:'responses.create',scope:{organization:'org-example',project:'proj_example'},
            request:{model:'gpt-6-luna',input:'Kontrola 🦉',max_output_tokens:128,store:false}};
        const preview=value(await call('plan_work',plan));
        assert.equal(preview.state,'review');
        assert.equal(preview.dispatch,false);
        assert.equal(preview.costs.subtotalUsd,null);
        assert.ok(preview.unresolved.includes('token-forecast'));
        const counted=value(await call('plan_work',{...plan,forecast:{inputTokens:9,outputTokens:5},freeOnly:true}));
        assert.equal(counted.state,'blocked');
        assert.ok(!counted.unresolved.includes('token-forecast'));
        assert.ok(counted.unresolved.includes('no-guaranteed-free-reservation'));
        const incomplete=await call('plan_work',{...plan,forecast:{inputTokens:9}});
        assert.equal(incomplete.isError,true);
        assert.ok(incomplete.content[0].text.includes('forecast.outputTokens'));
        const planning=[preview.inputCounting.basis,counted.inputCounting.basis,incomplete.structuredContent.code];
        for(const request of sent.filter(m=>m.method==='tools/call')){
            const result=received.find(m=>m.id===request.id)?.result;
            assert.ok(result && !Object.hasOwn(result,'ttlMs') && !Object.hasOwn(result,'cacheScope'));
        }
        const controller=new AbortController();
        controller.abort();
        await assert.rejects(call('update_status',{},{signal:controller.signal}));
        if(era==='legacy')await client.ping();
        else await assert.rejects(client.ping(),{code:'METHOD_NOT_SUPPORTED_BY_PROTOCOL_VERSION'});
        assert.equal(value(await call('update_status')).installed,release);
        return {release,clientSDK,mode,version,profile,tools:want,planning,covered:sent.map(m=>m.method)};
    } finally {
        await client.close().finally(()=>rm(dir,{recursive:true,force:true}));
    }
}

for(const profile of [0,1,2]) {
    for(const [sdk,mode] of [[1,'default'],[2,'default'],[2,'legacy'],[2,'auto'],[2,'pin']]) {
        try { console.log(JSON.stringify(await check(sdk,mode,profile))); }
        catch(error) {
            process.exitCode=1;
            console.error(JSON.stringify({profile,sdk,mode,error:String(error.message).slice(0,650),at:error.stack?.split('\n').find(l=>l.includes('check.mjs'))}));
        }
    }
}
