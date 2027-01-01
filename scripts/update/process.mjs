import path from 'node:path';
import {mediaEnvironment} from './media-paths.mjs';
import {includesPortable,checkPortableReports,bindPortable,mediaSetup,mediaFailure} from './portable.mjs';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { spawn } from 'node:child_process';
import { access, lstat, open, realpath, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { npmHostSource } from './runtime.mjs';
import { product } from './product.mjs';
import { compare, digest, isCurrentVerifier, json, marker, metadataBytes, source } from './core.mjs';
import { at, diagnostic, fault, withCleanup } from './diagnostics.mjs';
export const codeDir = fileURLToPath(new URL('.', import.meta.url));
export function cleanEnv() {
  return {
    ...mediaEnvironment(),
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
  { cwd, input = '', timeout = 120000, env = cleanEnv(), max = 1024 * 1024, onLine, launcher = false, probeReport } = {}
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
      if (failure) return reject(failure);
      if (code !== 0) {
        const media = mediaFailure(probeReport, stdout);
        const reason = media?.detail ?? stderr.trim().slice(-800);
        return reject(fault('SUBPROCESS_FAILED',
          path.basename(exe) + ' exited ' + (signal ?? code) + (reason ? ': ' + reason : ''),
          { exitCode: code, ...(media && { observed: media.observed }) }));
      }
      if (onLine && buffer.trim()) reject(fault('MCP_PROTOCOL_ERROR', 'Incomplete MCP output line'));
      else resolve(stdout);
    });
    if (onLine) child.stdin.write(input);
    else child.stdin.end(input);
  });
}
export async function ci(dir, { node = process.execPath, optional = false, scripts = false } = {}) {
  const { chooseNpm } = await import(pathToFileURL(npmHostSource).href);
  const installer = await chooseNpm(node);
  const args = [
    installer.script,
    'ci',
    optional ? '--include=optional' : '--omit=optional',
    '--prefer-offline',
    '--no-fund',
    '--no-audit',
    '--no-progress',
    '--registry=https://registry.npmjs.org'
  ];
  if (!scripts) args.push('--ignore-scripts');
  return run(installer.node, args, {
    cwd: dir,
    timeout: 600000,
    env: { ...cleanEnv(), PATH: path.dirname(installer.node) + path.delimiter + (process.env.PATH ?? '') },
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
  const { ensurePackage } = await import('./verifier-cache.mjs');
  return at('prepare-verifier-cache', async () => ensurePackage({
    from, ...await packageCache(from, cache), ...opts, ci, run
  }));
}
export async function portableVerifier(cache) {
  const pkg =
    process.platform === 'darwin' && process.arch === 'arm64'
      ? 'node-bin-darwin-arm64'
      : 'node-' + (process.platform === 'win32' ? 'win' : process.platform) + '-' + process.arch;
  const dir = await privatePackage(path.join(codeDir, 'portable-node'), cache, { portable: pkg });
  return path.join(dir, 'node_modules', pkg, 'bin', process.platform === 'win32' ? 'node.exe' : 'node');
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
      node = await portableVerifier(cache);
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
// The standalone manager owns its own copy. Never import code from its parent.
export const identitySource = fileURLToPath(new URL(fromBootstrap ? './file-identity.mjs' : '../file-identity.mjs', import.meta.url));
export async function inspectUpdateVolume(dir, phase, sample) {
  const {checkOutputVolume, inspectFileIdentity, requireIdentity} = await import(
    fromBootstrap ? './file-identity.mjs' : '../file-identity.mjs');
  if (dir) await checkOutputVolume(dir, phase);
  return requireIdentity(await inspectFileIdentity(sample ?? identitySource, phase));
}
async function schemaValidatorRoot(maintenance) {
  const local = path.join(source, product.runtime);
  try {
    if (!fromBootstrap) {
      await access(path.join(local, 'node_modules', 'ajv', 'package.json'));
      const { inspectSdk } = await import('./verifier-cache.mjs');
      await inspectSdk(local,{schemaOnly:true});
      return local;
    }
  } catch (error) {
    if (!['ENOENT','ENOTDIR','VERIFIER_UNSAFE_PATH','VERIFIER_INCOMPLETE'].includes(error.code)) throw error;
  }
  if (!maintenance) return null;
  // The legacy release has no Ajv. Use the private verifier's exact locked
  // cache so even an offline verify or rollback can qualify that release.
  const { dest, hash } = await packageCache(codeDir, path.join(maintenance, 'libraries'));
  const { usableSchemaCache } = await import('./verifier-cache.mjs');
  return usableSchemaCache(dest, hash);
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
const modernVersion = '2026-07-28';
const ns = 'io.modelcontextprotocol/';

// A fresh client may skip initialization entirely. Compare both views of the
// same configured server, including schemas, then read the live version.
export function checkModernReply(reply, expectedId, version, legacySchemas) {
  function reject(code, detail) { throw fault('MCP_MODERN_'+code, detail); }
  const r=reply?.result;
  if (reply?.jsonrpc !== '2.0' || reply.id !== expectedId || reply.error || r?.resultType !== 'complete')
    reject('PROTOCOL','Unexpected MCP response on the per-request connection.');
  const info=r._meta?.[ns+'serverInfo'];
  if (info?.name !== product.mcpName || info?.version !== version)
    reject('IDENTITY','The per-request result did not identify this server and release.');
  if (expectedId===1 || expectedId===2) {
    if (r.ttlMs!==0 || r.cacheScope!=='private')
      reject('CACHE','Discovery and tool lists must be private and immediately stale.');
  } else if (Object.hasOwn(r,'ttlMs') || Object.hasOwn(r,'cacheScope')) {
    reject('CACHE','A tool call must not inherit discovery cache metadata.');
  }
  if (expectedId===1) {
    if(!Array.isArray(r.supportedVersions) || !r.supportedVersions.includes(modernVersion) ||
       !r.capabilities?.tools || typeof r.capabilities.tools!=='object' || Array.isArray(r.capabilities.tools))
      reject('DISCOVERY','server/discover did not offer the modern protocol and tools.');
  } else if (expectedId===2) {
    if (!Array.isArray(r.tools) || r.tools.length!==legacySchemas.size ||
        new Set(r.tools.map(t=>t?.name)).size!==legacySchemas.size ||
        r.tools.some(t=>!legacySchemas.has(t?.name) || !isDeepStrictEqual(t.inputSchema, legacySchemas.get(t.name))))
      reject('TOOLS','The modern tool set or schema differs from the verified legacy surface.');
  } else {
    const data=toolWitness(r);
    if(expectedId!==3 || data?.product!==product.name || data.installed!==version || data.clientObservation?.version!==version)
      reject('STATUS','The modern status call did not identify this running version.');
  }
}
async function checkModernMcp(entry, args, version, options, schemas) {
  const request = (id, method, params={}) => JSON.stringify({
    jsonrpc:'2.0', id, method, params:{...params,_meta:{
      [ns+'protocolVersion']:modernVersion,[ns+'clientCapabilities']:{},
      [ns+'clientInfo']:{name:'release-check',version:'1'}
    }}
  })+'\n';
  let expected=1;
  await run(process.execPath,[entry,...args],{
    ...options, input:request(1,'server/discover'),
    onLine(reply, stdin) {
      checkModernReply(reply,expected,version,schemas);
      expected++;
      if (expected===2) stdin.write(request(2,'tools/list'));
      else if (expected===3) stdin.write(request(3,'tools/call',{name:product.updateTool,arguments:{}}));
      else stdin.end();
    }
  });
  if(expected!==4) throw fault('MCP_MODERN_INCOMPLETE','Missing modern discovery, tools or status response.');
  return {version:modernVersion,cacheScope:'private',ttlMs:0,toolCount:schemas.size,statusCall:'verified'};
}

async function checkMcp(entry, args, version, options, runtime) {
  let observed, toolCount, schemas, functional = false, discovery = false;
  const checkModern = compare(version, '0.1.42') >= 0;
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
        if (checkModern) required.push('review_funding','plan_work');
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
        schemas = new Map(tools.map(t=>[t.name,t.inputSchema]));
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
  const modern=checkModern ? await checkModernMcp(entry,args,version,options,schemas) : undefined;
  return { ...observed, toolCount, legacy:'2025-11-25', ...(modern && {modern}), statusCall: functional ? 'verified' : 'unavailable-in-this-release',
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
  const current=compare(version,'0.1.42')>=0;
  if(current) {
    const b=doctor.tokenizerBackup, runtime=doctor.loaded;
    const validBackup = b?.name==='gpt-tokenizer' && b.required===true && b.role==='backup' &&
      b.knownAnswers==='passed' && b.integrity==='verified' && b.mode==='ordinary' &&
      typeof b.version==='string' && /^\d+\.\d+\.\d+$/.test(b.version) &&
      Array.isArray(b.encodings) && b.encodings.length===3 &&
      ['cl100k_base','o200k_base','o200k_harmony'].every(x=>b.encodings.includes(x));
    const validRuntime = runtime && runtime.node===process.versions.node && runtime.libuv===process.versions.uv &&
      runtime.platform===process.platform && runtime.arch===process.arch && runtime.executable===process.execPath &&
      typeof runtime.root==='string' && path.isAbsolute(runtime.root) && /^[0-9a-f]{64}$/.test(runtime.lockSha256) &&
      ['openai','saxes','ajv'].every(name=>{
        const entry=runtime.packages?.[name];
        if(!entry?.loaded || entry.loaded!==true || typeof entry.entry!=='string' || !path.isAbsolute(entry.entry) ||
           typeof entry.version!=='string'|| !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(entry.version)) return false;
        const relative=path.relative(path.join(runtime.root,'node_modules',name),entry.entry);
        return relative && relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative);
      }) && runtime.packages.openai.version===smoke.sdk;
    if(!validRuntime || !isDeepStrictEqual(runtime,smoke.loaded) || !validBackup || !isDeepStrictEqual(b,smoke.tokenizerBackup))
      throw fault('SDK_QUALIFICATION_FAILED','Runtime and backup tokenizer evidence missing, incomplete or inconsistent.');
  }
  return { sdk: doctor.sdk, actionCount: doctor.actionCount, syntheticRequests: smoke.syntheticRequests,
    ...(includesPortable(version)?{portableMedia:checkPortableReports(doctor.portableMedia,smoke.portableMedia)}:{}),
    ...(current?{loaded:doctor.loaded,tokenizerBackup:doctor.tokenizerBackup}:{}) };
}

// Agreement between two child processes alone does not identify this installation.
// Resolve from the candidate's own manifest, including during a launcher switch.
async function bindCandidate(dir, version, launcher, evidence) {
  if (!evidence.loaded) return; // Releases before 0.1.42 have no loaded-package receipt.
  const check = (ok, field) => {
    if (!ok) throw fault('SDK_CANDIDATE_MISMATCH', 'The runtime differs from this candidate: ' + field);
  };
  if (launcher) check((await marker(dir)).active === version, 'selection');
  const base = launcher ? path.join(dir,'releases',version) : dir;
  if(includesPortable(version))await bindPortable(base,evidence.portableMedia);
  const root = path.join(await realpath(base), product.runtime);
  const loaded = evidence.loaded;
  check(!path.relative(root,loaded.root) && !path.relative(root,await realpath(root)), 'runtime root');
  const manifest = path.join(root,'package.json');
  const resolver = createRequire(manifest);
  const bytes = await metadataBytes(path.join(root,'package-lock.json'));
  check(digest(bytes) === loaded.lockSha256, 'lock digest');
  const lock = JSON.parse(bytes.toString('utf8')), meta = await json(manifest);
  check(meta.version === version && lock.version === version && lock.packages?.['']?.version === version, 'release');
  for (const name of ['openai','saxes','ajv','gpt-tokenizer']) {
    const expected = meta.dependencies?.[name];
    const current = name === 'gpt-tokenizer' ? evidence.tokenizerBackup : loaded.packages[name];
    const directory = path.join(root,'node_modules',name);
    check(!path.relative(directory,await realpath(directory)), name + ' directory');
    const pkg = await json(path.join(directory,'package.json'));
    check(expected && current.version === expected && pkg.name === name && pkg.version === expected &&
      lock.packages[''].dependencies?.[name] === expected &&
      lock.packages['node_modules/'+name]?.version === expected, name + ' version');
    if (name !== 'gpt-tokenizer') {
      const file = await realpath(resolver.resolve(name));
      check(file === current.entry && (await lstat(file)).isFile(), name + ' entry');
    }
  }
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
  const fileIdentity = await observe('file-identity', async () => ({
    observed:await inspectUpdateVolume(null, 'update-verify', entry('cli'))
  }));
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
    if (fileIdentity.state !== 'verified' && fileIdentity.observed?.state !== 'unverified')
      throw fault('RUNTIME_FILE_IDENTITY',fileIdentity.error,{observed:fileIdentity.observed});
    const invoke = async command => JSON.parse(await run(process.execPath,
      [entry('cli'), ...(launcher ? ['cli'] : []), command], { ...options, probeReport:command }));
    const doctor = await invoke('doctor');
    const evidence = checkQualification(version, doctor, await invoke('qualify'));
    await bindCandidate(dir, version, launcher, evidence);
    return evidence;
  });
  return {
    runtime, fileIdentity,
    ok: fileIdentity.state === 'verified' && cli.state === 'verified' && mcp.state === 'verified' && runtime.state === 'verified',
    expected: version,
    via: launcher ? 'managed-launcher' : 'direct-entries',
    cli,
    mcp
  };
}
export async function qualify(dir, version, { install = false, maintenance, prepareVerifier = false } = {}) {
  await at('preflight-candidate-volume', () => inspectUpdateVolume(dir, 'qualify-candidate'));
  if (prepareVerifier && maintenance && !await schemaValidatorRoot(maintenance))
    await at('install-private-verifier', () => verifier(maintenance));
  if (install) {
    if(includesPortable(version))await at('prepare-portable-media',()=>run(process.execPath,[mediaSetup(dir),'install'],{
      cwd:dir,timeout:600000
    }));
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
