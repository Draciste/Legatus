import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compareSpecifications,inspectIndex,inspectUpstream,interfacePin} from '../openai-interface-check.mjs';
import {operationCatalog} from '../openai-agents.mjs';

const schema=name=>({$ref:'#/components/schemas/'+name});
const json=scheme=>({content:{'application/json':{schema:scheme}}});
const specimen={
    openapi:'3.1.0',info:{title:'OpenAI API',version:'1.0'},
    paths:{
        '/answers':{post:{operationId:'create',requestBody:json(schema('Input')),
            responses:{200:json(schema('Shared'))}}},
        '/history':{get:{operationId:'retrieve',responses:{200:json({items:schema('Shared')})}}},
        '/unrelated':{get:{operationId:'other',responses:{200:{description:'No content'}}}}
    },
    components:{schemas:{
        Input:{allOf:[schema('Params')]},
        Params:{type:'object',properties:{tool:{oneOf:[schema('Input'),{type:'number',description:'seconds'}]}}},
        Shared:{type:'object',properties:{status:{type:'string',enum:['ok','partial']}}}
    }}
};
const key={operations:3,routes:{create:['POST','/answers','create'],read:['GET','/history','retrieve'],other:['GET','/unrelated','other']}};
test('OpenAPI drift reaches affected calls through recursion, composition and shared input and output types',()=>{
    for(const [mutate,affected,token] of [
        [s=>s.Shared.properties.status.enum.push('pending'),2,'/enum/2'],
        [s=>s.Params.properties.tool.oneOf[1].type='integer',1,'/type'],
        [s=>s.Input.required=['tool'],1,'/required'],
        [s=>s.Params.properties.tool.oneOf[1].description='minutes',1,'/description'],
        [s=>s.Params.properties.tool.oneOf[1].unit='hours',1,'/unit']]){
        const next=structuredClone(specimen);
        mutate(next.components.schemas);
        const result=compareSpecifications(specimen,next,key);
        assert.equal(result.impacted.length,affected);
        assert.deepEqual(result.impacted.map(x=>x.action),['create','read'].slice(0,affected));
        assert.ok(result.updates[0].paths[0].path.endsWith(token));
        assert.equal(result.newBehaviorEnabled,false);
    }
    const gone=structuredClone(specimen);
    delete gone.paths['/history'];
    assert.equal(compareSpecifications(specimen,gone,key).impacted[0].operation,'removed');
    assert.equal(compareSpecifications(specimen,structuredClone(specimen),key).state,'unchanged');
    for(const mutate of [s=>s.paths={},s=>delete s.components.schemas.Shared,s=>s.paths['/history'].get.operationId='create',
        s=>s.paths['/answers'].post.requestBody={$ref:'https://example.test/foreign.json'}]){
        const bad=structuredClone(specimen);
        mutate(bad);
        assert.throws(()=>compareSpecifications(specimen,bad,key),/OpenAPI|operation/);
    }
});

test('Release index checks actual SDK paths including literal and beta variants with the same method',()=>{
    const routes=JSON.parse(readFileSync(new URL('http-routes.json',import.meta.url)));
    const ops=operationCatalog();
    assert.equal(inspectIndex(ops,routes).routes,Object.keys(routes).length);
    for(const mutate of [p=>delete p.routes['responses.create'],p=>p.routes['responses.multiagent.create'][1]='/responses',
        p=>p.routes['models.list'][0]='POST',p=>p.routes['models.list'][2]='wrong',
        p=>p.documents.pricing.url='https://invalid.test/api.md']){
        const bad=interfacePin();
        mutate(bad);
        assert.throws(()=>inspectIndex(ops,routes,bad));
    }
});

test('Upstream comparison is explicit, host-bounded and reports partial or unusable evidence',async()=>{
    let calls=0;
    const fake=async(url,args)=>{
        calls++;
        assert.ok(!args.headers.Authorization&&args.redirect==='error');
        const u=new URL(url);
        if(u.pathname.endsWith('/commits'))return Response.json([{sha:'0'.repeat(40)}]);
        if(u.hostname==='raw.githubusercontent.com')return new Response('Not OpenAPI');
        if(u.hostname==='registry.npmjs.org')return Response.json({name:'openai',version:'501.0.0'});
        if(url.endsWith('/pricing.md'))return new Response('# Pricing\n'+'words '.repeat(60));
        return new Response('not public',{status:403});
    };
    await assert.rejects(inspectUpstream({online:false},fake));
    await assert.rejects(inspectUpstream({online:true,url:'http://example.test/'},fake));
    assert.equal(calls,0);
    const result=await inspectUpstream({online:true},fake);
    assert.equal(result.state,'incomplete');
    assert.equal(result.documents.pricing.state,'review');
    assert.equal(result.specification.state,'unverified');
    assert.equal(result.versions.openai.state,'review');
    assert.equal(result.counts.review,2);
    assert.equal(result.counts.unverified,Object.keys(interfacePin().documents).length+3);
    assert.equal(result.writes,false);
});
