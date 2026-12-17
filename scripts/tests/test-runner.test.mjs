import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('ordinary Legatus runner includes nested suites and propagates a nested failure', async t => {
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
    if (spawnSync('pwsh',['-NoProfile','-Command','exit 0'],{timeout:15000}).error?.code==='ENOENT') {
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
