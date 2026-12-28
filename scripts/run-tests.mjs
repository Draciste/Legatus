import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { pinInventory, checkPowerShell } from './test-qualification.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const tests = new URL('./tests/', import.meta.url);
const args = process.argv.slice(2);
if (args.length > 1 || args.some(arg => !['--list', '--qualify'].includes(arg))) {
    throw Error('Usage: node scripts/run-tests.mjs [--list | --qualify]');
}
const files = readdirSync(tests, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
if (files.length === 0) throw Error('Legatus test directory contains no Node suites.');
console.log(JSON.stringify({ nodeSuites: files }));
if (!args.includes('--list')) {
    const env = { ...process.env };
    const reporters = [];
    const shell = checkPowerShell();
    if (shell.issue) {
        if (args.includes('--qualify') || shell.issue !== 'missing' || env.LEGATUS_TEST_REQUIRE_POWERSHELL === '1')
            throw Error(shell.detail);
        console.warn(shell.detail + ' Running development cases. PowerShell integration is unverified.');
    }
    if (args.includes('--qualify')) {
        env.LEGATUS_TEST_REQUIRE_POWERSHELL = '1';
        const {required,digest} = pinInventory();
        if (!required || typeof required !== 'object' || Array.isArray(required) ||
            files.some(file => !Object.hasOwn(required, file))) {
            throw Error('Qualification inventory must pin every discovered suite.');
        }
        for (const [file, names] of Object.entries(required)) {
            if (!files.includes(file) || !Array.isArray(names) || !names.length ||
                names.some(name => typeof name !== 'string' || !name.trim()) || new Set(names).size !== names.length) {
                throw Error('Invalid required qualification cases for ' + file);
            }
        }
        for (const key of Object.keys(env)) {
            if (/^(NODE_OPTIONS|NODE_TEST_CONTEXT|QUALIFICATION_NAMED_CASES|QUALIFICATION_TEST_FILES|QUALIFICATION_DIGEST)$/i.test(key)) delete env[key];
        }
        env.QUALIFICATION_TEST_FILES = JSON.stringify(files);
        env.QUALIFICATION_DIGEST = digest;
        reporters.push('--test-reporter=spec', '--test-reporter-destination=stdout',
            '--test-reporter=' + new URL('test-qualification.mjs', import.meta.url).href,
            '--test-reporter-destination=stderr');
    }
    // On Windows each parallel suite can start a cold PowerShell process.
    // Bound contention without changing test selection or application deadlines.
    const concurrency = process.platform==='win32' ? ['--test-concurrency=2'] : [];
    const child = spawnSync(process.execPath, ['--test', ...concurrency, ...reporters, ...files], {
        cwd: root, env, stdio: 'inherit', windowsHide: true,
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
}
