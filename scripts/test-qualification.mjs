import { createHash } from 'node:crypto';
import path from 'node:path';
import { readFileSync, realpathSync } from 'node:fs';

const canonical = file => realpathSync.native(path.resolve(file));
const canonicalIfPresent = file => {
  try { return canonical(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return path.resolve(file); }
};

// This inventory has one object level. Every quoted string followed by
// a colon in valid JSON is a key, including escaped spellings.
export function pinInventory(raw = readFileSync(new URL('./qualification-cases.json', import.meta.url), 'utf8')) {
  const required = JSON.parse(raw);
  const keys = new Set();
  for (const [,key] of raw.matchAll(/("(?:[^"\\]|\\.)*")\s*:/g)) {
    const name = JSON.parse(key);
    if (keys.has(name)) throw Error('Duplicate qualification key: ' + name);
    keys.add(name);
  }
  return {required,digest:createHash('sha256').update(raw).digest('hex')};
}

export function implemented(code, name) {
  // Comments between literal name and callback are allowed, even multiline.
  code = code.replace(/^(test\(\s*(['"]).*?\2\s*,)(?:\s+|\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$))*/, '$1');
  const registration = /^test\(\s*(['"])(.*?)\1\s*,\s*(?:\{[^{}]*\}\s*,\s*)?(?:async\s*)?(?:(?:\([^)]*\)|\w+)\s*=>|function\s*\w*\([^)]*\))\s*([\s\S]*)/.exec(code);
  if (!registration || registration[2] !== name) return false;
  // Reject empty callbacks and immediate no-op returns. This guard only
  // covers our declaration style. Paired behaviour tests check the results.
  const body = registration[3].replace(/^\s*\{?(\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$)|;)*/, '');
  // Limited to our registration syntax. A passing result is also required
  // from the runner. Do not drop a later assertion after a harmless prefix.
  const statements=body.split(/^\}\s*\);/m,1)[0].trim();
  if (/^(?:if\s*\(\s*(?:false|0)\s*\)|(?:[\w$]+\.)+[\w$]+\s*\)|(?:await\s+)?\w+\.test\(\s*(['"])[^'"\n]*\1\s*\))/.test(body)) return false;
  if (/^(?:return\s+)?(?:await\s+)?Promise\.resolve\([^()]*\)\s*;?\s*[})]/.test(body)) return false;
  if (/^(?:(?:const|let|var)\s+[^;\n]+;|\w+\+\+;|\s)*return\s*(?:[;\n}]|undefined\b)/.test(body)) return false;
  if (/^assert\.(?:deepE|e|strictE)qual\(\s*(\d+|true|false|null|['"][^'"]*['"])\s*,\s*\1\s*[,)]/.test(body) &&
      !/\b(?:assert\b|throw\b)/.test(statements.slice(statements.indexOf(')')+1))) return false;
  return !!body && !/^(?:\}|return(?:[ \t]*(?:(?:true|false|null|undefined|[-+]?\d+)\b[ \t]*)?(?:;|\n|\}))|(?:true|false|null|undefined|[-+]?\d+)\s*\))/.test(body);
}

// Node can report a passing file even when none of its test bodies ran. Require
// a sourced, successful test event for each non-optional entry in the plan.
export default async function* qualify(events) {
  const pending = new Set(JSON.parse(process.env.QUALIFICATION_TEST_FILES).map(canonical));
  const pins = pinInventory(process.env.QUALIFICATION_DIGEST ? undefined : process.env.QUALIFICATION_NAMED_CASES);
  if (process.env.QUALIFICATION_DIGEST && process.env.QUALIFICATION_DIGEST !== pins.digest)
    throw Error('Qualification inventory changed during the run.');
  const required = new Map(Object.entries(pins.required)
    .map(([file, names]) => [canonical(file), new Set(names)]));
  // Node 22 lacks entryFile. This adapter registers its cases in the update
  // module, which remains usable as a standalone maintenance suite.
  const maintenance = canonicalIfPresent('scripts/update/maintenance-tests.mjs');
  const adapter = canonicalIfPresent('scripts/tests/release-maintenance.test.mjs');
  const violations = [], skipped = [], texts = new Map();
  const allowed = new Map();
  if (process.platform !== 'darwin') allowed.set('macOS path preflight follows native case and normalization behavior', canonicalIfPresent('scripts/tests/output-paths.test.mjs'));
  if (process.platform !== 'win32') {
    allowed.set('Windows checks ordinary name aliases according to the actual directory', canonicalIfPresent('scripts/tests/peer-regressions.test.mjs'));
    allowed.set('Windows exclusive handles on individual installed components produce separate native evidence', maintenance);
    allowed.set('Windows native share lock blocks pointer publication and a subsequent retry succeeds', maintenance);
    if (process.getuid?.() === 0) allowed.set('a real directory write denial leaves the selected release usable', maintenance);
  }
  if (process.env.LEGATUS_TEST_REQUIRE_POWERSHELL !== '1') {
    allowed.set('fresh job reader and MCP preserve execution mismatches and never replay a request', canonicalIfPresent('scripts/tests/effect-ledger.test.mjs'));
    allowed.set('event file carries raw withheld observations and checkpoint advances after sync', canonicalIfPresent('scripts/tests/hardening.test.mjs'));
    allowed.set('MCP job hint preserves UTF-8 paths, resumes an interrupted wait and constrains result paths', canonicalIfPresent('scripts/tests/workbench.test.mjs'));
  }
  // Direct children finish before their parent. Pin the executed name, file
  // and parent together instead of counting declarations or data rows.
  const children=new Map();
  const expectedChildren=new Map([
    ['daybreak.test.mjs/Daybreak validation rejects invalid or misplaced selectors before dispatch',
      ['null selector','bad enum','nested agent selector','invalid selector on update','selector on input event']],
    ['daybreak.test.mjs/provider access errors and uncertain dispatch receive distinct Daybreak classifications with no retry',
      ['model-program-mismatch','program-unsupported','project-access-not-enabled','provider-cyber-policy','model-access','authentication','permission','billing','rate-limit','quota-unconfirmed','transport-unconfirmed']],
    ['repair-027.test.mjs/discovery preserves the exact child and the allowed read in mixed clauses',['catalogue assertions completed']]
  ]);
  let passed = 0;
  for await (const { type, data } of events) {
    if (type !== 'test:pass' || !data.file || !data.line || data.details?.type === 'suite') continue;
    const source = canonicalIfPresent(data.file);
    const entry = data.entryFile ? canonicalIfPresent(data.entryFile) : source === maintenance ? adapter : source;
    const {name} = data;
    if (data.todo !== undefined || (data.skip !== undefined && allowed.get(name) !== source)) {
      violations.push({name, issue:'unexpected skip or todo'});
      continue;
    }
    if (data.nesting !== 0) {
      if (data.nesting===1) children.set(source,[...(children.get(source)??[]),name]);
      // Subtests include computed names. Use their actual event location.
      if (!texts.has(source)) texts.set(source, readFileSync(source,'utf8').split(/\r?\n/));
      const body=texts.get(source).slice(data.line-1,data.line+8).join('\n').slice(data.column-1);
      const child=body.replace(/^(?:\w+\.)?test\(\s*(?:['"][^'"]+['"]|[\w$]+)\s*,/, "test('child',");
      if (child===body || !implemented(child,'child')) violations.push({name,issue:'unrecognized or empty executed subtest'});
      continue;
    }
    if (source !== (entry === adapter ? maintenance : entry) || !required.get(entry)?.has(name)) {
      violations.push({name, issue:'unexpected source, name or duplicate'});
      continue;
    }
    // Pinned top-level declarations use literal names and arrow bodies. Node
    // reports test('name') and an empty callback as successful too.
    if (!texts.has(source)) texts.set(source, readFileSync(source, 'utf8').split(/\r?\n/));
    const code = texts.get(source).slice(data.line - 1, data.line + 63).join('\n').slice(data.column - 1);
    if (!implemented(code, name)) {
      violations.push({name, issue:'missing or empty test implementation'});
      continue;
    }
    const pinned=expectedChildren.get(path.basename(source)+'/'+name);
    if(pinned && JSON.stringify(children.get(source))!==JSON.stringify(pinned))
        violations.push({name,issue:'missing or unexpected executed children',actual:children.get(source)});
    children.delete(source);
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
