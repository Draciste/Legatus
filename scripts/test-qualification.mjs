import path from 'node:path';
import { readFileSync, realpathSync } from 'node:fs';

const canonical = file => realpathSync.native(path.resolve(file));
const canonicalIfPresent = file => {
  try { return canonical(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return path.resolve(file); }
};

// Node can report a passing file even when none of its test bodies ran. Require
// a sourced, successful test event for each non-optional entry in the plan.
export default async function* qualify(events) {
  const pending = new Set(JSON.parse(process.env.QUALIFICATION_TEST_FILES).map(canonical));
  const required = new Map(Object.entries(JSON.parse(process.env.QUALIFICATION_NAMED_CASES ?? readFileSync(new URL('./qualification-cases.json', import.meta.url), 'utf8')))
    .map(([file, names]) => [canonical(file), new Set(names)]));
  // Node 22 lacks entryFile. This adapter registers its cases in the update
  // module, which remains usable as a standalone maintenance suite.
  const maintenance = canonicalIfPresent('scripts/update/maintenance-tests.mjs');
  const adapter = canonicalIfPresent('scripts/tests/release-maintenance.test.mjs');
  const violations = [], skipped = [], texts = new Map();
  const allowed = new Set();
  if (process.platform !== 'darwin') allowed.add('macOS path preflight follows native case and normalization behavior');
  if (process.platform !== 'win32') {
    allowed.add('Windows checks ordinary name aliases according to the actual directory');
    allowed.add('Windows exclusive handles on individual installed components produce separate native evidence');
    allowed.add('Windows native share lock blocks pointer publication and a subsequent retry succeeds');
    if (process.getuid?.() === 0) allowed.add('a real directory write denial leaves the selected release usable');
  }
  if (process.env.LEGATUS_TEST_REQUIRE_POWERSHELL !== '1') {
    allowed.add('event file carries raw withheld observations and checkpoint advances after sync');
    allowed.add('MCP job hint preserves UTF-8 paths, resumes an interrupted wait and constrains result paths');
  }
  let passed = 0;
  for await (const { type, data } of events) {
    if (type !== 'test:pass' || !data.file || !data.line || data.details?.type === 'suite') continue;
    const source = canonicalIfPresent(data.file);
    const entry = data.entryFile ? canonicalIfPresent(data.entryFile) : source === maintenance ? adapter : source;
    const {name} = data;
    if (data.todo !== undefined || (data.skip !== undefined && !allowed.has(name))) {
      violations.push({name, issue:'unexpected skip or todo'});
      continue;
    }
    if (data.nesting !== 0) continue;
    if (source !== (entry === adapter ? maintenance : entry) || !required.get(entry)?.has(name)) {
      violations.push({name, issue:'unexpected source, name or duplicate'});
      continue;
    }
    // Pinned top-level declarations use literal names and arrow bodies. Node
    // reports test('name') and an empty callback as successful too.
    if (!texts.has(source)) texts.set(source, readFileSync(source, 'utf8').split(/\r?\n/));
    const code = texts.get(source).slice(data.line - 1, data.line + 5).join('\n').slice(data.column - 1);
    const registration = /^test\(\s*'([^']+)'\s*,\s*(?:\{[^{}]*\}\s*,\s*)?(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>\s*([\s\S]*)/.exec(code);
    if (!registration || registration[1] !== name || /^\{\s*\}/.test(registration[2])) {
      violations.push({name, issue:'missing or empty test implementation'});
      continue;
    }
    required.get(entry).delete(name);
    if (data.skip !== undefined) skipped.push(name);
    else { pending.delete(entry); passed++; }
  }
  yield JSON.stringify({qualifiedTopLevel:passed, skipped}) + '\n';
  if (violations.length) {
    process.exitCode = 1;
    yield 'Qualification rejected: ' + JSON.stringify(violations) + '\n';
  }
  if (pending.size) {
    process.exitCode = 1;
    yield 'Qualification lacks an executed passing test in: ' +
      JSON.stringify([...pending].map(file => path.relative(process.cwd(), file))) + '\n';
  }
  const missing = [...required].flatMap(([file, names]) => [...names].map(name => ({ file: path.relative(process.cwd(), file), name })));
  if (missing.length) {
    process.exitCode = 1;
    yield 'Qualification lacks an executed passing required case: ' + JSON.stringify(missing) + '\n';
  }
}
