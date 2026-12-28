import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {readFile, writeFile, mkdir, mkdtemp, rm} from 'node:fs/promises';
import {buildClient, operationCatalog, runInvocation} from '../openai-agents.mjs';
import {withRealtimeReceiver} from '../openai-call-control.mjs';
import {testKey,callFixture} from './call-fixture.mjs';

// Fixed wire targets, distinct parent and child values. A simulated rejection stops
// polling and downloads after their first request. No real API key or connection.
test('each HTTP operation reaches its pinned SDK endpoint with the expected authority', async t => {
  const routes = JSON.parse(await readFile(new URL('http-routes.json', import.meta.url), 'utf8'));
  const other = ['live.audio','realtime.speech','realtime.translate', 'responses.pilot', 'responses.steer','responses.lanes', 'workspace.trigger', 'workspace.status'];
  const catalog = operationCatalog();
  assert.deepEqual(Object.keys(catalog).sort(), [...Object.keys(routes), ...other].sort());
  const dir = await mkdtemp(resolve(tmpdir(), 'legatus-wire-'));
  const blob = resolve(dir, 'file.txt');
  t.after(() => rm(dir, {recursive:true, force:true}));
  await writeFile(blob, 'fixture\n');
  const previousFetch = globalThis.fetch;
  globalThis.fetch = t.mock.fn(async () => { throw Error('unexpected network'); });
  t.after(() => { globalThis.fetch = previousFetch; });
  const calls = [];
  const previousKey=process.env.OPENAI_WEBHOOK_SECRET;
  process.env.OPENAI_WEBHOOK_SECRET=testKey;
  t.after(()=>previousKey===undefined?delete process.env.OPENAI_WEBHOOK_SECRET:process.env.OPENAI_WEBHOOK_SECRET=previousKey);
  const sdk = await buildClient('project-fixture', fileURLToPath(new URL('../agents-sdk/', import.meta.url)), async (url, params) => {
    calls.push([params.method, new URL(url.url ?? url).pathname, new Headers(params.headers)]);
    return Response.json({error:{message:'simulated',type:'invalid_request_error',code:'invalid_request'}}, {status:400});
  }, 'admin-fixture');
  const previous = process.exitCode;
  try {
    for (const [action, expected] of Object.entries(routes)) {
      const meta = catalog[action];
      const fields={input:'hello',filename:'file.txt',model:'gpt-4.1-mini',voice:'alloy',mime_type:'text/plain',bytes:8,transport:{type:'webrtc',sdp:'fixture'},purpose:'user_data',start_time:1,items:[],path:'/workspace/file.txt',completion_window:'24h',endpoint:'/v1/responses',input_file_id:'file_i'};
      const request=Object.fromEntries(meta.required.map(key=>[key,fields[key]??(meta.requestTypes?.[key]==='array'?[]:key+'_x')]));
      if(meta.bodyRequired||['admin.audit.list','vectorstores.batches.create','vectorstores.files.update'].includes(action))
          Object.assign(request,structuredClone(meta.exampleRequest));
      if(action==='environments.files.create')Object.assign(request,{file_id:'file_test',type:'file_id'});
      if(action==='containers.files.create')request.file_id='file_test';
      if(action==='responses.create'||action==='responses.multiagent.create'||action==='responses.inputtokens'||action==='responses.multiagent.inputtokens'||action==='responses.compact')Object.assign(request,{model:fields.model,input:'hello'});
      if(action==='sessions.events.create')request.events=[];
      if(action==='vectorstores.files.create')request.file_id='file_test';
      if(action==='vectorstores.search')request.query='fixture';
      if(action==='uploads.complete')request.part_ids=['part_a'];
      if(action==='images.generate')request.prompt='offline';
      const args={action,request};
      if(meta.id)args.id=action.includes('alerts.')?'alertnotif_test':action==='batches.wait'?'batch_x':'obj_id';
      if(meta.id && action.startsWith('admin.projects.') && !action.includes('alerts.'))args.id='proj_fixture';
      if(action==='skills.versions.content.retrieve')args.id='2';
      if(meta.inputFile===true)args.inputFile=blob;
      if(meta.outputFile===true)args.outputFile=resolve(dir,action+'.dat');
      if(action==='batches.wait')args.outputDirectory=resolve(dir,'test');
      if(action==='batches.wait')await mkdir(args.outputDirectory);
      if(action==='admin.projects.spendalerts.list')args.id='proj_fixture';
      if(['admin.projects.health.alerts.retrieve','admin.projects.spendalerts.retrieve'].includes(action))request.project_id='proj_fixture';
      if(action==='images.edit'){delete args.inputFile;Object.assign(request,{model:'gpt-image-2.6-flare',prompt:'offline',images:[{file_id:'file-fixture'}]});}
      if(action==='provenance.create')args.inputMediaType='image/png';
      if(action==='decisions.create')Object.assign(request,{model:'fixture',input:'fixture',questions:[{type:'predicate',instructions:'Evaluate fixture.'}]});
      calls.length = 0;
      process.exitCode = 0;
      if(meta.control)args.request=callFixture(action);
      await withRealtimeReceiver(()=>false,()=>runInvocation(sdk, args, () => {}));
      assert.equal(calls.length, 1, action);
      const [[method, pathname, headers]] = calls;
      const beta = headers.get('openai-beta');
      assert.equal(headers.get('authorization'),expected.includes(' openai-admin-api-key ')
        ? 'Bearer admin-fixture' : 'Bearer project-fixture',action);
      assert.equal([method, pathname, meta.kind, meta.credential, meta.startsRemoteWork ? 'job' : '-',
        meta.mutatesRemoteState ? 'write' : '-'].join(' '), expected, action);
      if (action.startsWith('responses.')) {
        assert.equal(beta, action.startsWith('responses.multiagent.') ? 'responses_multi_agent=v1' : null, action);
      }
      assert.equal(process.exitCode, 1, action);
    }
    assert.equal(globalThis.fetch.mock.callCount(), 0);
  } finally { process.exitCode = previous; }
});

test('doctor and qualifier reject an SDK missing a method outside the eight fixtures', async () => {
    const {spawnSync}=await import('node:child_process');
    const entry=fileURLToPath(new URL('../openai-agents.mjs',import.meta.url));
    const prepare=[
        "import {createRequire} from 'node:module';",
        "const {OpenAI}=createRequire("+JSON.stringify(fileURLToPath(new URL('../agents-sdk/package.json',import.meta.url)))+")('openai');",
        "const models=new OpenAI({apiKey:'offline',adminAPIKey:null}).models;",
        "if(typeof models.list!=='function')throw Error('Missing SDK test control');",
        "Object.getPrototypeOf(models).list=undefined;"
    ].join('');
    for (const command of ['doctor','qualify']) {
        const result=spawnSync(process.execPath,['--import','data:text/javascript;base64,'+Buffer.from(prepare).toString('base64'),entry,command],
            {encoding:'utf8',timeout:30000,windowsHide:true,env:{SystemRoot:process.env.SystemRoot??'',LEGATUS_UPDATE_MODE:'manual'}});
        assert.equal(result.status,1,result.stderr);
        const error=JSON.parse(result.stdout);
        assert.equal(error.dispatch,'not-attempted');
        assert.equal(error.message,'Installed SDK does not expose models.list');
    }
});
