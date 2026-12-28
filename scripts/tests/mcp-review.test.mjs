import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewMcp} from '../openai-mcp-review.mjs';

const project='proj_1',scopeId='resp_1',name='get_doc',output='🕊 東京',params={topic:'test'},server_label='Docs';
const surface='responses',server_url='https://example.test/mcp';
const call={type:'mcp_call',name,server_label,id:'call_1',approval_request_id:'r1',arguments:JSON.stringify(params),status:'completed',output};
const evidence={surface,project,scopeId,tool:{type:'mcp',server_label,server_url,allowed_tools:[name],require_approval:'always'},
    inventory:{type:'mcp_list_tools',server_label,tools:[{name}]},call,
    approvalRequest:{type:'mcp_approval_request',name,server_label,id:'r1',arguments:JSON.stringify(params)},
    approvalResponse:{type:'mcp_approval_response',approval_request_id:'r1',approve:true}};
const expected={surface,project,scopeId,serverLabel:server_label,allowedTools:[name],name,arguments:params,approval:'approve',
    approvalId:'r1',callId:call.id,output,destination:{server_url}};
const plan={expected,evidence};
test('Remote tools keep identity, destination, disclosure, approval and output independent across transports',()=>{
    for(const channel of ['responses','live','realtime']){
        const base=structuredClone(plan);
        base.evidence.surface=base.expected.surface=channel;
        if(channel!=='responses')delete base.evidence.call.status;
        assert.equal(reviewMcp(base).state,'matched');
        for(const [reason,change] of [['context',e=>e.project='proj_2'],['server',e=>e.tool.connector_id='connector_gmail'],
            ['server',e=>e.tool.server_url+='?private=value'],['tool-scope',e=>e.tool.allowed_tools.push('post')],
            ['inventory',e=>e.inventory.tools.push({name})],['inventory',e=>e.inventory.isError=true],
            ['approval-request',e=>e.approvalRequest.arguments='{}'],['approval-link',e=>e.call.approval_request_id='other'],
            ['approval-decision',e=>e.approvalResponse.approve=false],['call',e=>e.call.arguments='{"topic":"wrong"}'],
            ['outcome',e=>e.call.output='different'],['outcome',e=>e.call.status='failed'],['outcome',e=>e.call.error={}]]){
            const bad=structuredClone(base);
            change(bad.evidence);
            assert.equal(reviewMcp(bad).reason,reason);
        }
        base.evidence.call.output=base.expected.output='{"isError":true,"content":[{"type":"text","text":"ok"}]}';
        assert.equal(reviewMcp(base).reason,'outcome');
        base.expected.approval='deny';
        base.evidence.approvalResponse.approve=false;
        assert.equal(reviewMcp(base).reason,'call-after-decline');
        delete base.evidence.call;
        delete base.expected.callId;
        assert.equal(reviewMcp(base).state,'decline-recorded');
        assert.equal(reviewMcp(base).execution,'unverified');
    }
});
test('Agent approval binds its turn and a restored tunnel requires a new connection record',()=>{
    const a=structuredClone(plan);
    const t='turn_1';
    a.evidence.surface=a.expected.surface='agents';
    a.evidence.turnId=a.expected.turnId=a.evidence.call.turn_id=t;
    delete a.evidence.call.approval_request_id;
    a.evidence.call.arguments=params;
    delete a.evidence.tool.server_url;
    a.evidence.tool.transport={type:'http',server_url};
    a.evidence.approvalRequest={type:'mcp_approval_request',turn_id:t,request_id:'r1',request:{type:'mcp_tool_call',name,server_label,arguments:params}};
    a.evidence.approvalResponse={type:'agent.session.input.mcp_approval_request_result',request_id:'r1',
        response:{type:'mcp_tool_call',decision:'approve'}};
    assert.equal(reviewMcp(a).state,'matched');
    a.evidence.call.turn_id='another';
    assert.equal(reviewMcp(a).reason,'call');
    const b=structuredClone(plan);
    delete b.evidence.tool.server_url;
    b.evidence.tool.tunnel_id='tunnel_test';
    Object.assign(b.expected,{destination:{tunnel_id:'tunnel_test'},connectionId:'c1',organization:'org_A'});
    b.evidence.tunnel={id:'tunnel_test',organization:'org_A',connectionId:'c1',project,state:'connected',scopeId};
    assert.equal(reviewMcp(b).state,'matched');
    for(const change of [{project:'proj_2'},{organization:'org_B'},{connectionId:'c2'},{state:'disconnected'}]){
        const bad=structuredClone(b);
        Object.assign(bad.evidence.tunnel,change);
        assert.equal(reviewMcp(bad).reason,'tunnel');
    }
    b.expected.connectionId=b.evidence.tunnel.connectionId='c2';
    assert.equal(reviewMcp(b).state,'matched');
});
