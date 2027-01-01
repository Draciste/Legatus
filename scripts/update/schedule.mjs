import path from 'node:path';
import {mediaEnvironment} from './media-paths.mjs';
import { product } from './product.mjs';
function xml(s) {
  if (!s.isWellFormed() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(s))
    throw Error('A launchd plist argument contains a character not allowed in XML 1.0.');
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function systemd(s) {
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$') + '"';
}
export function schedule(ctx, platform = process.platform) {
  const script = ctx.managed
    ? path.join(ctx.managed, 'launch.mjs')
    : path.join(ctx.root, product.updater, 'cli.mjs');
  const args = [script, ...(ctx.managed ? ['update'] : []), 'tick'],
    id = 'org.draciste.' + product.name.toLowerCase() + '.update';
  const base = {
    platform,
    executable: process.execPath,
    arguments: args,
    frequency: 'daily',
    scope: 'current user',
    // Scheduler sessions may not inherit the invoking shell's environment.
    // Identify custom media settings but never embed their values.
    mediaEnvironment: Object.keys(mediaEnvironment()),
    mediaSetup: 'Set the listed variables to the same values for this user in the scheduler. Test update status there before enabling automatic installation.'
  };
  if ([base.executable, ...args].some((s) => /[\r\n\x00]/.test(s)))
    throw Error('Use paths representable in scheduler templates');
  if (platform === 'win32')
    return {
      ...base,
      taskName: id,
      setup:
        'In Task Scheduler create a daily task for the current user, using the executable and arguments below. Leave highest privileges off.',
      actionArguments: '"' + script + '" ' + args.slice(1).join(' ')
    };
  if (platform === 'darwin')
    return {
      ...base,
      files: {
        [id + '.plist']:
          '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>' +
          id +
          '</string><key>ProgramArguments</key><array>' +
          [base.executable, ...args].map((s) => '<string>' + xml(s) + '</string>').join('') +
          '</array><key>StartInterval</key><integer>86400</integer></dict></plist>'
      },
      setup:
        'Save the plist in ~/Library/LaunchAgents and load it with launchctl bootstrap in your logged-in user domain.'
    };
  if (platform === 'linux')
    return {
      ...base,
      files: {
        [id + '.service']:
          '[Unit]\nDescription=Check ' +
          product.name +
          ' updates\n[Service]\nType=oneshot\nExecStart=' +
          [base.executable, ...args].map(systemd).join(' ') +
          '\n',
        [id + '.timer']:
          '[Unit]\nDescription=Daily ' +
          product.name +
          ' update check\n[Timer]\nOnCalendar=daily\nPersistent=true\nRandomizedDelaySec=15m\n[Install]\nWantedBy=timers.target\n'
      },
      setup:
        'Save the units in ~/.config/systemd/user, run systemctl --user daemon-reload, then systemctl --user enable --now ' +
        id +
        '.timer.'
    };
  return { ...base, setup: 'Schedule the argument array with the current user scheduler.' };
}
