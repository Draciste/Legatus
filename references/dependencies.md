# Find the right installation

Use these commands at the root of a trusted Legatus copy. Only the last one
requests public release and reference data. To keep even background version
checks off, set `LEGATUS_UPDATE_MODE=manual` for the session.

```text
node scripts/openai-agents.mjs version
node scripts/openai-agents.mjs doctor
node scripts/openai-agents.mjs qualify
node scripts/openai-agents.mjs update inspect
node scripts/openai-agents.mjs update status
node scripts/openai-agents.mjs update check --only dependencies --fresh
```

`version` identifies the selected code. `doctor` checks the loaded SDK,
its resolved path, release pins, tokenizer backup and required portable media files.
`qualify` exercises local behavior with synthetic requests and decodes a WAV
with both readers. `inspect` reads local inventory,
including package contents, without waiting for a refresh. It can start local
programs to identify them. `status` reads the last observations. A successful
probe in one process does not test a different MCP connection.

## What to install

| Purpose | Components | How to maintain them |
|---|---|---|
| Run the core | Stable Node.js 22+ and the locked runtime. OpenAI SDK sends requests, Ajv checks schemas, saxes parses XML, gpt-tokenizer backs up text counts. | Use the [source installation](../README.md#install-from-source) or the [PowerShell installer](runtime-maintenance.md). Install all four even with Python available. |
| Portable media | Required ffmpeg.wasm and Mediabunny | [Install once per matching per-user generation](#required-portable-media-readers). The updater tracks the package pins and embedded FFmpeg separately. |
| Install and repair | npm, plus the private verifier and a matching portable Node when required for managed updates | Keep npm compatible with the Node that starts it. Legatus prepares the verifier separately so a broken SDK can still be replaced. |
| Standard Codex profile | The official OpenAI CLI and OpenAI Developers with its OpenAI Platform app | Follow the [Codex setup](../README.md#install-from-source). A signed-in app may expose account observations. Confirm the organization, role and source of a balance separately. |
| Agent access | Built-in `legatus-mcp` over stdio | Reconnect the host after selection changes. The test clients, Inspector and remote MCP connectors are separate. |
| Use an API | A credential scoped to the intended project and rights for that operation | Verify access for the intended resource. Finding an executable, tool or model cannot establish access, spend permission or free credits. |
| Optional local work | PowerShell for its wrappers and queue, Python with cached OpenAI tiktoken, native FFmpeg for decode evidence, Codex CLI for its own routes | Check the selected executable and its owner. An interpreter in another virtual environment, a WSL executable and a native Windows executable can all differ. |
| Optional integrations | Codex Security CLI, Plugin Eval, Daybreak Defense Factory and Tunnel Client | Use the corresponding package, host or plugin manager. Inspect the live plugin or service only for the task that needs it. A dependency check does not create a tunnel or submit work. |
| Release tests | Git, Python, npm, Node's test runner, PowerShell and [isolated clients](releases.md) | These have separate locks and checks. GitHub CLI is for the publisher. A user can verify and update without it. |

Check the paths before sharing diagnostics. File names, account names embedded
in paths and hashes of private text can be sensitive. The [update guide](updates.md)
explains host observations and why unavailable information can be unknown.

## Choose a compatible runtime

For a fresh installation prefer an up-to-date supported Node LTS. The following
floors describe these release lines. Use the actual installed package's
`engines.node` for other versions. The last two tools are optional.

| Consumer | Node 22 | Node 24 | Node 26 |
|---|---|---|---|
| Legatus core | 22.0.0 | 24.0.0 | 26.0.0 |
| Update verifier or npm 12.2.3 | 22.22.2 | 24.15.0 | 26.0.0 |
| MCP Inspector 2.21.0 | 22.23.4 | 24.22.1 | 26.12.1 |
| Codex Security CLI 0.17.0 | 22.22.2 | 24.15.0 | 26.0.0 |

On a minimum host use its compatible bundled npm. Legatus can launch npm
with the matching Node from its own installation. Check the actual paths
before switching a system runtime. The portable verifier targets x64 and
ARM64 on Windows, macOS and Linux with a compatible C library. Confirm the
[host support](https://github.com/nodejs/node/blob/main/BUILDING.md#supported-platforms)
and executable on the actual OS. A glibc build alone cannot qualify musl.

For new PowerShell installations use a
[supported release](https://learn.microsoft.com/en-us/powershell/scripting/install/powershell-support-lifecycle)
such as 7.6 LTS or a newer compatible line. The compatibility floors remain
7.2 on Windows and 7.4 on Linux and macOS. Run `$PSVersionTable` in the shell
that will launch the script. Updating the system shell may leave a host's
bundled shell unchanged.

## Diagnose the running process

1. Compare `versions.running`, `onDisk`, `selected` and `latestObserved` with
   their timestamps. Look at `clientObservation`, including the process ID,
   executable, OS, CPU, Node, libuv and the files observed by that process.
2. On the existing MCP connection use `update_status`. If the selection
   changed while it was running, reconnect that client and check again.
   A probe launched by an installer only tests its own fresh process.
3. For an unexpected package location, changed files, a mismatched lock or a
   failed known answer, qualify a clean installation from the correct lock.
   Check the separate PowerShell selection. Replacing an unrelated global
   package cannot repair the private runtime.
4. On Windows run `node scripts/file-identity.mjs` with the same executable.
   Optionally pass the destination directory as its only argument.
   Path and open-handle identities must agree. On some Windows volumes,
   Node 22.12–22.16 and 24.0–24.1 returned zero for the path device only.
   Use a supported patched build and repeat the check on that volume.
   Do not ignore a mismatch or remove an unrelated reservation. If the
   path is inaccessible, first resolve the access or mount problem.

## Count local text

```text
node scripts/openai-workbench.mjs tokens.local o200k_base README.md
node scripts/openai-workbench.mjs tokens.local cl100k_base README.md
node scripts/openai-workbench.mjs tokens.local o200k_harmony README.md
```

Use a UTF-8 file or pipe bytes to `-`. Choose the **encoding** explicitly.
A valid empty file counts as zero. The 32 MiB limit applies to the whole
input. The counter preserves line endings and a leading BOM, and treats
special-token spellings as ordinary text. Invalid UTF-8 and oversized input
are errors. Splitting a word across chunks can change the result.

The first choice is cached [OpenAI tiktoken](https://github.com/openai/tiktoken).
To set the interpreter, use an absolute `LEGATUS_UPDATE_PYTHON` path, including
the virtual environment's own executable if applicable. Default selection
uses the Windows OpenAI-Tiktoken environment when present, then `python`
on Windows or `python3` elsewhere. Set `TIKTOKEN_CACHE_DIR` to an absolute
directory with the matching dictionary. The secondary setting is
`DATA_GYM_CACHE_DIR`. Without either, Legatus checks the private Windows
environment's `encodings` directory if present for that environment,
otherwise `data-gym-cache` under the system temporary directory.

With an unavailable interpreter, package or dictionary, a corrupt cache,
a timeout or a failed verification, the same validated bytes go to the
required [gpt-tokenizer](https://github.com/niieani/gpt-tokenizer) worker.
It uses the lock and verified files in the direct or PowerShell installation.
The counter never downloads dictionaries, changes the original cache,
installs software or calls an API. If both engines fail, it reports an error.
Rerun after restoring the preferred environment to use it again.
On Windows ARM64 check wheel availability. The tiktoken 0.14.0 distribution
has no native Windows ARM64 wheel. A working local build remains usable.

Run `node scripts/openai-agents.mjs update inspect` to see `encodingChecks`
on the tiktoken row. Each entry checks a known ordinary-text token sequence
with the selected interpreter, its imported package and the corresponding
cached dictionary. `o200k_base` and `o200k_harmony` share one table. A
damaged table can leave `cl100k_base` available. The backup has a separate
test under `doctor` and `qualify`. These checks use fixed local inputs.
Background updates read distribution metadata without running these tests.

For the actual count read `source`, `version`, `encoding`, `bytes`, `sha256` and `tokens`.
The backup also reports `installation` and `fallbackReason`. For a second
reading use [cli.tokens](operations.md) with the official OpenAI CLI on
a supported encoding up to 1 MiB. Verify that both readers saw the same
text. Neither a count of the text nor equality of two counters measures
tool schemas, images, request wrapping, cache hits or charges. Use
[request-level input counts](extended-workflows.md#request-level-input-token-counts)
for the projected request and retain planning headroom. The final API
usage and billing records answer different questions.

## Required portable media readers

Use either provider directly, even on a host with native FFmpeg. Both run
under Node.js 22+ on Windows, macOS and Linux. Each command below runs from
the product root. Replace the example archive path with an absolute local
path. Use one of the install forms.

```text
node scripts/setup-portable-media.mjs install
node scripts/setup-portable-media.mjs status
node scripts/setup-portable-media.mjs check
node scripts/setup-portable-media.mjs export ABSOLUTE_NEW.zip
node scripts/setup-portable-media.mjs install --offline --from ABSOLUTE_NEW.zip
```

`status` verifies the installed files. `check` also starts each reader
separately, checks a 100 ms WAV, and verifies all 4,800 decoded PCM bytes
against a known waveform. Both must pass for release qualification.
Run `install --offline` to reuse an existing verified generation without
downloading. `DRACISTE_MEDIA_SEED` can supply an absolute path to the ZIP
if setup needs a generation. Use `install --repair` for confirmed damage
to expected files. It qualifies a new copy first and retains the suspect
directory for review. Resolve permission problems and unrelated entries
explicitly. Do not solve a denied probe by running as administrator.

DevAiAye and Legatus share one generation per user when the
[media lock](../scripts/portable-media-lock.json) matches. Different generations
coexist so an update to one product leaves the other usable. For a managed
installation through 0.1.43, use the [first upgrade procedure](updates.md#portable-media-updates)
before switching to a release with these readers. Allow about
34 MiB per generation plus space for staging. The default locations are
`%LOCALAPPDATA%/Draciste/media` on Windows,
`~/Library/Application Support/Draciste/media` on macOS and
`$XDG_DATA_HOME/Draciste/media` (usually `~/.local/share/Draciste/media`)
on Linux. An empty or relative `XDG_DATA_HOME` uses the per-user Linux
default. A malformed explicit override fails the check. For a different
location set `DRACISTE_MEDIA_HOME` to the same
absolute, private, physical directory in the installer, CLI and agent host.
Keep access restricted to your account. On Unix the directory must be owned
by your user and must not be writable by group or others. These checks
also apply when reusing an existing pack. Resolve the parent folder before
choosing a custom location. For example, macOS can expose a system temp
directory via a symbolic link. Choose a persistent private folder instead.

Initial online setup needs HTTPS access to `registry.npmjs.org`. It checks
the release-pinned SHA-512 of each npm archive before extracting any data,
then SHA-256 and length for each selected file. There are no package hooks,
global installs or PATH changes. Processing uses local bytes, with no
download on demand. A fresh scoped child receives the verified modules and
input on stdin. The child has read access to its worker and lock, no file
writes or subprocesses, no attached browser and no remote media loader.
Node [permissions](https://nodejs.org/api/permissions.html) limit accidental
access. For hostile inputs use appropriate OS isolation as well.

The helper receives input in bounded chunks. Only this process runs V8
with background work disabled to avoid hangs during shutdown. This can
add startup time. A timeout stays unverified even when a reply has started.
The diagnostic records the last observed phase, whether the input finished
writing, whether a reply started and whether the OS reported an exit.
A late phase such as `flushed` points to shutdown. Check host resources
and the deadline before trying another reader. Reinstalling a healthy pack
does not address a shutdown stall.

If a file is locked or changing (`MEDIA_PACK_BUSY`), wait for the other
process to finish and run `node scripts/setup-portable-media.mjs check`
again. Read-only files work if readable. For `MEDIA_PERMISSION` check
access to the selected directory and the worker. For `MEDIA_PACK_IO`
check storage and open-file limits. These conditions block repair, even
if the other reader has a missing file. The installer checks again before
replacing the directory so a new lock also stops the switch.

`ffmpeg.wasm` uses the single-threaded [@ffmpeg/core](https://ffmpegwasm.netlify.app/docs/faq/)
build with FFmpeg and ffprobe. The upstream core is GPL-2.0-or-later.
[Mediabunny](https://github.com/Vanilagy/mediabunny) is MPL-2.0. The product
archive contains the loader and pins. The installed third-party components
retain their own licenses. Review upstream terms and corresponding source
requirements before redistributing any offline copy.

The updater checks both package versions and separately looks for upstream
FFmpeg patch tags on the embedded engine's release line. A new upstream tag
does not establish that a matching WebAssembly build exists. Notifications
are the default. Verified product updates install the reviewed pins, including
in managed automatic mode. A source checkout needs another setup after a
pin change. Keep earlier generations while a retained version uses them.

## Reuse a media installation

```text
node scripts/openai-workbench.mjs audio.decoder
```

This diagnostic includes a separate `portableMedia` result for the two required
providers. A missing native decoder makes this combined diagnostic exit
nonzero. For only the required checks run `node scripts/setup-portable-media.mjs check`.

The native check tests the selected FFmpeg with a known 100 ms WAV and the expected
PCM bytes. Use trusted absolute directories on PATH, or explicitly set
`LEGATUS_FFMPEG_EXECUTABLE` to the real executable. An administrator may
select a compatible copy already maintained for another application.
For an independent pin set `LEGATUS_FFMPEG_SHA256` from a trusted source.
To check a specific pair, also set `LEGATUS_FFPROBE_EXECUTABLE` and optionally
`LEGATUS_FFPROBE_SHA256`. A failed companion check is visible separately
and fails this diagnostic even if the decoder passes.

Review the resolved target, [build origin](https://ffmpeg.org/download.html),
version, architecture, digest and [license](https://ffmpeg.org/legal.html)
of the actual binaries. Legatus does not distribute these binaries. Recheck
after any change, including a package manager link switch. A release number
from another distributor cannot establish an upgrade for this build.
Verify the [actual file](continuity.md#verify-a-local-audio-file) and its
codec separately. An unsupported decoder leaves playback unverified.
