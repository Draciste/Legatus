import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  readdir,
  realpath,
  readFile,
  copyFile,
  cp,
  symlink,
  chmod
} from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { schedule } from './schedule.mjs';
import { product } from './product.mjs';
import { activate, autoEligible, contract, rollback, verifySelection } from './managed.mjs';
import { codeDir, probeEntries, run } from './process.mjs';
import { pathToFileURL } from 'node:url';
import { windowsReplacementEvidence, withCleanup } from './diagnostics.mjs';
import { announcement, execute, needsRefresh, parse, refresh, status } from './cli.mjs';
import { cachedStatus, publish } from './notice.mjs';
import { claim, notificationStatus, productOffer } from './decisions.mjs';
import {
  atomic,
  compare,
  context,
  day,
  digest,
  isCurrentVerifier,
  json,
  lock,
  marker,
  readRelease,
  settings,
  source
} from './core.mjs';
import { archivePath, boundStatement, extract } from './verify.mjs';

async function temp(t) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'release maintenance ü ')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
test('passive update status identifies an absent local lock owner without removing its lock',async t=>{
  const home=await temp(t);
  const probe=spawnSync(process.execPath,['-p','process.pid'],{timeout:15000,encoding:'utf8',windowsHide:true});
  assert.equal(probe.status,0,probe.stderr);
  const owner={pid:Number(probe.stdout.trim()),host:os.hostname(),since:new Date(0).toISOString()};
  const file=path.join(home,'update.lock');
  await writeFile(file,JSON.stringify(owner));
  const ctx=await context(source);
  const observed=await status({...ctx,stateDir:home});
  assert.equal(observed.maintenanceOwner?.state,'pid-absent');
  assert.equal(observed.passiveCheckBlock,'maintenance-lock');
  assert.match(announcement(observed),/local PID is absent/);
  await assert.rejects(lock(home,()=>assert.fail('stale lock admitted a writer')),{code:'UPDATE_LOCKED'});
  const foreign={...owner,host:'remote-host.fixture'};
  await writeFile(file,JSON.stringify(foreign));
  assert.equal((await status({...ctx,stateDir:home})).maintenanceOwner?.state,'unverified');
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),foreign);
});
test('an unresolved lock cannot be hidden by a cached success, null or PID reuse', async t => {
  const dir = await temp(t);
  const ctx = { stateDir: dir, root: dir, local: '0.3.9', managed: null, ownership: 'git' };
  const file = path.join(dir, 'update.lock');
  const observed = Date.now() - 3 * day;
  const cache = { release: { value: { version: ctx.local }, at: observed } };
  for (const [body, state] of [
    ['null', 'unverified'], ['false', 'unverified'], ['{', 'unverified'],
    [JSON.stringify({ host: 'elsewhere.invalid', pid: process.pid, since: new Date().toISOString() }), 'unverified'],
    [JSON.stringify({ host: os.hostname(), pid: process.pid, since: new Date().toISOString() }), 'pid-present']
  ]) {
    await writeFile(file, body);
    const result = await status(ctx, cache);
    assert.equal(result.maintenanceOwner.state, state);
    assert.equal(result.available, 'current');
    assert.equal(result.passiveCheckBlock, 'maintenance-lock');
    assert.equal(result.passiveRefreshEligible, false);
    assert(result.releaseAgeMs >= 3 * day);
    assert.equal(await readFile(file, 'utf8'), body);
  }
  await rm(file);
  assert.equal((await status(ctx, cache)).maintenanceLock, null);
  if (process.platform === 'win32' && /^[A-Za-z0-9._-]+$/.test(os.hostname())) {
    const owner = { host: os.hostname().toUpperCase(), pid: process.pid, since: new Date().toISOString() };
    await writeFile(file, JSON.stringify(owner));
    assert.equal((await status(ctx, cache)).maintenanceOwner.state, 'pid-present');
    await assert.rejects(lock(dir, () => assert.fail('same PID bypassed the writer')),
      e => e.code === 'UPDATE_LOCKED' && e.ownerObservation.state === 'pid-present');
  }
});
const reported = (version) => ({
  tag_name: 'v' + version,
  id: 42,
  draft: false,
  prerelease: false,
  immutable: true,
  html_url: 'https://github.com/' + product.repo + '/releases/tag/v' + version
});
// Keep notification/installation tests offline even when they exercise a real
// client with passive checks enabled and no host balance descriptors.
const freshPlatform=checked=>({at:checked,checked,dates:{},funding:{checked,candidates:[],versions:{},
  reports:{connector:'unavailable',schema:'unavailable'},automaticInvocation:false}});
test('default notify, checkout status is offline and refresh only changes its private cache', async (t) => {
  const dir = await temp(t),
    ctx = { stateDir: dir, root: dir, local: '0.3.9', managed: null, ownership: 'git' };
  assert.equal((await settings(ctx)).mode, 'notify');
  assert.equal((await status(ctx)).available, 'unknown');
  assert.deepEqual(await readdir(dir), []);
  let calls = 0,
    packages = 0;
  const opts = {
    now: day,
    fetchRelease: async (_url, { etag }) => {
      calls++;
      return etag ? { status: 304 } : { status: 200, etag: '"a"', bytes: JSON.stringify(reported('0.3.10')) };
    },
    inventory: async () => {
      packages++;
      return [];
    }
  };
  let c = await refresh(ctx, opts);
  const historical = await status(ctx, c);
  assert.equal(historical.notifications[0].state,'needs-refresh');
  assert.equal(historical.notifications[0].freshness,'stale');
  const current = Date.now();
  const recent = { ...c, release:{ ...c.release, at:current, checked:current } };
  assert.match(announcement(await status(ctx, recent)), /0\.3\.10 is available/);
  for (const clock of [{at:null,checked:null},{at:current+86400000,checked:current+86400000}]) {
    const snapshot = await status(ctx, { ...c, release:{ ...c.release, ...clock } });
    assert.equal(snapshot.notifications[0].state,'needs-refresh');
    assert.doesNotMatch(announcement(snapshot) ?? '', /0\.3\.10 is available/);
  }
  // Injected release/inventory readers leave the independent platform clock untouched.
  assert.equal(needsRefresh(c, day + 10), true);
  assert.equal(needsRefresh({...c,platform:freshPlatform(day)}, day + 10), false);
  c = await refresh(ctx, { ...opts, now: 2 * day + 1 });
  assert.equal(calls, 2);
  assert.equal(packages, 1);
  assert.equal(c.release.value.version, '0.3.10');
  c = await refresh(ctx, {
    ...opts,
    scope: 'product',
    force: true,
    now: 3 * day,
    fetchRelease: async () => {
      throw Object.assign(Error('limited'), { status: 429, retryAt: 4 * day });
    }
  });
  assert.equal(c.release.value.version, '0.3.10');
  assert.equal(c.release.error, 'limited');
  c = await refresh(ctx, { ...opts, scope: 'product', force: true, now: 3 * day + 1 });
  assert.equal(calls, 2);
  assert.deepEqual(await readdir(dir), ['cache.json']);
});
test('an unbacked 304 is retried and bad status never becomes current', async (t) => {
  const dir = await temp(t);
  const ctx = { stateDir: dir };
  let calls = 0;
  const cache = await refresh(ctx, {
    scope: 'product',
    fetchRelease: async () =>
      ++calls === 1 ? { status: 304 } : { status: 200, bytes: JSON.stringify(reported('1.0.0')) }
  });
  assert.equal(calls, 2);
  assert.equal(cache.release.value.version, '1.0.0');
  assert.throws(() => readRelease({ ...reported('1.0.0'), prerelease: true }), /Unrecognized stable release/);
  assert.throws(() => readRelease({ ...reported('1.0.0'), html_url: 'https://example.com/' }), /Unrecognized stable release/);
});
test('strict versions, compatibility and update options', () => {
  assert(compare('0.3.100', '0.3.20') > 0);
  assert(autoEligible('0.3.20', '0.3.100'));
  assert(!autoEligible('0.3.20', '0.4.0'));
  assert(!autoEligible('1.4.4', '2.0.0'));
  assert(autoEligible('1.4.4', '1.5.0'));
  for (const a of [
    ['apply', '--version', '01.1.0'],
    ['rollback', '--fresh'],
    ['configure', '--mode', 'always'],
    ['configure', '--unpin', '--pin', '1.0.0']
  ])
    assert.throws(() => parse(a), /Invalid or conflicting stable version|Unknown or repeated option|Choose --mode/);
  assert.equal(isCurrentVerifier('22.0.0'), false);
  assert.equal(isCurrentVerifier('22.22.2'), true);
  assert.equal(isCurrentVerifier('23.0.0'), false);
});
test('scheduler templates carry the selected installation through native quoting', () => {
  const ctx = { root: path.join(os.tmpdir(), 'x & $A %i'), managed: null };
  const win = schedule(ctx, 'win32'),
    mac = schedule(ctx, 'darwin'),
    linux = schedule(ctx, 'linux');
  assert.match(win.actionArguments, /^".*" tick$/);
  assert.equal(win.arguments.at(-1), 'tick');
  assert.match(Object.values(mac.files)[0], /x &amp; \$A %i/);
  assert.match(Object.values(linux.files)[0], /x & \$\$A %%i/);
  assert.throws(() => schedule({ root: 'broken\npath' }, 'linux'), /paths representable/);
});
test('a retained client distinguishes a selected newer release from an outstanding update', () => {
  const state = { available: 'newer', installed: '1.0.0', active: '1.0.1', latest: '1.0.1' };
  assert.match(announcement(state), /launcher selects 1\.0\.1/);
  assert.doesNotMatch(announcement(state), /is available/);
  assert.match(announcement({ ...state, latest: '1.0.2' }), /1\.0\.2 is available \(installed 1\.0\.1\)/);
});
test('one writer, thrown errors release its lock', async (t) => {
  const dir = await temp(t);
  await assert.rejects(
    lock(dir, async () => {
      await assert.rejects(
        lock(dir, async () => {}),
        { code: 'UPDATE_LOCKED' }
      );
      throw Error('interrupted');
    }),
    /interrupted/
  );
  assert.equal(await lock(dir, async () => 17), 17);
});
test('signed identity includes exact repository, tag object, release and named asset', () => {
  const r = { tag: 'v1.0.0', id: 42 },
    pkg = 'pkg:github/' + product.repo + '@v1.0.0',
    sha = 'a'.repeat(40),
    file = 'b'.repeat(64);
  const statement = {
    _type: 'https://in-toto.io/Statement/v1',
    predicateType: 'https://in-toto.io/attestation/release/v0.2',
    predicate: { repository: product.repo, repositoryId: product.id, databaseId: 42, tag: r.tag, purl: pkg },
    subject: [
      { uri: pkg, digest: { sha1: sha } },
      { name: 'archive', digest: { sha256: file } }
    ]
  };
  boundStatement(statement, r, sha, { archive: file });
  for (const bad of [{ repository: 'other' }, { databaseId: 43 }, { repositoryId: 2 }, { tag: 'v1.0.1' }])
    assert.throws(() =>
      boundStatement({ ...statement, predicate: { ...statement.predicate, ...bad } }, r, sha, {
        archive: file
      }), /Signed release identity mismatch/
    );
  assert.throws(() => boundStatement(statement, r, sha, { archive: 'c'.repeat(64) }), /Asset not uniquely bound/);
  assert.throws(() =>
    boundStatement({ ...statement, subject: [...statement.subject, statement.subject[1]] }, r, sha, {
      archive: file
    }), /Asset not uniquely bound/
  );
});
test('the shipped verifier trust root retains its pinned bytes', async () => {
  assert.equal(
    digest(await readFile(path.join(codeDir, 'github-root.json'))),
    '98cba97be9075bc98b2322de3de85fbd1b70ec7392991dfd2f53d215bede1a8d'
  );
});
test('ZIP inventory enforces completeness, byte digest, directory aliases, bounds and platform paths', async (t) => {
  const dir = await temp(t);
  for (const n of ['../foo', 'a\\b', 'con.txt', 'a.', './b', 'X:/a', 'file:stream', 'a//b'])
    assert.throws(() => archivePath(n), /Nonportable archive entry/);
  const mb = Buffer.from(JSON.stringify({ files: { 'doc/guide': digest('text') } }));
  const row = (name, data) => ({
    fileName: name,
    bytes: Buffer.from(data),
    uncompressedSize: Buffer.byteLength(data),
    externalFileAttributes: 0,
    isEncrypted: () => false
  });
  const m = row('RELEASE-BUILD.json', mb),
    good = row('doc/guide', 'text');
  const lib = (entries) => ({
    fromBufferPromise: async () => ({
      entryCount: entries.length,
      eachEntry: () => entries,
      close() {},
      openReadStreamPromise: async (entry) => [entry.bytes]
    })
  });
  const run = async (entries, b = mb) =>
    extract(Buffer.alloc(0), b, await mkdtemp(path.join(dir, 'zip-')), lib(entries));
  await run([good, m]);
  await assert.rejects(run([m]), /Incomplete/);
  await assert.rejects(run([good, good, m]), /Duplicate/);
  await assert.rejects(run([row('doc/guide', 'Text'), m]), /mismatch/);
  await assert.rejects(run([{ ...good, externalFileAttributes: 0xa000 << 16 }, m]), /unsupported/);
  await assert.rejects(run([{ ...good, uncompressedSize: 34 * 1024 * 1024 }, m]), /oversized/);
  await assert.rejects(
    run([], Buffer.from(JSON.stringify({ files: { 'Doc/a': digest('1'), 'doc/b': digest('2') } }))),
    /collision/
  );
});
async function fixtureHome(t) {
  const home = await temp(t);
  await mkdir(path.join(home, 'releases'));
  const boot = path.join(home, 'bootstrap');
  await mkdir(boot);
  await copyFile(path.join(codeDir, '..', 'file-identity.mjs'), path.join(boot, 'file-identity.mjs'));
  for (const f of ['core.mjs', 'product.mjs', 'diagnostics.mjs', 'runtime.mjs', 'portable.mjs', 'media-paths.mjs'])
    await copyFile(path.join(codeDir, f), path.join(boot, f));
  await copyFile(path.join(codeDir, 'launch.mjs'), path.join(home, 'launch.mjs'));
  await atomic(path.join(home, 'managed.json'), {
    schema: 1,
    repository: product.repo,
    active: null,
    previous: null
  });
  return home;
}
// These synthetic future versions must supply both distinct sets of evidence.
// The real installed readers and real sample bytes are tested separately.
async function fixtureMedia() {
  const raw=await readFile(path.join(codeDir,'..','portable-media-lock.json'),'utf8');
  const lock=JSON.parse(raw), pack=digest(JSON.stringify(lock));
  const rows=Object.entries(lock.packages).map(([provider,item])=>({
    provider,pack,name:item.name,version:item.version,license:item.license,engine:item.engine,
    files:item.files.map(({file,sha256,bytes})=>({file,sha256,bytes})),state:'verified-files'
  }));
  const files={pack,ready:true,required:true,providers:rows};
  const probe={...files,providers:rows.map(row=>({...row,state:'verified-sample',
    permissions:{mode:'scoped-child',node:process.version,child:false,worker:false,write:false,addons:false,transport:'stdin-only',network:'no network loader'},
    sample:{state:'decoded',decoder:row.provider,output:'24kHz-mono-s16le',decodedBytes:4800,
      access:'seekable-memory',sourceCompletenessVerified:false,contentVerified:false,
      outputSha256:'0f26ae938101372c9822b499924ec3e4b47ee15d719b28236b77c6eb3d4ca7bc'}
  }))};
  return {raw,files,probe};
}
function fixtureStage(failure) {
  return async (v, d) => {
    const broken = v === '0.3.2' ? failure : null;
    const dependencies={openai:'7.74.0',saxes:'6.0.0',ajv:'8.21.0','gpt-tokenizer':'4.1.2'};
    const meta={name:'fixture',version:v,dependencies};
    const lock=JSON.stringify({...meta,packages:{'':meta,...Object.fromEntries(
      Object.entries(dependencies).map(([name,version])=>['node_modules/'+name,{version}]))}});
    const modules=Object.entries(dependencies).flatMap(([name,version])=>{
      const dir=product.runtime+'/node_modules/'+name;
      return [[dir+'/package.json',JSON.stringify({name,version,main:'index.js'})],[dir+'/index.js','// inert fixture']];
    });
    const media=await fixtureMedia();
    const files = {
        'scripts/portable-media-lock.json':media.raw,
        [product.runtime+'/package.json']:JSON.stringify(meta),
        [product.runtime+'/package-lock.json']:lock,
        ...Object.fromEntries(modules),
        [product.meta]: JSON.stringify({ name: product.name, version: v, sessionOriginsVersion: 1 }),
        [product.updater + '/cli.mjs']: '// Candidate has a maintenance manager.\n',
        [product.cli]:
          'const action=process.argv[2];'+
          "import path from 'node:path';"+
          "import {fileURLToPath} from 'node:url';"+
          "const root=path.dirname(fileURLToPath(new URL('./agents-sdk/package.json',import.meta.url)));"+
          "const pins="+JSON.stringify(dependencies)+";"+
          "const runtime={root,lockSha256:"+JSON.stringify(digest(lock))+",node:process.versions.node,libuv:process.versions.uv,"+
          "executable:process.execPath,platform:process.platform,arch:process.arch,"+
          "packages:Object.fromEntries(['openai','saxes','ajv'].map(name=>[name,{entry:path.join(root,'node_modules',name,'index.js'),loaded:true,version:pins[name]}]))};"+
          "const tokenizerBackup={name:'gpt-tokenizer',role:'backup',required:true,version:'4.1.2',mode:'ordinary',knownAnswers:'passed',"+
          "integrity:'verified',encodings:['cl100k_base','o200k_base','o200k_harmony']};"+
          'const reply=action==="doctor"?'+JSON.stringify({version:v,ready:true,portableMedia:media.files,sdk:'7.74.0',actionCount:138,liveWebSocket:true,responsesWebSocketPilot:true})+
          ':action==="qualify"?'+JSON.stringify({version:v,sdk:'7.74.0',portableMedia:media.probe,networkUsed:false,syntheticRequests:11,
            passed: broken==='runtime'?['exact-json']:['exact-json','multipart-bytes','split-utf8-sse','partial-sse','unknown-write-once','blocked-preflight','daybreak-session-json','svg-validation','request-timeout','fresh-process-recovery']})+
          ':'+
          JSON.stringify({ name: product.name, version: broken === 'cli' ? '0.1.0' : v }) +
          ';if (["doctor","qualify"].includes(action)) Object.assign(reply,{loaded:runtime,tokenizerBackup});console.log(JSON.stringify(reply));',
        [product.mcp]: [
          "import { createInterface } from 'node:readline';",
          "import { writeFileSync } from 'node:fs';",
          "import { fileURLToPath } from 'node:url';",
          'const fail = process.env.MANAGED_ENTRY_PROBE ? ' + JSON.stringify(broken ?? null) + ' : null;',
          'const name = ' + JSON.stringify(product.mcpName) + ', version = ' + JSON.stringify(v) + ';',
          'let modern=false;',
          'const reply = (id, result) => console.log(JSON.stringify({jsonrpc:"2.0", id, result:!modern ? result : {...result,resultType:"complete",_meta:{"io.modelcontextprotocol/serverInfo":{name,version}},...(id<3?{ttlMs:0,cacheScope:fail==="modern-cache"?"public":"private"}:{})}}));',
          'let ready = false;',
          'for await (const line of createInterface({input:process.stdin})) {',
          '  const {id, method, params} = JSON.parse(line);',
          '  if (fail === "hang") { writeFileSync(fileURLToPath(import.meta.url) + ".pid", String(process.pid)); setInterval(() => {}, 60000); continue; }',
          '  if (method === "initialize") reply(id, {protocolVersion:"2025-11-25", capabilities:{tools:{}}, serverInfo:{name, version: fail === "mcp" ? "0.1.0" : version}});',
          '  modern = params?._meta?.["io.modelcontextprotocol/protocolVersion"]==="2026-07-28";',
          '  if (modern && method==="server/discover") reply(id,{capabilities:{tools:{}},supportedVersions:["2026-07-28"]});',
          '  if (method === "notifications/initialized") ready = true;',
          '  const names = ' + JSON.stringify([...product.baselineTools, 'list_results', product.updateTool, 'plan_work','review_funding']) + ';',
          '  if (fail === "substitute") names[0] = "local_test";',
          '  if (fail === "duplicate") names[0] = names[1];',
          '  const schemas = {schema:[], "nested-schema":{type:"object",properties:{label:{type:"string",minLength:-1}}}, "missing-ref":{type:"object",properties:{label:{$ref:"#/$defs/missing"}}}, "invalid-pattern":{type:"object",properties:{label:{type:"string",pattern:"["}}}};',
          '  const incompatible = (name) => fail === "discovery-input" && name === "find_action" ? {type:"object",properties:{query:{type:"integer"}},required:["query"]} : fail === "status-input" && name === "update_status" ? {type:"object",properties:{requiredFlag:{type:"boolean"}},required:["requiredFlag"]} : null;',
          '  if (method === "tools/list") reply(id, {tools: (modern || ready) && fail !== "tools" ? names.map(name => ({name, inputSchema: schemas[fail] ?? incompatible(name) ?? {type:"object",properties:{label:{$ref:"#/$defs/label"}},$defs:{label:{type:"string"}}}})) : []});',
          '  if (method === "tools/call" && params.name === "find_action") reply(id, {structuredContent:{version,matches:fail === "discover" ? [] : [{action:params.arguments.query}]}});',
          '  if (method === "tools/call" && params.name !== "find_action") reply(id, {isError: fail === "call", structuredContent: {product:' + JSON.stringify(product.name) + ',installed:version,clientObservation:{version}}});',
          '}'
        ].join('\n'),
        [product.updater + '/contract.json']: JSON.stringify({ ...contract, state: v === '0.3.4' ? 999 : 1 })
      },
      hashes = {};
    if (failure === 'legacy') delete files[product.updater + '/cli.mjs'];
    for (const [n, b] of Object.entries(files)) {
      const f = path.join(d, n);
      await mkdir(path.dirname(f), { recursive: true });
      await writeFile(f, b);
      hashes[n] = digest(b);
    }
    const commit = 'a'.repeat(40),
      text = JSON.stringify({
        schema: 1,
        repository: product.repo,
        version: v,
        tag: 'v' + v,
        commit,
        files: hashes
      });
    await writeFile(path.join(d, 'RELEASE-BUILD.json'), text);
    return { version: v, commit, manifestSha256: digest(text) };
  };
}
const goodSmoke = async () => {};
test('qualified selection, failed candidate, compatibility, dirty files and rollback hold', async (t) => {
  const home = await fixtureHome(t),
    base = path.join(home, 'releases'),
    stage = fixtureStage();
  let installedAgain;
  const smoke = async (_dir, v, opts) => {
    installedAgain = opts?.install;
    if (v === '0.3.3') throw Error('MCP qualification failed');
  };
  await activate(home, '0.3.1', { initial: true, stage, smoke });
  assert.equal((await activate(home, '0.3.2', { auto: true, stage, smoke })).previous, '0.3.1');
  await assert.rejects(activate(home, '0.3.3', { stage, smoke }), /qualification/);
  assert.equal((await activate(home, '0.3.4', { auto: true, stage, smoke })).state, 'incompatible-contract');
  assert.equal((await marker(home)).active, '0.3.2');
  await rollback(home, { smoke });
  assert.equal((await marker(home)).active, '0.3.1');
  assert.equal((await activate(home, '0.3.2', { auto: true, stage, smoke })).state, 'review-required');
  await activate(home, '0.3.2', { stage, smoke });
  assert.equal(installedAgain, false);
  await writeFile(path.join(base, '0.3.2', product.meta), 'local changes');
  await assert.rejects(activate(home, '0.3.3', { stage, smoke }), /Local change/);
  assert.equal(await readFile(path.join(base, '0.3.2', product.meta), 'utf8'), 'local changes');
});
const journalAt = (home) => path.join(home, 'maintenance', 'last-installation.json');
const seed = (home, stage) => activate(home, '0.3.1', { stage, smoke: goodSmoke, initial: true });

test('MCP status identifies a first-install candidate while the selection is empty', async (t) => {
  const home = await fixtureHome(t);
  const version = product.updateToolsSince;
  const dir = path.join(home, 'releases', version);
  await mkdir(dir);
  await fixtureStage()(version, dir);
  await assert.rejects(context(dir), /Managed path mismatch/);
  const pending = await cachedStatus(dir, undefined, version);
  assert.equal(pending.installed, version);
  assert.equal(pending.clientObservation.version, version);
  assert.equal(pending.clientObservation.selection, 'no-active-release');
  assert.equal(pending.active, null);
  assert.equal(pending.passiveChecksEnabled, false);
  assert.equal(pending.passiveCheckReason, 'no-active-release');
  assert.equal((await marker(home)).active, null);
  await assert.rejects(cachedStatus(dir, path.join(home, 'bootstrap'), version), error => error.code === 'ENOENT' && error.message.includes('managed.json'));
  await seed(home, fixtureStage());
  const unselected = await cachedStatus(dir, undefined, version);
  assert.equal(unselected.clientObservation.selection, 'using-other-version');
  assert.equal(unselected.active, '0.3.1');
});

test('managed verification rejects changed bytes before startup and accepts restored files', async (t) => {
  const home = await fixtureHome(t);
  await seed(home, fixtureStage());
  const verify = () => execute(['verify', '--to', home]);
  assert.equal((await verify()).files.state, 'match');
  const cfg = path.join(home, 'releases', '0.3.1', product.meta);
  const saved = await readFile(cfg);
  await writeFile(cfg, Buffer.concat([saved, Buffer.from(' ')]));
  const fail = await verify();
  assert.equal(fail.state, 'inventory-unverified');
  assert.equal(fail.entries, 'not-started');
  await writeFile(cfg, saved);
  assert.equal((await verify()).ok, true);
});

test('bootstrap verifies legacy releases without an SDK validator and without network access', async (t) => {
  const home = await fixtureHome(t);
  const boot = path.join(home, 'bootstrap');
  for (const name of ['process.mjs', 'package.json', 'package-lock.json', 'verifier-files.json', 'verifier-cache.mjs']) {
    await copyFile(path.join(codeDir, name), path.join(boot, name));
  }
  const { probeEntries: bootProbe } = await import(pathToFileURL(path.join(boot, 'process.mjs')).href);
  const stage = fixtureStage();
  await activate(home, '0.1.8', { initial: true, stage, smoke: goodSmoke });
  const installed = path.join(home, 'releases', '0.1.8');
  const before = await bootProbe(installed, '0.1.8');
  assert.equal(before.mcp.code, 'MCP_VALIDATOR_UNAVAILABLE');
  const hash = digest(await readFile(path.join(boot, 'package-lock.json')));
  const libs = path.join(home, 'maintenance', 'libraries',
    hash.slice(0, 32) + '-' + process.platform + '-' + process.arch);
  await mkdir(libs, { recursive: true });
  await symlink(path.join(source, product.runtime, 'node_modules'), path.join(libs, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(path.join(libs, '.ready'), 'wrong-lock-digest');
  assert.equal((await bootProbe(installed, '0.1.8')).mcp.code, 'MCP_VALIDATOR_UNAVAILABLE');
  await writeFile(path.join(libs, '.ready'), hash);
  assert.equal((await bootProbe(installed, '0.1.8')).mcp.code, 'MCP_VALIDATOR_UNAVAILABLE');
  const { unlink } = await import('node:fs/promises');
  await unlink(path.join(libs, 'node_modules'));
  for (const file of ['package.json', 'package-lock.json'])
    await copyFile(path.join(boot, file), path.join(libs, file));
  for (const name of ['ajv', 'fast-deep-equal', 'fast-uri', 'json-schema-traverse', 'require-from-string'])
    await cp(path.join(source, product.runtime, 'node_modules', name), path.join(libs, 'node_modules', name), { recursive: true });
  const ajv = path.join(libs, 'node_modules', 'ajv', 'dist', 'ajv.js');
  const valid = await readFile(ajv);
  await writeFile(ajv, Buffer.alloc(valid.length));
  assert.equal((await bootProbe(installed, '0.1.8')).mcp.code, 'MCP_VALIDATOR_UNAVAILABLE');
  await writeFile(ajv, valid);
  const direct = await bootProbe(installed, '0.1.8');
  assert.equal(direct.ok, true, JSON.stringify(direct));
  assert.equal(direct.mcp.statusCall, 'unavailable-in-this-release');
  assert.equal((await verifySelection(home, '0.1.8', bootProbe)).ok, true);
  const switched = await activate(home, '0.3.2', { stage, smoke: goodSmoke, probe: bootProbe });
  assert.equal(switched.health.mcp.discoveryCall, 'verified');
  const restored = await rollback(home, { smoke: goodSmoke, probe: bootProbe });
  assert.equal(restored.version, '0.1.8');
  assert.equal(restored.health.mcp.statusCall, 'unavailable-in-this-release');
});

test('external apply requires an absolute managed home with an active release', async (t) => {
  const home = await fixtureHome(t);
  await assert.rejects(execute(['apply', '--to', 'relative-home']), /absolute managed installation/);
  await assert.rejects(execute(['apply', '--to', home]), { code: 'NO_ACTIVE_RELEASE' });
  assert.equal((await marker(home)).active, null);
});

test('new launcher clients distinguish broken CLI, stale MCP and missing advertised tools; restoration is tested', async (t) => {
  for (const [failure, component, code] of [
    ['modern-cache','mcp','MCP_MODERN_CACHE'],
    ['cli', 'cli', 'ENTRY_IDENTITY_MISMATCH'],
    ['mcp', 'mcp', 'ENTRY_IDENTITY_MISMATCH'],
    ['tools', 'mcp', 'MCP_TOOLS_UNAVAILABLE'],
    ['substitute', 'mcp', 'MCP_TOOLS_UNAVAILABLE'],
    ['duplicate', 'mcp', 'MCP_TOOLS_UNAVAILABLE'],
    ['schema', 'mcp', 'MCP_TOOLS_UNAVAILABLE'],
    ['nested-schema', 'mcp', 'MCP_TOOLS_UNAVAILABLE'],
    ['missing-ref', 'mcp', 'MCP_TOOLS_UNAVAILABLE'],
    ['invalid-pattern', 'mcp', 'MCP_TOOLS_UNAVAILABLE'],
    ['discovery-input', 'mcp', 'MCP_TOOL_INPUT_INCOMPATIBLE'],
    ['status-input', 'mcp', 'MCP_TOOL_INPUT_INCOMPATIBLE'],
    ['discover', 'mcp', 'MCP_DISCOVERY_CALL_FAILED'],
    ['call', 'mcp', 'MCP_STATUS_CALL_FAILED']
  ]) {
    const home = await fixtureHome(t),
      stage = fixtureStage(failure);
    await seed(home, stage);
    await assert.rejects(activate(home, '0.3.2', { stage, smoke: goodSmoke }), (e) => {
      assert.equal(e.code, 'ACTIVE_ENTRY_FAILED');
      assert.equal(e.health[component].code, code);
      assert.equal(e.health[component === 'cli' ? 'mcp' : 'cli'].state, 'verified');
      assert.equal(e.recovery.state, 'previous-verified');
      assert.equal(e.selection.active, '0.3.1');
      return true;
    });
    const journal = await json(journalAt(home));
    assert.equal(journal.state, 'failed');
    assert.equal(journal.failure.recovery.health.mcp.toolCount, product.baselineTools.length + 4);
    const check = await execute(['verify', '--to', home, '--expect', '0.3.2']);
    assert.equal(check.ok, false);
    assert.equal(check.selected, '0.3.1');
    assert.equal(check.cli.observed.version, '0.3.1');
    assert.equal(check.mcp.observed.version, '0.3.1');
    assert.deepEqual(await json(journalAt(home)), journal);
  }
});
test('an unsuccessful first activation can be retried; a read-only staged source can still run', async (t) => {
  const home = await fixtureHome(t);
  const stage = fixtureStage('mcp');
  await assert.rejects(
    activate(home, '0.3.2', { initial: true, stage, smoke: goodSmoke }),
    (e) => e.recovery?.state === 'initial-selection-cleared' && e.selection.active === null
  );
  assert.equal((await execute(['verify', '--to', home])).state, 'no-active-release');
  const file = path.join(home, 'releases', '0.3.2', product.cli);
  await chmod(file, 0o444);
  try {
    await seed(home, stage);
    assert.equal((await verifySelection(home, '0.3.1')).ok, true);
    const direct = await probeEntries(path.join(home, 'releases', '0.3.2'), '0.3.2');
    assert(direct.ok);
  } finally {
    await chmod(file, 0o644);
  }
});
test('read-only selection preserves the old version and evidence, then retries cleanly', async (t) => {
  const home = await fixtureHome(t),
    stage = fixtureStage(),
    file = path.join(home, 'managed.json');
  await seed(home, stage);
  await chmod(file, 0o444);
  try {
    await assert.rejects(activate(home, '0.3.2', { stage, smoke: goodSmoke }), (e) => {
      assert.equal(e.phase, 'select-release');
      assert.equal(e.code, 'READ_ONLY_COMPONENT');
      assert.equal(e.path, file);
      assert.equal(e.selection.active, '0.3.1');
      return true;
    });
    assert.equal((await execute(['verify', '--to', home])).ok, true);
  } finally {
    await chmod(file, 0o644);
  }
  assert.equal((await activate(home, '0.3.2', { stage, smoke: goodSmoke })).health.ok, true);
});
test('a blocked hold change restores the prior policy as well as the release selection', async (t) => {
  const home = await fixtureHome(t),
    stage = fixtureStage(),
    file = path.join(home, 'managed.json');
  await seed(home, stage);
  await activate(home, '0.3.2', { stage, smoke: goodSmoke });
  await rollback(home, { smoke: goodSmoke });
  const root = path.join(home, 'releases', '0.3.1');
  await execute(['configure', '--pin', '0.3.1'], root, home);
  await chmod(file, 0o444);
  try {
    await assert.rejects(
      execute(['configure', '--unpin', '--mode', 'auto'], root, home),
      (e) => e.phase === 'release-rollback-hold' && e.recovery?.state === 'previous-policy-restored'
    );
    const actual = await execute(['status'], root, home);
    assert.equal(actual.mode, 'notify');
    assert.equal(actual.pin, '0.3.1');
    assert.equal(actual.rollbackHold, true);
  } finally {
    await chmod(file, 0o644);
  }
});
test('a verification failure with a blocked rollback reports the actual selected version', async (t) => {
  const home = await fixtureHome(t),
    stage = fixtureStage('mcp'),
    file = path.join(home, 'managed.json');
  await seed(home, stage);
  const blockRestoration = async (...args) => {
    const result = await probeEntries(...args);
    await chmod(file, 0o444);
    return result;
  };
  try {
    await assert.rejects(
      activate(home, '0.3.2', { stage, smoke: goodSmoke, probe: blockRestoration }),
      (e) => {
        assert.equal(e.recovery.state, 'recovery-unverified');
        assert.equal(e.recovery.diagnostic.phase, 'restore-selection');
        assert.equal(e.selection.active, '0.3.2');
        return true;
      }
    );
    assert.equal((await verifySelection(home, '0.3.2')).ok, false);
  } finally {
    await chmod(file, 0o644);
  }
  assert.equal((await rollback(home, { smoke: goodSmoke })).health.ok, true);
});
test('a writer exiting between selection and verification leaves a pending receipt and usable offline diagnostics', async (t) => {
  const home = await fixtureHome(t),
    stage = fixtureStage();
  await seed(home, stage);
  await activate(home, '0.3.2', { stage, smoke: goodSmoke });
  await rollback(home, { smoke: goodSmoke });
  const sub = [
    'const [home, managed, core, lockDir] = process.argv.slice(1);',
    'const {activate} = await import(managed); const {lock} = await import(core);',
    'await lock(lockDir, () => activate(home, "0.3.2", {smoke:async()=>{}, probe:async()=>process.exit(37)}));'
  ].join('\n');
  await assert.rejects(
    run(process.execPath, [
      '--input-type=module',
      '-e',
      sub,
      home,
      pathToFileURL(path.join(codeDir, 'managed.mjs')).href,
      pathToFileURL(path.join(codeDir, 'core.mjs')).href,
      path.join(home, 'maintenance')
    ]),
    (e) => e.exitCode === 37
  );
  const ctx = {
    local: '0.3.1',
    root: path.join(home, 'releases', '0.3.1'),
    managed: home,
    stateDir: path.join(home, 'maintenance'),
    ownership: 'managed'
  };
  const receipt = await status(ctx);
  assert.equal(receipt.lastInstallation.state, 'switch-pending');
  assert.equal(receipt.clientObservation.selection, 'using-other-version');
  assert(receipt.maintenanceLock.pid > 0);
  assert.equal((await execute(['verify', '--to', home, '--expect', '0.3.2'])).ok, true);
  assert.equal((await json(journalAt(home))).state, 'switch-pending');
});
test('a missing common launcher and a same-version broken selection do not pass as current', async (t) => {
  const home = await fixtureHome(t),
    stage = fixtureStage();
  await seed(home, stage);
  await rm(path.join(home, 'launch.mjs'));
  const result = await execute(['verify', '--to', home, '--expect', '0.3.1']);
  assert.equal(result.cli.state, 'failed');
  assert.equal(result.mcp.state, 'failed');
  await assert.rejects(
    activate(home, '0.3.1'),
    (e) => e.code === 'ACTIVE_ENTRY_FAILED' && !e.health.ok && e.selection.active === '0.3.1'
  );
});
test('a concurrent selection change is reported and never overwritten by failure recovery', async (t) => {
  const home = await fixtureHome(t),
    stage = fixtureStage();
  await seed(home, stage);
  const change = async (...args) => {
    const result = await probeEntries(...args);
    await atomic(path.join(home, 'managed.json'), {
      ...(await marker(home)),
      active: '0.3.1',
      selectionId: 'other-writer'
    });
    return result;
  };
  await assert.rejects(
    activate(home, '0.3.2', { stage, smoke: goodSmoke, probe: change }),
    (e) => e.health.state === 'selection-changed' && e.recovery.state === 'selection-changed'
  );
  assert.equal((await marker(home)).selectionId, 'other-writer');
});
test('MCP probe timeout bounds the call and terminates its owned server', async (t) => {
  const home = await fixtureHome(t),
    stage = fixtureStage('hang');
  await seed(home, stage);
  const bounded = (dir, version, opts) => probeEntries(dir, version, { ...opts, timeout: 2400 });
  await assert.rejects(
    activate(home, '0.3.2', { stage, smoke: goodSmoke, probe: bounded }),
    (e) => e.health.mcp.code === 'UPDATE_TIMEOUT' && e.recovery.state === 'previous-verified'
  );
  const pid = Number(await readFile(path.join(home, 'releases', '0.3.2', product.mcp + '.pid'), 'utf8'));
  assert(pid > 0);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
test('cleanup fails independently of the primary operation and retains the completed action', async () => {
  const primary = Object.assign(Error('no space'), { code: 'ENOSPC' });
  const busy = () => {
    throw Object.assign(Error('busy'), { code: 'EBUSY' });
  };
  await assert.rejects(
    withCleanup(
      async () => {
        throw primary;
      },
      busy,
      'remove-staging'
    ),
    (e) => e === primary && e.cleanup[0].code === 'EBUSY' && e.cleanup[0].phase === 'remove-staging'
  );
  await assert.rejects(
    withCleanup(async () => ({ state: 'activated', version: '0.3.2' }), busy, 'release-maintenance-lock'),
    (e) => e.code === 'EBUSY' && e.completed.version === '0.3.2'
  );
});

async function windowsGuard(file, script, work) {
  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop'; $p=$env:INSTALL_TEST_PATH; " + script
    ],
    {
      env: { ...process.env, INSTALL_TEST_PATH: file },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    }
  );
  let errors = '';
  child.stderr.on('data', (b) => {
    errors += b;
  });
  child.stdin.on('error', () => {});
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(Error('Fixture guard: ' + errors))));
  });
  // The actual guard has its own finally to release the handle or restore the exact ACL.
  let timer;
  try {
    await Promise.race([
      new Promise((resolve) =>
        child.stdout.once('data', (b) => {
          if (b.toString().trim() === 'ready') resolve();
        })
      ),
      closed.then(() => {
        throw Error('Guard exited before becoming ready');
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Guard readiness timed out')), 15000);
      })
    ]);
    await work();
  } finally {
    clearTimeout(timer);
    child.stdin.end('\n');
    await closed;
  }
}
const ready = '[Console]::WriteLine("ready"); [Console]::Out.Flush(); [void][Console]::ReadLine()';
test(
  'Windows exclusive handles on individual installed components produce separate native evidence',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const home = await fixtureHome(t);
    await seed(home, fixtureStage());
    for (const component of ['cli', 'mcp']) {
      const file = path.join(home, 'releases', '0.3.1', product[component]);
      await windowsGuard(
        file,
        '$h=[IO.File]::Open($p,"Open","Read","None"); try { ' + ready + ' } finally { $h.Dispose() }',
        async () => {
          const health = await verifySelection(home, '0.3.1');
          assert.equal(health.ok, false);
          assert.equal(health[component].state, 'failed');
          assert.equal(health[component].entryReadError.path, file);
          assert(['EBUSY', 'EPERM', 'EACCES'].includes(health[component].entryReadError.code));
          assert.equal(health[component === 'cli' ? 'mcp' : 'cli'].state, 'verified');
        }
      );
    }
    assert((await verifySelection(home, '0.3.1')).ok);
  }
);
test(
  'Windows native share lock blocks pointer publication and a subsequent retry succeeds',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const home = await fixtureHome(t),
      stage = fixtureStage(),
      file = path.join(home, 'managed.json');
    await seed(home, stage);
    await windowsGuard(
      file,
      '$h=[IO.File]::Open($p,"Open","Read","Read"); try { ' + ready + ' } finally { $h.Dispose() }',
      async () => {
        await assert.rejects(
          activate(home, '0.3.2', { stage, smoke: goodSmoke }),
          (e) =>
            e.phase === 'select-release' &&
            ['EPERM', 'EACCES', 'EBUSY'].includes(e.code) &&
            e.replacementAccess?.state === 'sharing-violation' &&
            e.replacementAccess.hresult === '80070020' &&
            e.selection.active === '0.3.1' &&
            e.dest === file
        );
        assert((await verifySelection(home, '0.3.1')).ok);
      }
    );
    assert.equal((await windowsReplacementEvidence(file)).state, 'access-available-on-recheck');
    assert((await activate(home, '0.3.2', { stage, smoke: goodSmoke })).health.ok);
  }
);
test(
  'a real directory write denial leaves the selected release usable',
  { skip: process.platform !== 'win32' && process.getuid?.() === 0 },
  async (t) => {
    const home = await fixtureHome(t),
      stage = fixtureStage();
    await seed(home, stage);
    const dest = path.join(home, 'maintenance', 'receipts');
    const denied = async () => {
      await assert.rejects(
        activate(home, '0.3.2', { stage, smoke: goodSmoke }),
        (e) =>
          e.phase === 'record-release-inventory' &&
          ['EACCES', 'EPERM', 'EROFS'].includes(e.code) &&
          e.selection.active === '0.3.1'
      );
      assert((await verifySelection(home, '0.3.1')).ok);
    };
    if (process.platform === 'win32') {
      const guard =
        '$acl=[IO.Directory]::GetAccessControl($p); $original=$acl.GetSecurityDescriptorSddlForm("Access"); $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;' +
        '$rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,"CreateFiles","Deny"); $acl.AddAccessRule($rule);' +
        'try { [IO.Directory]::SetAccessControl($p,$acl); ' +
        ready +
        ' } finally { $acl.SetSecurityDescriptorSddlForm($original,"Access"); [IO.Directory]::SetAccessControl($p,$acl) }';
      await windowsGuard(dest, guard, denied);
    } else {
      await chmod(dest, 0o555);
      try {
        await denied();
      } finally {
        await chmod(dest, 0o755);
      }
    }
    assert((await activate(home, '0.3.2', { stage, smoke: goodSmoke })).health.ok);
  }
);
async function offerFixture(t) {
  const mode = process.env.LEGATUS_UPDATE_MODE;
  delete process.env.LEGATUS_UPDATE_MODE;
  t.after(() => { if (mode === undefined) delete process.env.LEGATUS_UPDATE_MODE; else process.env.LEGATUS_UPDATE_MODE = mode; });
  const home = await fixtureHome(t), local = '1.2.3', root = path.join(home, 'releases', local);
  await atomic(path.join(root, product.meta), {version:local});
  await atomic(path.join(home, 'managed.json'), {schema:1,repository:product.repo,active:local,previous:null});
  const ctx = await context(root, home);
  const run = (...args) => execute(args, root, home);
  async function put(version='1.2.4', value=[]) {
    const at = Date.now();
    await atomic(path.join(ctx.stateDir, 'cache.json'), {
      release: {at, checked:at, value:readRelease(reported(version))},
      platform: freshPlatform(at),
      dependencies: {at, checked:at, value}
    });
  }
  await put();
  return {ctx, run, put};
}
test('skip targets only one release and component, even across a pin, refresh or restart', async t => {
  const {ctx, run, put} = await offerFixture(t);
  const components = ['@vendor/část', 'name with spaces'].map(name=>({name,installed:'1.2.3',latest:'1.2.4'}));
  await put('1.2.4', components);
  await run('skip','--version','1.2.4');
  await run('skip','--version','1.2.4','--dependency',components[0].name);
  const info = await run('status');
  assert.equal(info.available,'newer');
  assert.equal(info.mode,'notify');
  assert.equal(info.pin,null);
  assert.equal(info.notifications.filter(x=>x.state==='skipped').length,2);
  assert.match(announcement(info),/name with spaces/);
  assert.doesNotMatch(announcement(info),/is available|část/);
  await run('configure','--mode','auto','--pin','1.2.4');
  await put('1.2.5', components.map(r=>({...r, latest:'1.2.5'})));
  const newer = await run('status');
  assert.match(announcement(newer),/1\.2\.5 is available/);
  assert.match(announcement(newer),/část 1\.2\.5/);
  assert.equal(newer.notifications.length,3);
  assert.equal(newer.automaticHold,'skipped');
  assert.equal((await run('tick')).automaticHold,'skipped');
  await assert.rejects(run('skip','--version','1.2.4'), /matching offer/);
  await run('remind','--version','1.2.4');
  assert.equal((await run('status')).automaticHold,null);
  await run('configure','--unpin');
  await run('skip','--version','1.2.5');
  assert.equal((await run('plan')).automaticSeries,false);
  assert.equal((await run('tick')).automaticHold,'skipped');
  assert.equal((await marker(ctx.managed)).active,'1.2.3');
});
test('snooze expires at the precise UTC millisecond, rearms a shown notice and never hides another version', async t => {
  const {ctx, run, put} = await offerFixture(t);
  const item = productOffer('1.2.4');
  const sent = [];
  await publish(ctx,await run('status'),message=>sent.push(message));
  assert.equal((await run('status')).notifications[0].state,'announced');
  await run('configure','--mode','auto');
  const before = Date.now();
  const result = await run('snooze','--hours','24','--version','1.2.4');
  assert(result.until >= before+day && result.until <= Date.now()+day);
  assert.equal((await run('tick')).automaticHold,'snoozed');
  const view = now => notificationStatus(ctx,[item],'1.2.4',now);
  assert.equal((await view(result.until-1)).notifications[0].state,'snoozed');
  const atExpiry = await view(result.until);
  assert.equal(atExpiry.notifications[0].state,'ready');
  assert.equal(atExpiry.automaticHold,null);
  const state = {...await run('status'),...atExpiry};
  // A stale caller snapshot cannot override a still-live decision.
  await publish(ctx,state,message=>sent.push(message));
  assert.equal(sent.length,1);
  const clock = t.mock.method(Date, 'now', () => result.until);
  t.after(() => clock.mock.restore());
  // Snooze expires when the old offer also reaches its freshness limit.
  assert.equal((await run('status')).notifications[0].state,'needs-refresh');
  await publish(ctx,state,message=>sent.push(message));
  assert.equal(sent.length,1);
  await put();
  await publish(ctx,state,message=>sent.push(message));
  await publish(ctx,state,message=>sent.push(message));
  assert.equal(sent.length,2);
  clock.mock.restore();
  await put('1.2.5');
  assert.match(announcement(await run('status')),/1\.2\.5 is available/);
  await put();
  await run('remind','--version','1.2.4');
  assert.equal((await run('status')).notifications[0].state,'ready');
});
test('transport filtering, delivery failure, competing clients and unrelated dependency changes', async t => {
  const {ctx, run, put} = await offerFixture(t);
  const state = await run('status');
  // A crash between reserving a channel and handing off to it leaves no permanent receipt.
  assert.equal((await claim(ctx,state.notifications,Date.now()-180000)).length,1);
  assert.equal((await run('status')).notifications[0].state,'ready');
  await publish(ctx,state,()=>false);
  await assert.rejects(publish(ctx,state,()=>{throw Error('delivery failed')}), /delivery failed/);
  assert.equal((await run('status')).notifications[0].state,'ready');
  const sent = [];
  await Promise.all([1,2,3].map(()=>publish(ctx,state,message=>sent.push(message))));
  assert.equal(sent.length,1);
  await put('1.2.4',[{name:'first',installed:'1.0.0',latest:'1.0.1'}]);
  await publish(ctx,await run('status'),message=>sent.push(message));
  assert.match(sent[1],/first 1\.0\.1/);
  assert.doesNotMatch(sent[1],/is available/);
  await put('1.2.4',[{name:'second',installed:'1.0.0',latest:'1.0.1'},{name:'first',installed:'1.0.0',latest:'1.0.1'}]);
  const changed=announcement(await run('status'));
  assert.match(changed,/second/);
  assert.doesNotMatch(changed,/is available|first/);
  await run('skip','--version','1.2.4');
  assert.match(announcement({...await run('status'),lastInstallation:{state:'failed'}}),/last installation attempt failed/);
});
test('reject ambiguous choices, stale targets and corrupt policy without changing settings or auto-installing', async t => {
  const {ctx, run, put} = await offerFixture(t);
  const policyFile = path.join(ctx.stateDir,'notifications.json');
  const untouched = async () => {
    await assert.rejects(readFile(policyFile), {code:'ENOENT'});
    assert.equal((await run('status')).notifications[0].state,'ready');
  };
  for (const hours of [undefined,'0','-1','1.5','1e2','8761','NaN','１','1h']) {
    await assert.rejects(run('snooze','--version','1.2.4','--hours',hours),
      hours === undefined ? /Missing --hours value/ : /Specify --hours as an integer/);
    await untouched();
  }
  for(const [args, reason] of [
    [['skip'], /Specify the exact offered --version/],
    [['skip','--version','01.2.4'], /Invalid or conflicting stable version/],
    [['skip','--version','1.2.4','--version','1.2.5'], /repeated option: --version/],
    [['remind','--version','1.2.9'], /No matching offer/],
    [['skip','--version','1.2.4','--dependency','unknown'], /No matching offer/],
    [['skip','--version','1.2.4','--hours','4'], /repeated option: --hours/]
  ]) {
    await assert.rejects(run(...args), reason);
    await untouched();
  }
  assert.equal((await run('status')).notifications[0].state,'ready');
  assert.equal((await run('--help')).default,'notify');
  for(const name of ['skip','snooze','remind']) {
    assert.ok((await run('help')).commands[name].includes('version'));
    assert.ok((await run('help')).commands[name].includes('dependency'));
  }
  const artifact='ffmpeg-n9.1-34-abc-win64-gpl-9.1.zip';
  await put('1.2.4',[{name:'ffmpeg',owner:'release media toolchain',newer:true,
    latest:artifact,installedBuild:'ffmpeg-n9.1-33-abc-win64-gpl-9.1.zip'}]);
  await run('skip','--dependency','ffmpeg','--version',artifact);
  assert.doesNotMatch(announcement(await run('status')),/ffmpeg/);
  await run('configure','--mode','auto');
  const file=path.join(ctx.stateDir,'notifications.json');
  await writeFile(file,'{"entries":');
  assert.equal((await run('tick')).automaticHold,'invalid-notifications');
  assert.match(announcement(await run('status')),/notifications\.json/);
  await assert.rejects(run('skip','--version','1.2.4'), SyntaxError);
  assert.equal(await readFile(file,'utf8'),'{"entries":');
  assert.equal((await run('status')).mode,'auto');
});
test('normal CLI shows cached notice once; a running MCP receives a later version', async (t) => {
  const dir = await temp(t),
    key = product.name.toUpperCase() + '_UPDATE_DIR',
    orig = process.env[key];
  process.env[key] = dir;
  t.after(() => {
    if (orig === undefined) delete process.env[key];
    else process.env[key] = orig;
  });
  const ctx = await context(),
    file = path.join(ctx.stateDir, 'cache.json'),
    now = Date.now();
  const cached = (v) => ({
    release: { at: now, checked: now, value: readRelease(reported(v)) },
    platform: freshPlatform(now),
    dependencies: { at: now, checked: now, value: [] }
  });
  await atomic(file, cached('60.0.0'));
  const childEnv = { ...process.env };
  for (const k of ['CI', 'NODE_TEST_CONTEXT', product.name.toUpperCase() + '_UPDATE_MODE'])
    delete childEnv[k];
  const normal = async () =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(source, product.cli), 'catalog'], {
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
      let err = '';
      child.stdout.resume();
      child.stderr.on('data', (s) => (err += s));
      child.once('error', reject);
      child.once('close', (code) => (code === 0 ? resolve(err) : reject(Error(err))));
    });
  const first = await normal();
  assert.match(first, /60\.0\.0 is available/);
  assert.match(first, /skip or snooze only this version/);
  assert.doesNotMatch(await normal(), /60\.0\.0 is available/);
  await execute(['remind','--version','60.0.0']);
  assert.equal((await status(ctx)).notifications[0].state, 'ready');
  const c = spawn(process.execPath, [path.join(source, product.mcp)], {
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  t.after(() => c.kill());
  c.stdout.setEncoding('utf8');
  c.stderr.resume();
  const send = (m) => c.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('MCP did not deliver the changed release notice')), 15000);
    let buffered = '',
      initialized = false;
    const finish = (e) => {
      clearTimeout(timer);
      e ? reject(e) : resolve();
    };
    c.once('error', finish);
    c.once('exit', () => finish(Error('MCP exited early')));
    c.stdout.on('data', (chunk) => {
      buffered += chunk;
      for (let end; (end = buffered.indexOf('\n')) >= 0; ) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        try {
          const r = JSON.parse(line);
          if (r.id === 0) {
            execute(['skip','--version','60.0.0']).then(initialize).catch(finish);
          } else if (r.id === 1) {
            assert.doesNotMatch(r.result.instructions ?? '', /60\.0\.0/);
            assert(r.result.capabilities.logging);
            send({ method: 'notifications/initialized' });
            send({
              id: 2,
              method: 'tools/call',
              params: {
                name: product.name === 'Legatus' ? 'update_status' : 'devaiaye_update_status',
                arguments: {}
              }
            });
          } else if (r.id === 2) {
            assert(!r.result.isError);
            assert.match(JSON.stringify(r.result.content), /60\.0\.0/);
            assert.match(JSON.stringify(r.result.content), /skipped/);
            initialized = true;
            atomic(file, cached('60.0.1')).catch(finish);
          } else if (
            r.method === 'notifications/message' &&
            initialized &&
            String(r.params.data).includes('60.0.1')
          )
            finish();
        } catch (e) {
          finish(e);
        }
      }
    });
    const initialize = () => send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        clientInfo: { name: 'notice-test', version: '1' },
        capabilities: {}
      }
    });
    send({id:0,method:'ping'});
  });
  c.stdin.end();
  await new Promise((resolve) => {
    if (c.exitCode !== null) resolve();
    else c.once('exit', resolve);
  });
  assert.equal((await settings(ctx)).mode, 'notify');
  assert.doesNotMatch(await normal(), /60\.0\.1 is available/);
  await atomic(file, cached('60.0.2'));
  assert.match(await normal(), /60\.0\.2 is available/);
});
test('unmanaged copies cannot enable auto, alter shipped files or roll back', async (t) => {
  const root = await temp(t);
  await atomic(path.join(root, product.meta), { version: '1.0.0' });
  const name = product.name.toUpperCase() + '_UPDATE_DIR',
    orig = process.env[name];
  process.env[name] = path.join(root, 'state');
  t.after(() => {
    if (orig === undefined) delete process.env[name];
    else process.env[name] = orig;
  });
  await assert.rejects(execute(['configure', '--mode', 'auto'], root), /managed/);
  await assert.rejects(execute(['apply'], root), /managed/);
  await assert.rejects(execute(['rollback'], root), /managed/);
  assert.equal((await json(path.join(root, product.meta))).version, '1.0.0');
});

test('partial dependency observation is retried and process-level mode is visible', async t => {
  const dir = await temp(t);
  const ctx = {stateDir: dir, root: dir, local: '0.3.9', managed: null, ownership: 'git'};
  const key = product.name.toUpperCase() + '_UPDATE_MODE';
  const original = process.env[key];
  try {
    process.env[key] = 'manual';
    let calls = 0;
    const inventory = async () => [{name: 'fixture', installed: '1.0', source: 'fixture',
      ...(calls++ ? {latest: '2.0'} : {latest: null, diagnostic: 'temporary outage'})}];
    const check = now => refresh(ctx, {now, scope:'dependencies', inventory});
    const first = await status(ctx, await check(day));
    assert.match(first.dependenciesError, /fixture/);
    assert.equal(first.dependenciesRetryAt, day + 3600000);
    assert.equal(first.configuredMode, 'notify');
    assert.equal(first.effectiveMode, 'manual');
    assert.equal(first.passiveChecksEnabled, false);
    await check(day + 100);
    assert.equal(calls, 1);
    const recovered = await status(ctx, await check(2 * day));
    assert.equal(recovered.dependenciesError, null);
    assert.equal(recovered.dependencies[0].latest, '2.0');
    assert.equal(calls, 2);
  } finally {
    if (original === undefined) delete process.env[key]; else process.env[key] = original;
  }
});

test('damaged observations report the cause and rebuild through an explicit refresh', async t => {
  const root = await temp(t);
  const ctx = {stateDir: root, root, local: '0.3.9', managed: null, ownership: 'git'};
  await writeFile(path.join(root, 'cache.json'), '{"release":');
  assert.match((await status(ctx)).cacheDiagnostic, /cache/);
  const checked = await refresh(ctx, {scope: 'product', force: true,
    fetchRelease: async () => ({status: 200, bytes: JSON.stringify(reported('0.3.9'))})});
  assert.equal(checked.cacheDiagnostic, undefined);
  assert.equal((await status(ctx)).latest, '0.3.9');
});

test('malformed nested dependency cache preserves a valid release observation', async t => {
  const root = await temp(t);
  const ctx = {stateDir: root, root, local: '0.3.9', managed: null, ownership: 'git'};
  const now = Date.now();
  await refresh(ctx, {scope: 'product', now,
    fetchRelease: async () => ({status: 200, bytes: JSON.stringify(reported('0.3.9'))})});
  const file = path.join(root, 'cache.json');
  const data = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({...data, dependencies: {at: now, value: [null]}}));
  const recovered = await status(ctx);
  assert.equal(recovered.latest, '0.3.9');
  assert.equal(recovered.dependencies, null);
  assert.match(recovered.cacheDiagnostic, /dependencies/);
  const rebuilt = await refresh(ctx, {scope: 'dependencies', now, inventory: async () => []});
  assert.equal(rebuilt.cacheDiagnostic, undefined);
  assert.deepEqual((await status(ctx)).dependencies, []);
});

test('external copies compare local inventory bytes even when version numbers agree', async t => {
  const root = await temp(t);
  const ctx = {stateDir: root, root, local: '1.2.3', managed:null, ownership:'external'};
  const archive = path.join(root,'RELEASE-BUILD.json');
  const cache = {release:{value:{...readRelease(reported(ctx.local)), manifestSha256:digest('expected')}}};
  assert.equal((await status(ctx,cache)).identity,'version-only');
  await writeFile(archive,'other');
  assert.equal((await status(ctx,cache)).available,'identity-conflict');
  await writeFile(archive,'expected');
  assert.equal((await status(ctx,cache)).identity,'matching-manifest');
  // Even identical bytes do not make an oversized metadata file acceptable.
  const large = Buffer.alloc(4 * 1024 * 1024 + 1, 0x20);
  await writeFile(archive,large);
  cache.release.value.manifestSha256 = digest(large);
  assert.equal((await status(ctx,cache)).identity,'identity-conflict');
  await rm(archive);
  await mkdir(archive);
  assert.equal((await status(ctx,cache)).identity,'identity-conflict');
  await rm(archive,{recursive:true});
  if (process.platform !== 'win32') {
    const other = path.join(root,'alternate');
    await writeFile(other,'expected');
    cache.release.value.manifestSha256 = digest('expected');
    await symlink(other,archive);
    assert.equal((await status(ctx,cache)).identity,'identity-conflict');
    await rm(archive);
  }
  await writeFile(archive,'expected');
  cache.release.value.manifestSha256 = digest('expected');
  assert.equal((await status(ctx,cache)).identity,'matching-manifest');
});

test('dependency comparisons distinguish versions on either side without trusting optional tools', async () => {
  const { annotateVersions, versionRelation } = await import('./inventory.mjs');
  for (const [actual, result] of [['1.1.0','older-minor'],['1.3.0','newer-minor'],['1.2.9','newer-patch'],
      ['1.2.0','older-patch'],['1.2.1','same'],['2.0.0','newer-major'],['1.2.1.5','newer-build'],
      [null,'unknown'],['1.2.1-rc','unknown'],['１.2.0','unknown']]) {
    assert.equal(versionRelation(actual,'1.2.1'),result);
    const row=annotateVersions({required:false,installed:actual,wanted:'1.2.1',host:{installed:actual,latest:'1.2.1'}});
    assert.equal(row.relativeToPin,result);
    assert.equal(row.host.relativeToLatest,result);
    assert.equal(row.matchesPin,actual==='1.2.1');
    assert.equal(row.required,false);
  }
});
test('fresh launcher refuses a broken runtime despite matching CLI and MCP identities', async t => {
  const home=await fixtureHome(t);
  const stage=fixtureStage('runtime');
  await seed(home,stage);
  const candidate=await temp(t);
  await stage('0.3.2',candidate);
  const health=await probeEntries(candidate,'0.3.2');
  assert.equal(health.cli.state,'verified');
  assert.equal(health.mcp.state,'verified');
  assert.equal(health.runtime.state,'failed');
  assert.equal(health.ok,false);
  await assert.rejects(activate(home,'0.3.2',{stage,smoke:goodSmoke}));
  assert.equal((await marker(home)).active,'0.3.1');
});

test('matching runtime reports must refer to the selected installation and its own lock', async t => {
  const d=await temp(t), other=await temp(t), version='0.3.2';
  for (const dir of [d,other]) await fixtureStage()(version,dir);
  const cli=path.join(d,product.cli);
  const content=await readFile(cli,'utf8');
  const same=await probeEntries(d,version);
  assert.equal(same.ok,true,JSON.stringify(same.runtime));
  for (const change of [
      "runtime.lockSha256='f'.repeat(64)",
      "tokenizerBackup.version='4.1.3'",
      "runtime.packages.ajv.version='8.20.0'",
      "runtime.packages.saxes.entry=path.join(root,'node_modules','saxes','package.json')",
      "runtime.root="+JSON.stringify(path.join(other,product.runtime))+
        ";for(const [name,item] of Object.entries(runtime.packages)) item.entry=path.join(runtime.root,'node_modules',name,'index.js')"
    ]) {
    const changed=content.replace('const reply=',change+';const reply=');
    assert.notEqual(changed,content);
    await writeFile(cli,changed);
    const result=await probeEntries(d,version);
    assert.deepEqual([result.cli.state,result.mcp.state],['verified','verified']);
    assert.equal(result.ok,false,change);
    assert.equal(result.runtime.code,'SDK_CANDIDATE_MISMATCH');
  }
  await writeFile(cli,content);
  const mediaLock=path.join(d,'scripts/portable-media-lock.json');
  const media=await readFile(mediaLock,'utf8');
  const otherPins=JSON.parse(media);
  otherPins.packages.mediabunny.files[0].sha256='0'.repeat(64);
  await writeFile(mediaLock,JSON.stringify(otherPins));
  assert.equal((await probeEntries(d,version)).runtime.code,'MEDIA_QUALIFICATION_FAILED');
  await writeFile(mediaLock,media);
  const stale=path.join(d,product.runtime,'node_modules','gpt-tokenizer','package.json');
  const before=await readFile(stale,'utf8');
  await writeFile(stale,before.replace('4.1.2','4.1.3'));
  assert.equal((await probeEntries(d,version)).runtime.code,'SDK_CANDIDATE_MISMATCH');
  await writeFile(stale,before);
  assert.equal((await probeEntries(d,version)).ok,true);
});

test('SDK qualification requires the same runtime and all distinct offline cases', async () => {
  const {checkQualification}=await import('./process.mjs');
  const version='0.1.23', sdk='7.74.0';
  const doctor={version,sdk,ready:true,actionCount:138,liveWebSocket:true,responsesWebSocketPilot:true};
  const smoke={version,sdk,networkUsed:false,syntheticRequests:11,passed:['exact-json','multipart-bytes','split-utf8-sse',
    'partial-sse','unknown-write-once','blocked-preflight','daybreak-session-json','svg-validation','request-timeout','fresh-process-recovery']};
  for(const candidate of ['7.69.0',sdk,'7.75.0'])
    assert.equal(checkQualification(version,{...doctor,sdk:candidate},{...smoke,sdk:candidate}).sdk,candidate);
  for(const delta of [{version:'0.1.20'},{sdk:'7.73.0'},{networkUsed:0},{syntheticRequests:'8'},{syntheticRequests:7},
    {passed:['exact-json']},{passed:[...smoke.passed,'exact-json']},{passed:smoke.passed.slice(1).concat('other')}])
    assert.throws(()=>checkQualification(version,doctor,{...smoke,...delta}),{code:'SDK_QUALIFICATION_FAILED'});
  for(const delta of [{ready:'true'},{actionCount:0},{liveWebSocket:false},{responsesWebSocketPilot:false}])
    assert.throws(()=>checkQualification(version,{...doctor,...delta},smoke),{code:'SDK_QUALIFICATION_FAILED'});
});

test('conditional rollback identifies the direction and rejects stale selection without a second switch',async t=>{
  const home=await fixtureHome(t),stage=fixtureStage();
  await seed(home,stage);
  await activate(home,'0.3.2',{stage,smoke:goodSmoke});
  const options={expect:'0.3.2',selection:(await marker(home)).selectionId,smoke:goodSmoke};
  const down=await rollback(home,options);
  assert.deepEqual([down.from,down.to,down.direction,down.rollbackHold],['0.3.2','0.3.1','downgrade',true]);
  const stored=await marker(home),last=await readFile(journalAt(home));
  assert.equal(down.selectionId,stored.selectionId);
  assert.ok(down.selectionId);
  await assert.rejects(rollback(home,options),{code:'SELECTION_CHANGED'});
  assert.deepEqual(await marker(home),stored);
  assert.deepEqual(await readFile(journalAt(home)),last);
  const up=await rollback(home,{smoke:goodSmoke,expect:'0.3.1',selection:stored.selectionId});
  assert.deepEqual([up.from,up.to,up.direction,up.rollbackHold],['0.3.1','0.3.2','upgrade',true]);
  await assert.rejects(rollback(home,options),{code:'SELECTION_CHANGED'});
  assert.equal((await marker(home)).active,'0.3.2');
  const args=parse(['rollback','--expect','0.3.2','--selection',up.selectionId]);
  assert.equal(args.opts.selection,up.selectionId);
  assert.throws(()=>parse(['rollback','--selection','../other']));
  assert.throws(()=>parse(['rollback','--expect','bad']));
});

test('plan distinguishes series compatibility, mode, selection and a rollback hold',async t=>{
  const {ctx,run}=await offerFixture(t);
  const notify=await run('plan');
  assert.equal(notify.seriesEligible,true);
  assert.equal(notify.automaticAllowed,false);
  assert.equal(notify.automaticBlock,'mode-not-auto');
  await run('configure','--mode','auto');
  const yes=await run('plan');
  assert.equal(yes.automaticAllowed,true);
  assert.equal(yes.automaticBlock,null);
  await atomic(path.join(ctx.managed,'managed.json'),{...await marker(ctx.managed),selectionId:'prior-123',rollbackHold:true});
  const held=await run('plan');
  assert.equal(held.selectionId,'prior-123');
  assert.deepEqual([held.seriesEligible,held.automaticAllowed,held.automaticBlock,held.automaticSeries],[true,false,'held-after-rollback',false]);
  assert.equal(held.versions.running,ctx.local);
  assert.equal(held.versions.selected,ctx.local);
  assert.equal(held.versions.latestObserved,'1.2.4');
  assert.equal(held.versions.lastSucceededAt,held.lastSuccess);
  assert.equal((await run('tick')).active,ctx.local);
});

test('standalone bootstrap handles a release without an updater or a sibling watch module', async t => {
  const {bootstrapFiles} = await import('./managed.mjs');
  const home = await fixtureHome(t);
  const boot = path.join(home, 'bootstrap');
  await mkdir(path.join(boot, 'portable-node'));
  for(const name of bootstrapFiles) await copyFile(path.join(codeDir, name), path.join(boot, name));
  await activate(home, '0.1.8', { initial: true, stage: fixtureStage('legacy'), smoke: goodSmoke });
  // This parent is outside the installation. Loading anything from it is a bug.
  await writeFile(path.join(home,'openai-watch.mjs'), 'throw Error("untrusted parent")');
  const report = JSON.parse(await run(process.execPath,[path.join(home, 'launch.mjs'), 'update','status']));
  assert.equal(report.versions.selected,'0.1.8');
  assert.equal(report.modelWatch.unavailable,'legacy-manager');
  assert.equal(report.fundingDiscovery,null);
});

test('npm success with no portable Node cannot publish a ready marker or replace a prior cache', async t => {
  const {ensurePackage} = await import('./verifier-cache.mjs');
  const from = path.join(codeDir,'portable-node');
  const hash = digest(await readFile(path.join(from,'package-lock.json')));
  const dest = path.join(await temp(t),'libraries','selected');
  let calls = 0, executions = 0;
  const opts = { from, hash, dest, portable: 'node-linux-x64',
    ci: async (place, flags) => {
      assert.equal(flags.optional,true);
      calls++;
      await mkdir(path.join(place,'node_modules'));
    }, run: async () => { executions++; } };
  await assert.rejects(ensurePackage(opts),{code:'VERIFIER_INCOMPLETE'});
  assert.deepEqual(await readdir(path.dirname(dest)),[]);
  await mkdir(dest);
  for (const name of ['package.json','package-lock.json']) await copyFile(path.join(from,name),path.join(dest,name));
  await writeFile(path.join(dest,'.ready'),hash);
  await writeFile(path.join(dest,'prior'),'still here');
  await assert.rejects(ensurePackage(opts),{code:'VERIFIER_INCOMPLETE'});
  await assert.rejects(ensurePackage({...opts,portable:'node-some-unsupported-arch'}),{code:'VERIFIER_PLATFORM'});
  assert.equal(calls,2);
  assert.equal(executions,0);
  assert.equal(await readFile(path.join(dest,'prior'),'utf8'),'still here');
  assert.deepEqual(await readdir(path.dirname(dest)),['selected']);
  await assert.rejects(ensurePackage({...opts,hash:'x'}),/manifest or lock mismatch/);
  assert.equal(calls,2);
});
