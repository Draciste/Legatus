import path from 'node:path';
import { access, realpath } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
const home = await realpath(fileURLToPath(new URL('.', import.meta.url)));
const moduleAt = (root, file) => import(pathToFileURL(path.join(root, file)).href);
const boot = path.join(home, 'bootstrap');
try {
  const { marker, validVersion, json } = await moduleAt(boot, 'core.mjs'),
    { product } = await moduleAt(boot, 'product.mjs');
  const current = await marker(home),
    args = process.argv.slice(2);
  let version = current.active;
  if (args[0] === '--release') {
    args.shift();
    version = args.shift();
    if (!validVersion(version)) throw Error('Select an installed stable version');
    if ((await json(path.join(home, 'maintenance', 'qualified', version + '.json'))).version !== version)
      throw Error('Unknown qualified release');
  }
  if (!version) throw Error('Finish the initial installation before starting this launcher');
  const physical = path.join(home, 'releases', version),
    root = await realpath(physical);
  if (root !== physical) throw Error('Unexpected release path');
  const command = args.shift() ?? 'locate';
  const code = path.join(root, product.updater);
  let manager = code;
  try {
    await access(path.join(code, 'cli.mjs'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    manager = boot;
  }
  if (command === 'update' || (command === 'cli' && args[0] === 'update')) {
    if (version !== current.active) throw Error('Manage updates from the active release');
    if (command === 'cli') args.shift();
    const { cli } = await moduleAt(manager, 'cli.mjs');
    await cli(args, root, home);
  } else if (command === 'locate') {
    const receipt = await json(path.join(home, 'maintenance', 'receipts', version + '.json'));
    const guideArchive = receipt.guideSha256
      ? path.join(root, product.name + '-v' + version + '.guides.zip')
      : null;
    console.log(
      JSON.stringify(
        {
          version,
          root,
          skill: path.join(root, product.skill),
          cli: path.join(root, product.cli),
          mcp: path.join(root, product.mcp),
          ...(guideArchive ? { guideArchive } : {})
        },
        null,
        2
      )
    );
  } else {
    if (!['cli', 'mcp'].includes(command)) throw Error('Use locate, cli, mcp, or update.');
    if (product.name === 'DevAiAye') {
      process.env.DEVAIAYE_PREVIOUS_INSTALLATION = home;
      process.env.DEVAIAYE_MANAGED_RELEASES_ROOT = path.join(home, 'releases');
    }
    if (manager === boot) await (await moduleAt(boot, 'notice.mjs')).startup({ root, managed: home });
    const child = spawn(process.execPath, [path.join(root, product[command]), ...args], {
      stdio: 'inherit',
      windowsHide: true
    });
    child.once('error', (e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => child.kill(sig));
    if (process.channel && process.env.MANAGED_ENTRY_PROBE === '1') {
      // The short-lived installer owns this probe, including the actual CLI/MCP child.
      const cancel = () => child.kill('SIGKILL');
      if (process.connected) process.once('disconnect', cancel);
      else cancel();
      child.once('close', () => {
        process.removeListener('disconnect', cancel);
        if (process.connected) process.disconnect();
      });
    }
    child.once('exit', (code, signal) => {
      process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
    });
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
