import path from 'node:path';
import { realpathSync } from 'node:fs';

const canonical = file => realpathSync.native(path.resolve(file));
const canonicalIfPresent = file => {
  try { return canonical(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return path.resolve(file); }
};

// Node can report a passing file even when none of its test bodies ran. Require
// a sourced, successful test event for each non-optional entry in the plan.
export default async function* qualify(events) {
  const pending = new Set(JSON.parse(process.env.QUALIFICATION_TEST_FILES).map(canonical));
  const required = new Map(Object.entries(JSON.parse(process.env.QUALIFICATION_NAMED_CASES ?? '{}'))
    .map(([file, names]) => [canonical(file), new Set(names)]));
  // Node 22 lacks entryFile. This adapter registers its cases in the update
  // module, which remains usable as a standalone maintenance suite.
  const maintenance = canonicalIfPresent('scripts/update/maintenance-tests.mjs');
  const adapter = canonicalIfPresent('scripts/tests/release-maintenance.test.mjs');
  for await (const { type, data } of events) {
    if (type !== 'test:pass' || data.skip !== undefined || data.todo !== undefined ||
        data.details?.type === 'suite' || !data.line || !data.file) continue;
    const source = canonicalIfPresent(data.file);
    const entry = data.entryFile ? canonicalIfPresent(data.entryFile) : source === maintenance ? adapter : source;
    pending.delete(entry);
    // The maintenance adapter delegates to a single audited source. A
    // similarly named case in the wrapper or a sibling import does not count.
    const requiredSource = entry === adapter ? maintenance : entry;
    if (source === requiredSource) required.get(entry)?.delete(data.name);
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
