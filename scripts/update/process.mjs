import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { access, lstat, open, realpath, readFile, mkdir, copyFile, rename, mkdtemp } from 'node:fs/promises';
import { constants } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { product } from './product.mjs';
import { compare, digest, isCurrentVerifier, marker, source } from './core.mjs';
import { at, diagnostic, fault, withCleanup } from './diagnostics.mjs';
export const codeDir = fileURLToPath(new URL('.', import.meta.url));
export function cleanEnv() {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([k]) =>
        /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|TEMP|TMP|TMPDIR|LANG|LC_ALL|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS|XDG_CACHE_HOME)$/i.test(
          k
        )
      )
    ),
    CI: '1',
    DEVAIAYE_UPDATE_MODE: 'manual',
    LEGATUS_UPDATE_MODE: 'manual'
  };
}
export function run(
  exe,
  args,
  { cwd, input = '', timeout = 120000, env = cleanEnv(), max = 1024 * 1024, onLine, launcher = false } = {}
) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      cwd,
      env: launcher ? { ...env, MANAGED_ENTRY_PROBE: '1' } : env,
      stdio: launcher ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false
    });
    let stdout = '',
      stderr = '',
      buffer = '',
      size = 0,
      failure,
      killTimer;
    const stop = (error) => {
      if (failure) return;
      failure = error;
      child.stdin.destroy();
      if (launcher && child.connected) child.disconnect();
      else child.kill('SIGKILL');
      killTimer = setTimeout(() => {
        child.kill('SIGKILL');
        child.stdout.destroy();
        child.stderr.destroy();
        clearTimeout(timer);
        reject(failure);
      }, 500);
    };
    const timer = setTimeout(
      () => stop(fault('UPDATE_TIMEOUT', 'Timed out: ' + path.basename(exe))),
      timeout
    );
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (s) => {
      if (failure) return;
      size += Buffer.byteLength(s);
      if (size > max) return stop(fault('OUTPUT_LIMIT', 'Subprocess output too large'));
      if (!onLine) {
        stdout += s;
        return;
      }
      buffer += s;
      try {
        for (let end; (end = buffer.indexOf('\n')) >= 0; ) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          onLine(JSON.parse(line), child.stdin);
        }
      } catch (e) {
        stop(e);
      }
    });
    child.stderr.on('data', (s) => {
      stderr = (stderr + s).slice(-4096);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      reject(e);
    });
    child.stdin.on('error', () => {});
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      if (failure || code !== 0)
        reject(
          failure ??
            fault(
              'SUBPROCESS_FAILED',
              path.basename(exe) + ' exited ' + (signal ?? code) + ': ' + stderr.trim().slice(-800),
              { exitCode: code }
            )
        );
      else if (onLine && buffer.trim()) reject(fault('MCP_PROTOCOL_ERROR', 'Incomplete MCP output line'));
      else resolve(stdout);
    });
    if (onLine) child.stdin.write(input);
    else child.stdin.end(input);
  });
}
async function npmScript() {
  const dirs = [
    path.dirname(process.execPath),
    ...(process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute)
  ];
  for (const dir of dirs) {
    const paths = [
      path.join(dir, 'node_modules/npm/bin/npm-cli.js'),
      path.join(dir, '../lib/node_modules/npm/bin/npm-cli.js'),
      path.join(dir, '../share/nodejs/npm/bin/npm-cli.js')
    ];
    if (process.platform !== 'win32') paths.push(path.join(dir, 'npm'));
    for (const file of paths) {
      try {
        const p = await realpath(file);
        if (path.basename(p) === 'npm-cli.js') return p;
      } catch {
        /* another location */
      }
    }
  }
  throw Error(
    'Cannot locate npm-cli.js for the installed Node.js. Install npm using the same runtime channel.'
  );
}
export async function ci(dir, { node = process.execPath, optional = false, scripts = false } = {}) {
  const args = [
    await npmScript(),
    'ci',
    optional ? '--include=optional' : '--omit=optional',
    '--prefer-offline',
    '--no-fund',
    '--no-audit',
    '--no-progress',
    '--registry=https://registry.npmjs.org'
  ];
  if (!scripts) args.push('--ignore-scripts');
  return run(node, args, {
    cwd: dir,
    timeout: 600000,
    env: { ...cleanEnv(), PATH: path.dirname(node) + path.delimiter + (process.env.PATH ?? '') },
    max: 4 * 1024 * 1024
  });
}
async function packageCache(from, cache) {
  const locked = await readFile(path.join(from, 'package-lock.json'));
  const hash = digest(locked);
  const dest = path.join(cache, hash.slice(0, 32) + '-' + process.platform + '-' + process.arch);
  return { dest, hash };
}
async function privatePackage(from, cache, opts) {
  const { dest, hash } = await packageCache(from, cache);
  try {
    await access(path.join(dest, '.ready'));
    return dest;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const tmp = await mkdtemp(path.join(cache, '.npm-'));
  // An interrupted install is never selected. Both caches are protected by the installation lock.
  const { rm } = await import('node:fs/promises');
  await withCleanup(
    async () => {
      for (const file of ['package.json', 'package-lock.json'])
        await copyFile(path.join(from, file), path.join(tmp, file));
      await ci(tmp, opts);
      await (await import('node:fs/promises')).writeFile(path.join(tmp, '.ready'), hash);
      await rename(tmp, dest);
    },
    () => rm(tmp, { recursive: true, force: true }),
    'remove-verifier-staging'
  );
  return dest;
}
export async function verifier(state) {
  const cache = path.join(state, 'libraries');
  let node = process.execPath;
  if (!isCurrentVerifier(process.versions.node)) {
    const override = process.env[product.name.toUpperCase() + '_VERIFIER_NODE'];
    if (override) {
      if (!path.isAbsolute(override)) throw Error('Verifier Node must be an absolute path');
      node = override;
    } else {
      const pkg =
        process.platform === 'darwin' && process.arch === 'arm64'
          ? 'node-bin-darwin-arm64'
          : 'node-' + (process.platform === 'win32' ? 'win' : process.platform) + '-' + process.arch;
      const dir = await privatePackage(path.join(codeDir, 'portable-node'), cache, { optional: true });
      node = path.join(dir, 'node_modules', pkg, 'bin', process.platform === 'win32' ? 'node.exe' : 'node');
    }
    const ver = (await run(node, ['-p', 'process.versions.node'])).trim();
    if (!isCurrentVerifier(ver))
      throw Error(
        'A compatible verifier Node is required. Set ' +
          product.name.toUpperCase() +
          '_VERIFIER_NODE to its absolute path.'
      );
  }
  return { node, libs: await privatePackage(codeDir, cache, { node }) };
}
export function initializeMessages() {
  return (
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        clientInfo: { name: 'release-check', version: '1' },
        capabilities: {}
      }
    }) + '\n'
  );
}
function identity(name, version, expectedName, expectedVersion, component) {
  const observed = {
    name: typeof name === 'string' ? name.slice(0, 100) : null,
    version: typeof version === 'string' ? version.slice(0, 100) : null
  };
  if (name !== expectedName || version !== expectedVersion)
    throw fault('ENTRY_IDENTITY_MISMATCH', 'The entry point returned a different product or version.', {
      component,
      observed
    });
  return observed;
}
const fromBootstrap = path.basename(codeDir) === 'bootstrap';
async function schemaValidatorRoot(maintenance) {
  const local = path.join(source, product.runtime);
  try {
    if (!fromBootstrap) {
      await access(path.join(local, 'node_modules', 'ajv', 'package.json'));
      return local;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!maintenance) return null;
  // The legacy release has no Ajv. Use the private verifier's exact locked
  // cache so even an offline verify or rollback can qualify that release.
  const { dest, hash } = await packageCache(codeDir, path.join(maintenance, 'libraries'));
  try {
    if (await readFile(path.join(dest, '.ready'), 'utf8') !== hash) return null;
    await access(path.join(dest, 'node_modules', 'ajv', 'package.json'));
    return dest;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}
function compileToolSchema(schema, compilers, runtime) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema) || schema.type !== 'object') return null;
  const dialect = schema.$schema;
  if (dialect !== undefined && typeof dialect !== 'string') return null;
  const parsed = dialect?.match(/^https?:\/\/json-schema\.org\/(draft-07|draft\/2019-09|draft\/2020-12)\/schema#?$/);
  if (dialect !== undefined && !parsed) return null;
  const name = parsed?.[1] === 'draft-07' ? '07' : parsed?.[1] === 'draft/2019-09' ? '2019' : '2020';
  if (!compilers.has(name)) {
    const module = name === '07' ? 'ajv' : 'ajv/dist/' + name;
    const requireRuntime = createRequire(path.join(runtime, 'package.json'));
    const Ajv = requireRuntime(path.join(runtime, 'node_modules', module)).default;
    // Tool schemas resolve independently, without a network loader.
    compilers.set(name, new Ajv({ strict: false, addUsedSchema: false, logger: false }));
  }
  const meta = name === '07' ? 'http://json-schema.org/draft-07/schema#'
    : 'https://json-schema.org/draft/' + (name === '2020' ? '2020-12' : '2019-09') + '/schema';
  try { return compilers.get(name).compile(dialect === undefined ? schema : { ...schema, $schema: meta }); }
  catch { return null; }
}
function toolWitness(result) {
  if (result?.isError === true) return null;
  if (result?.structuredContent) return result.structuredContent;
  const content = result?.content?.find?.(entry => entry?.type === 'text');
  try { return JSON.parse(content?.text); } catch { return null; }
}
async function checkMcp(entry, args, version, options, runtime) {
  let observed, toolCount, functional = false, discovery = false;
  const checkStatus = compare(version, product.updateToolsSince) >= 0;
  const checkDiscovery = compare(version, '0.1.17') >= 0;
  const statusParameters = { name: product.updateTool, arguments: {} };
  const discoveryParameters = { name: 'find_action', arguments: { query: 'models.retrieve', limit: 1 } };
  const probes = [checkStatus && statusParameters, checkDiscovery && discoveryParameters].filter(Boolean);
  const send = (stream, msg) => stream.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  await run(process.execPath, [entry, ...args], {
    ...options,
    input: initializeMessages(),
    onLine(reply, stdin) {
      if (reply.jsonrpc !== '2.0' || reply.error)
        throw fault('MCP_PROTOCOL_ERROR', 'MCP returned an invalid or error response');
      if (reply.id === 1 && !observed) {
        const info = reply.result?.serverInfo;
        observed = identity(info?.name, info?.version, product.mcpName, version, 'mcp');
        if (reply.result.protocolVersion !== '2025-11-25' || !reply.result.capabilities?.tools)
          throw fault(
            'MCP_PROTOCOL_ERROR',
            'MCP did not negotiate the requested protocol and tool capability'
          );
        send(stdin, { method: 'notifications/initialized' });
        send(stdin, { id: 2, method: 'tools/list', params: {} });
      } else if (reply.id === 2 && observed && toolCount === undefined) {
        const tools = reply.result?.tools;
        if (
          !Array.isArray(tools) ||
          !tools.length ||
          !tools.every((t) => typeof t?.name === 'string' && t.name.length)
        )
          throw fault('MCP_TOOLS_UNAVAILABLE', 'MCP initialized but did not return a usable tool list');
        const names = new Set(tools.map((tool) => tool.name));
        const required = [...product.baselineTools];
        if (checkStatus) required.push(product.updateTool);
        if (checkDiscovery) required.push('list_results');
        const missing = required.filter((name) => !names.has(name));
        if (names.size !== tools.length || missing.length)
          throw fault('MCP_TOOLS_UNAVAILABLE', 'Duplicate MCP names or missing required tools: ' + missing.join(', '));
        if (!runtime)
          throw fault('MCP_VALIDATOR_UNAVAILABLE', 'The pinned MCP schema validator is missing. Use a current installed Legatus or repair the managed installation with update apply --to.');
        const compilers = new Map();
        const validators = new Map(tools.map(tool => [tool.name, compileToolSchema(tool.inputSchema, compilers, runtime)]));
        const invalid = tools.find(tool => !validators.get(tool.name));
        if (invalid)
          throw fault('MCP_TOOLS_UNAVAILABLE', 'MCP advertised an invalid input schema for ' + invalid.name.slice(0, 100));
        for (const { name, arguments: args } of probes) {
          let compatible;
          try { compatible = validators.get(name)(args); }
          catch {
            throw fault('MCP_TOOLS_UNAVAILABLE', 'MCP input schema could not evaluate the qualification call for ' + name);
          }
          if (!compatible)
            throw fault('MCP_TOOL_INPUT_INCOMPATIBLE', 'MCP advertised a schema incompatible with the qualification call for ' + name);
        }
        toolCount = names.size;
        if (checkStatus) send(stdin, { id: 3, method: 'tools/call', params: statusParameters });
        else stdin.end();
      } else if (reply.id === 3 && toolCount && checkStatus && !functional) {
        const status = toolWitness(reply.result);
        if (status?.product !== product.name || status.installed !== version || status.clientObservation?.version !== version)
          throw fault('MCP_STATUS_CALL_FAILED', 'The read-only status call did not identify this running version.');
        functional = true;
        if (checkDiscovery) send(stdin, { id: 4, method: 'tools/call', params: discoveryParameters });
        else stdin.end();
      } else if (reply.id === 4 && functional && checkDiscovery && !discovery) {
        const result = toolWitness(reply.result);
        if (result?.version !== version || result?.matches?.[0]?.action !== 'models.retrieve')
          throw fault('MCP_DISCOVERY_CALL_FAILED', 'The running catalog did not resolve the action used for qualification.');
        discovery = true;
        stdin.end();
      } else if (reply.id !== undefined || typeof reply.method !== 'string')
        throw fault('MCP_PROTOCOL_ERROR', 'Unexpected MCP response during verification');
    }
  });
  if (!toolCount || checkStatus && !functional || checkDiscovery && !discovery)
    throw fault('MCP_HANDSHAKE_INCOMPLETE', 'MCP exited before completing initialization and tool discovery');
  return { ...observed, toolCount, statusCall: functional ? 'verified' : 'unavailable-in-this-release',
    ...(checkDiscovery ? { discoveryCall: 'verified' } : {}) };
}
const runtimeCases = ['exact-json', 'multipart-bytes', 'split-utf8-sse', 'partial-sse', 'unknown-write-once',
  'blocked-preflight', 'daybreak-session-json', 'svg-validation','request-timeout','fresh-process-recovery'];
// Do not accept an unrelated successful test, a stale receipt or a partial list.
export function checkQualification(version, doctor, smoke) {
  const cases = smoke?.passed;
  if (doctor?.version !== version || doctor.ready !== true || doctor.liveWebSocket !== true ||
      doctor.responsesWebSocketPilot !== true || !Number.isSafeInteger(doctor.actionCount) || doctor.actionCount < 1 ||
      typeof doctor.sdk !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(doctor.sdk) ||
      smoke?.version !== version || smoke.sdk !== doctor.sdk || smoke.networkUsed !== false ||
      !Array.isArray(cases) || cases.some(name => typeof name !== 'string' || !name.trim()) ||
      new Set(cases).size !== cases.length || runtimeCases.some(name => !cases.includes(name)) ||
      !Number.isSafeInteger(smoke.syntheticRequests) || smoke.syntheticRequests < 11 ||
      (cases.length === runtimeCases.length && smoke.syntheticRequests !== 11))
    throw fault('SDK_QUALIFICATION_FAILED', 'Incomplete or inconsistent offline doctor and SDK qualification results.');
  return { sdk: doctor.sdk, actionCount: doctor.actionCount, syntheticRequests: smoke.syntheticRequests };
}

// Exercise the two entry points independently so one broken route cannot hide the other.
export async function probeEntries(dir, version, { launcher = false, timeout = 20000, maintenance } = {}) {
  const entry = (component) => path.join(dir, launcher ? 'launch.mjs' : product[component]);
  // Real clients can start from outside the installation.
  const options = { timeout, launcher };
  async function observe(component, probe) {
    const phase = (launcher ? 'launcher-' : 'candidate-') + component;
    try {
      return { state: 'verified', ...(await at(phase, probe)) };
    } catch (e) {
      const failure = { state: 'failed', ...diagnostic(e) };
      if (e.code === 'SUBPROCESS_FAILED') {
        // A child can report only an exit code. Record a separate OS observation
        // if its current on-disk entry cannot be opened, without guessing who owns a handle.
        try {
          let root = dir;
          if (launcher) {
            const current = await marker(dir);
            if (!current.active) return failure;
            root = path.join(dir, 'releases', current.active);
          }
          const file = path.join(root, product[component]);
          if ((await lstat(file)).isFile()) {
            const h = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
            await h.close();
          }
        } catch (osError) {
          failure.entryReadError = diagnostic(osError);
        }
      }
      return failure;
    }
  }
  const cli = await observe('cli', async () => {
    const data = JSON.parse(
      await run(process.execPath, [entry('cli'), ...(launcher ? ['cli'] : []), 'version'], options)
    );
    return identity(data.name, data.version, product.name, version, 'cli');
  });
  const mcp = await observe('mcp', async () => {
    const state = maintenance ?? (launcher ? path.join(dir, 'maintenance')
      : fromBootstrap ? path.join(codeDir, '..', 'maintenance') : undefined);
    return checkMcp(entry('mcp'), [...(launcher ? ['mcp'] : []), dir, dir], version, options,
      await schemaValidatorRoot(state));
  });
  const runtime = await observe('runtime', async () => {
    const invoke = async command => JSON.parse(await run(process.execPath,
      [entry('cli'), ...(launcher ? ['cli'] : []), command], options));
    const doctor = await invoke('doctor');
    return checkQualification(version, doctor, await invoke('qualify'));
  });
  return {
    runtime,
    ok: cli.state === 'verified' && mcp.state === 'verified' && runtime.state === 'verified',
    expected: version,
    via: launcher ? 'managed-launcher' : 'direct-entries',
    cli,
    mcp
  };
}
export async function qualify(dir, version, { install = false, maintenance, prepareVerifier = false } = {}) {
  if (prepareVerifier && maintenance && !await schemaValidatorRoot(maintenance))
    await at('install-private-verifier', () => verifier(maintenance));
  if (install) {
    await at('install-private-runtime', () =>
      ci(path.join(dir, product.runtime), {
        optional: product.name === 'DevAiAye',
        scripts: product.name === 'DevAiAye'
      })
    );
    if (product.name === 'DevAiAye')
      await at('prepare-media', () =>
        run(process.execPath, [path.join(dir, 'tools/setup-media-tools.mjs')], {
          cwd: dir,
          timeout: 600000
        })
      );
  }
  const health = await probeEntries(dir, version, { maintenance });
  if (!health.ok)
    throw fault('CANDIDATE_ENTRY_FAILED', 'Candidate CLI, MCP or runtime qualification failed.', { health });
  return health;
}
