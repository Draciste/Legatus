import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('ordinary Legatus runner includes nested suites and propagates a nested failure', async t => {
    const {integrationSkip} = await import('../test-qualification.mjs');
    const withoutShell = integrationSkip();
    const root = await mkdtemp(path.join(tmpdir(), 'legatus test selection '));
    t.after(() => rm(root, { force: true, recursive: true }));
    const tests = path.join(root, 'scripts', 'tests');
    await mkdir(path.join(tests, 'nested'), { recursive: true });
    const runner = path.join(root, 'scripts', 'run-tests.mjs');
    await copyFile(new URL('../run-tests.mjs', import.meta.url), runner);
    await copyFile(new URL('../test-qualification.mjs', import.meta.url), path.join(root, 'scripts', 'test-qualification.mjs'));
    const requiredCases = path.join(root, 'scripts', 'qualification-cases.json');
    await writeFile(requiredCases, '{}');
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.QUALIFICATION_DIGEST;
    const run = (...args) => {
        const result = spawnSync(process.execPath, [runner, ...args], { cwd: root, env, encoding: 'utf8', timeout: 20000 });
        assert.ifError(result.error);
        return result;
    };
    assert.match(run('--list').stderr, /contains no Node suites/);
    const valid = "import test from 'node:test'; test('valid fixture', () => { if (!process.version) throw Error(); });";
    await writeFile(path.join(tests, 'top.test.mjs'), valid);
    const nested = path.join(tests, 'nested', 'nested.test.mjs');
    await writeFile(nested, "throw Error('nested fixture was executed');");
    const list = run('--list');
    assert.equal(list.status, 0, list.stderr);
    assert.deepEqual(JSON.parse(list.stdout).nodeSuites, ['scripts/tests/nested/nested.test.mjs', 'scripts/tests/top.test.mjs']);
    const failed = run();
    assert.notEqual(failed.status, 0);
    assert.match(failed.stdout + failed.stderr, /nested fixture was executed/);
    await writeFile(nested, valid);
    const passed = run();
    assert.equal(passed.status, 0, passed.stdout + passed.stderr);
    env.NODE_OPTIONS = process.allowedNodeEnvironmentFlags.has('--test-name-pattern')
        ? '--test-name-pattern=never_in_fixture' : '--test-only';
    await writeFile(nested, "import test from 'node:test'; test('nested assertion', () => { throw Error('decisive assertion executed'); });");
    assert.equal(run().status, 0, 'ordinary development runs can use a filter');
    const prerequisites=run('--qualify');
    assert.notEqual(prerequisites.status,0,'empty pin file');
    if (withoutShell) {
        assert.match(prerequisites.stderr,/Qualification requires PowerShell 7/);
        t.diagnostic('Remaining qualification checks require pwsh. Ordinary runner tested.');
        return;
    }
    const pins = { 'scripts/tests/top.test.mjs': ['valid fixture'],
        'scripts/tests/nested/nested.test.mjs': ['nested assertion'] };
    const pin = async name => {
        pins['scripts/tests/nested/nested.test.mjs'] = [name];
        await writeFile(requiredCases, JSON.stringify(pins));
    };
    await pin('nested assertion');
    const qualification = run('--qualify');
    assert.notEqual(qualification.status, 0);
    assert.match(qualification.stdout + qualification.stderr, /decisive assertion executed/);
    await writeFile(nested, valid);
    await pin('valid fixture');
    const qualified = run('--qualify');
    assert.equal(qualified.status, 0, qualified.stdout + qualified.stderr);
    delete env.NODE_OPTIONS;
    env.qualification_Named_Cases = '{}';
    env.qualification_test_files = '[]';
    assert.equal(run('--qualify').status, 0);
    delete env.qualification_Named_Cases;
    delete env.qualification_test_files;
    await writeFile(requiredCases, '{"scripts/tests/\\u0074op.test.mjs":[],' + JSON.stringify(pins).slice(1));
    assert.match(run('--qualify').stderr, /Duplicate qualification key/);
    await pin('valid fixture');
    await writeFile(nested, valid.replace("'valid fixture', () =>", '"valid fixture", async function ()'));
    assert.equal(run('--qualify').status, 0);
    await writeFile(nested, valid);
    const maintenance = path.join(root, 'scripts', 'update');
    await mkdir(maintenance);
    const imported = path.join(maintenance, 'maintenance-tests.mjs');
    await writeFile(path.join(tests, 'release-maintenance.test.mjs'), "import '../update/maintenance-tests.mjs';");
    await writeFile(imported, valid);
    pins['scripts/tests/release-maintenance.test.mjs'] = ['valid fixture'];
    await pin('valid fixture');
    const registration = run('--qualify');
    assert.equal(registration.status, 0, registration.stdout + registration.stderr);
    await writeFile(imported, "import test from 'node:test'; test.skip('maintenance not executed', () => { if (!process.version) throw Error(); });");
    const missing = run('--qualify');
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Qualification lacks an executed passing test.*release-maintenance\.test\.mjs/);
    await writeFile(imported, valid);
    await writeFile(nested, "import test from 'node:test'; test.skip('nested skipped assertion', () => { if (!process.version) throw Error(); });");
    const skipped = run('--qualify');
    assert.notEqual(skipped.status, 0);
    assert.match(skipped.stderr, /Qualification lacks an executed passing test.*nested\.test\.mjs/);
    await pin('required case');
    for (const [body,expected] of [
        ["assert.equal(1,1);",1],
        ["assert.equal(1,1); assert.equal(Number('5'),5);",0],
        ["await t.test('nested', () => { assert.equal(Number('5'),5); });",0],
        ["await t.test('nested', () => { assert.equal(Number('5'),6); });",1]
    ]) {
        await writeFile(nested, "import test from 'node:test'; import assert from 'node:assert/strict'; test('required case', async t => { "+body+" });");
        const result = run('--qualify');
        assert.equal(result.status,expected,body+' '+result.stdout+result.stderr);
    }
    for (const code of [
        "test('required case', async () => Promise.resolve());",
        "test('required case', t => t.test('empty subtest', () => {}));",
        "test('required case', () => { let x=0; x++; return; throw Error('lost'); });",
        "test('required case', () => { /* TODO */ });",
        "test('required case', () => { return; throw Error(); });",
        "test('required case', async () => { // disabled\n return false; });",
        "test('required case');", "test('required case', () => {});",
        "test('required case', () => 1); test('required case', () => 2);",
        "test('wrapper', t => t.test('required case', () => 1));",
        "test('required case', () => 1); test.todo('other');",
    ]) {
        await writeFile(nested, "import test from 'node:test'; " + code);
        assert.notEqual(run('--qualify').status, 0, code);
    }
    await writeFile(nested, "import test from 'node:test'; test.skip('required case', () => { if (!process.version) throw Error(); }); test('sibling', () => { if (!process.version) throw Error(); });");
    const sibling = run('--qualify');
    assert.equal(sibling.status, 1);
    assert.match(sibling.stderr, /passing required case.*required case/);
    await writeFile(nested, "import test from 'node:test'; test('required case', () => { if (!process.version) throw Error(); });");
    assert.equal(run('--qualify').status, 0);
    const alias = path.join(root, 'test-alias');
    await symlink(path.dirname(nested), alias, process.platform === 'win32' ? 'junction' : 'dir');
    const reporter = new URL('../test-qualification.mjs', import.meta.url).href;
    const viaAlias = spawnSync(process.execPath, ['--test', '--test-reporter=' + reporter, nested], {
        cwd: root, encoding: 'utf8', timeout: 20_000,
        env: { ...env, QUALIFICATION_TEST_FILES: JSON.stringify([path.join(alias, 'nested.test.mjs')]),
            QUALIFICATION_NAMED_CASES: JSON.stringify({ [path.join(alias, 'nested.test.mjs')]: ['required case'] }) },
    });
    assert.equal(viaAlias.status, 0, viaAlias.stdout + viaAlias.stderr);
    pins['scripts/tests/release-maintenance.test.mjs'] = ['maintenance witness'];
    await pin('required case');
    await writeFile(imported, "import test from 'node:test'; test('maintenance witness', () => { if (!process.version) throw Error(); });");
    const verifiedImport = run('--qualify');
    assert.equal(verifiedImport.status, 0, verifiedImport.stdout + verifiedImport.stderr);
    await writeFile(imported, "import test from 'node:test'; test.skip('maintenance witness', () => { if (!process.version) throw Error(); }); test('sibling', () => { if (!process.version) throw Error(); });");
    await writeFile(path.join(tests, 'release-maintenance.test.mjs'),
        "import '../update/maintenance-tests.mjs'; import test from 'node:test'; test('maintenance witness', () => { if (!process.version) throw Error(); });");
    const substitute = run('--qualify');
    assert.equal(substitute.status, 1);
    assert.match(substitute.stderr, /passing required case.*maintenance witness/);
});

test('PowerShell diagnostics separate missing, access, timeout, signal, version and abnormal exit', async () => {
    const {checkPowerShell, requireProcess, collectJobRows, requireJobPage} = await import('../test-qualification.mjs');
    for (const [result,issue] of [
        [{error:{code:'ENOENT'}},'missing'], [{error:{code:'EPERM'}},'start'],
        [{error:{code:'ETIMEDOUT'},signal:'SIGTERM'},'timeout'], [{signal:'SIGTERM'},'signal'],
        [{status:1},'exit'],[{status:2,stdout:'7.6.1'},'exit'],[{status:0,stdout:'ok'},'unrecognized'],
        [{status:0,stdout:'6.2.0'},'version'], [{status:0,stdout:'7.3.8'},'version'],
    ]) {
        const observed=checkPowerShell((exe,args,opts)=>{
            assert.equal(exe,'pwsh');
            assert.ok(args.includes('-NoProfile'));
            assert.equal(opts.timeout,15000);
            return result;
        },'linux');
        assert.equal(observed.issue,issue);
        if(issue!=='missing')assert.doesNotMatch(observed.detail,/missing from PATH/);
    }
    const version='7.2.24';
    assert.deepEqual(checkPowerShell(()=>({status:0,stdout:version}),'win32'),{version});
    assert.equal(checkPowerShell(()=>({status:0,stdout:version}),'linux').issue,'version');
    assert.equal(checkPowerShell(()=>({status:0,stdout:'7.4.0\n'}),'darwin').version,'7.4.0');
    // A plausible page cannot turn a failed transport or tool into a successful read.
    const wrap = (jobs,nextCursor=null)=>({content:[{type:'text',text:JSON.stringify({jobs,hasMore:nextCursor!==null,nextCursor})}]});
    const done=wrap([{checkpoint:'日本.jsonl'}]);
    for(const [result,reason] of [
        [{error:{code:'ETIMEDOUT'}},/ETIMEDOUT/], [{error:{code:'ENOENT'}},/ENOENT/],
        [{signal:'SIGTERM'},/SIGTERM/], [{status:3221225477},/0xC0000005/], [{status:1},/exit 1/],
    ]) assert.throws(()=>requireProcess({status:0,stdout:'plausible',...result},'journal prefix'),reason);
    assert.doesNotThrow(()=>requireProcess({status:0,stdout:'[]'},'journal prefix'));
    assert.throws(()=>requireJobPage({...done,isError:true,structuredContent:{code:'checkpoint_scan_timeout'}}),/checkpoint_scan_timeout/);
    assert.throws(()=>requireJobPage({content:[{type:'text',text:'not JSON'}]}),/JSON/);
    assert.throws(()=>requireJobPage(wrap([null])),/jobs/);
    const conflict=data=>({content:[{type:'text',text:JSON.stringify({jobs:[],hasMore:false,...data})}]});
    assert.throws(()=>requireJobPage(conflict({error:{code:75}})),/error/);
    assert.throws(()=>requireJobPage(conflict({isError:true})),/error/);
    assert.throws(()=>requireJobPage(conflict({scan:{state:'budget-limited'}})),/cursor/);
    assert.throws(()=>requireJobPage(wrap([{checkpoint:'j'},{checkpoint:'j'}])),/duplicate checkpoint/);
    assert.throws(()=>requireJobPage(wrap([{checkpoint:'n\0x'}])),/jobs/);
    assert.throws(()=>requireJobPage(wrap([],'')),/cursor/);
    assert.throws(()=>requireJobPage(wrap([{checkpoint:'x'}, {checkpoint:'y'}]),1),/limit/);
    const calls=[];
    const rows=collectJobRows(cursor=>{
        calls.push(cursor);
        return cursor==='b'?done:wrap([],cursor?'b':'a');
    },1);
    assert.deepEqual(calls,[undefined,'a','b']);
    assert.deepEqual(rows,[{checkpoint:'日本.jsonl'}]);
    assert.throws(()=>collectJobRows(cursor=>wrap([],cursor==='a'?'b':'a'),1),/repeated cursor/);
    assert.throws(()=>collectJobRows(cursor=>cursor?done:wrap([{checkpoint:'日本.jsonl'}],'a'),1),/duplicate checkpoint/);
    assert.throws(()=>collectJobRows(cursor=>cursor?{...done,isError:true,structuredContent:{code:'checkpoint_source_changed'}}:wrap([],'a'),1),/checkpoint_source_changed/);
    assert.throws(()=>collectJobRows(cursor=>wrap([],String(Number(cursor??0)+1)),1,4),/without a terminal page/);
});
