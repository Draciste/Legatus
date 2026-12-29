import { checkOutputVolume, inspectFileIdentity, requireIdentity } from './file-identity.mjs';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';

const statOptions = { bigint: true };
const copyFallbackCodes = new Set(['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV']);

export function requireOrdinaryWindowsPath(filename) {
    if (process.platform !== 'win32' || !filename) return;
    if (/^[/\\]{2}[?.][/\\]/.test(filename) ||
        filename.slice(path.parse(filename).root.length).split(/[/\\]/).some(part => part !== '.' && part !== '..' &&
            (part.length > 255 || /[:<>|"*?\x00-\x1f]|[. ]$/.test(part) ||
                /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\s*\.|$)/i.test(part)))) {
        throw Error('Select an ordinary Windows output path.');
    }
}

function artifactError(code, message, cause) {
    return Object.assign(new Error(message, { cause }), { code });
}

export async function pinPublicationTarget(destination) {
    requireOrdinaryWindowsPath(destination);
    const requestedParent = path.dirname(destination);
    const parent = await realpath(requestedParent);
    const identity = await lstat(parent, statOptions);
    await checkOutputVolume(parent, 'artifact-directory');
    const target = { parent, requestedParent, destination: path.join(parent, path.basename(destination)), identity };
    await checkPublicationTarget(target);
    return target;
}

export async function checkPublicationTarget(target) {
    try {
        const parent = await realpath(target.requestedParent);
        const current = await lstat(target.parent, statOptions);
        if (parent === target.parent && target.identity.isDirectory() && current.isDirectory() &&
            target.identity.ino !== 0n && current.ino === target.identity.ino && current.dev === target.identity.dev) return;
    } catch (cause) {
        throw artifactError('ARTIFACT_DIRECTORY_UNVERIFIED', 'Artifact parent could not be verified.', cause);
    }
    throw artifactError('ARTIFACT_DIRECTORY_UNVERIFIED', 'Artifact parent differs from the admitted directory.');
}

async function inPublicationDirectory(target, operation) {
    await checkPublicationTarget(target);
    if (process.platform !== 'linux') return operation(target.parent);

    let handle;
    try {
        handle = await open(target.parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        const actual = await handle.stat(statOptions);
        const directory = `/proc/self/fd/${handle.fd}`;
        if (!actual.isDirectory() || actual.dev !== target.identity.dev || actual.ino !== target.identity.ino ||
            await realpath(directory) !== target.parent) {
            throw artifactError('ARTIFACT_DIRECTORY_UNVERIFIED', 'Artifact directory handle differs from the admitted directory.');
        }
        return await operation(directory);
    } catch (cause) {
        if (cause.code === 'ENOENT' && !handle) {
            throw artifactError('ARTIFACT_DIRECTORY_UNVERIFIED', 'Artifact directory no longer exists.', cause);
        }
        throw cause;
    } finally {
        await handle?.close();
    }
}

function stagedName(filename, target) {
    if (path.dirname(filename) !== target.parent) {
        throw artifactError('ARTIFACT_STAGING_CHANGED', 'Staged artifact must be in the admitted directory.');
    }
    return path.basename(filename);
}

export function openStagedArtifact(filename, flags, target) {
    const name = stagedName(filename, target);
    return inPublicationDirectory(target, parent => open(path.join(parent, name), flags, 0o600));
}

// When the path or file changed, leave it for reconciliation without deleting it.
export async function discardStagedArtifact(filename, identity, target) {
    if (!identity) return false;
    try {
        const name = stagedName(filename, target);
        return await inPublicationDirectory(target, async parent => {
            const staged = path.join(parent, name);
            if (!sameFile(identity, await lstat(staged, statOptions))) return false;
            await unlink(staged);
            return true;
        });
    } catch { return false; }
}

function sameFile(first, second) {
    return first?.isFile() && second.isFile() && first.ino !== 0n &&
        first.ino === second.ino && first.dev === second.dev;
}

function sameSnapshot(first, second) {
    return sameFile(first, second) && first.size === second.size && first.mtimeNs === second.mtimeNs;
}

async function readStaged(handle, snapshot, expectedSha256, signal, output) {
    const hash = expectedSha256 && createHash('sha256');
    let bytes = 0n;
    signal?.throwIfAborted(); // already aborted streams can emit before the iterator attaches
    for await (const chunk of handle.createReadStream({ start: 0, autoClose: false, signal })) {
        bytes += BigInt(chunk.byteLength);
        if (bytes > snapshot.size) break;
        hash?.update(chunk);
        if (output) await output.writeFile(chunk);
    }
    if (bytes !== snapshot.size || !sameSnapshot(snapshot, await handle.stat(statOptions))) {
        throw artifactError('ARTIFACT_STAGING_CHANGED', 'Staged artifact changed during verification.');
    }
    const sha256 = hash?.digest('hex');
    if (expectedSha256 && sha256 !== expectedSha256) {
        throw artifactError('ARTIFACT_DIGEST_MISMATCH', 'Staged artifact does not match the expected SHA-256.');
    }
    return sha256;
}

async function checkFinalPath(destination, snapshot) {
    try {
        if (sameSnapshot(snapshot, await lstat(destination, statOptions))) return;
    } catch (cause) {
        throw artifactError('ARTIFACT_PUBLICATION_UNVERIFIED', 'Artifact destination could not be verified.', cause);
    }
    requireIdentity(await inspectFileIdentity(destination, 'artifact-destination'));
    throw artifactError('ARTIFACT_PUBLICATION_UNVERIFIED', 'Artifact destination differs from the published file.');
}

async function describeFailedCopy(destination, created) {
    if (!created) return 'ownership-unverified';
    try {
        if (!sameFile(created, await lstat(destination, statOptions))) return 'different-file';
        // The pathname can change after lstat. Keep any provisional copy for reconciliation.
        return 'retained-for-review';
    } catch (error) {
        return error.code === 'ENOENT' ? 'absent' : 'ownership-unverified';
    }
}

async function copyExclusively(source, snapshot, destination, target, expectedSha256, signal) {
    await checkPublicationTarget(target);
    signal?.throwIfAborted();
    const output = await open(destination, 'wx+', 0o600);
    let created;
    try {
        created = await output.stat(statOptions);
        await readStaged(source, snapshot, undefined, signal, output);
        signal?.throwIfAborted();
        await output.sync();
        const copied = await output.stat(statOptions);
        if (!sameFile(created, copied) || copied.size !== snapshot.size) {
            throw artifactError('ARTIFACT_COPY_UNVERIFIED', 'Artifact copy did not establish the expected identity and length.');
        }
        const sha256 = expectedSha256 && await readStaged(output, copied, expectedSha256, signal);
        await output.close();
        await checkFinalPath(destination, copied);
        await checkPublicationTarget(target);
        return { mode: 'exclusive-copy', atomic: false, bytes: Number(copied.size), ...(sha256 && { sha256 }) };
    } catch (cause) {
        await output.close().catch(() => {});
        const cleanup = await describeFailedCopy(destination, created);
        throw Object.assign(artifactError(cause.code ?? 'ARTIFACT_COPY_FAILED', 'Exclusive artifact publication failed.', cause),
            { publication: { mode: 'exclusive-copy', verified: false, cleanup } });
    }
}

// Callers finish, sync and close their private staging writer before publication.
// A hard link exposes the complete staging file without replacing a destination.
// The fallback exposes a provisional copy until verification, sync and close.
export async function publishFile(temporary, filename, { expectedBytes, expectedSha256, signal, target } = {}) {
    target ??= await pinPublicationTarget(filename);
    const { destination } = target;
    if ((expectedBytes !== undefined && (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0)) ||
        (expectedSha256 !== undefined && (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(expectedSha256)))) {
        throw TypeError('Artifact expectations must be an exact byte count and a hexadecimal SHA-256 digest.');
    }
    const digest = expectedSha256?.toLowerCase();
    const staging = stagedName(temporary, target);
    return inPublicationDirectory(target, parent => publishInDirectory(path.join(parent, staging),
        path.join(parent, path.basename(destination)), target, expectedBytes, digest, signal));
}

async function publishInDirectory(temporary, destination, target, expectedBytes, digest, signal) {
    signal?.throwIfAborted();
    const stagedPath = await lstat(temporary, statOptions);
    if (!stagedPath.isFile() || stagedPath.size > BigInt(Number.MAX_SAFE_INTEGER) ||
        (expectedBytes !== undefined && stagedPath.size !== BigInt(expectedBytes))) {
        throw artifactError('ARTIFACT_STAGING_CHANGED', 'Expected a regular staging file with the specified length.');
    }
    const source = await open(temporary, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
        const snapshot = await source.stat(statOptions);
        if (!sameSnapshot(stagedPath, snapshot)) {
            requireIdentity(await inspectFileIdentity(temporary, 'artifact-staging'));
            throw artifactError('ARTIFACT_STAGING_CHANGED', 'Staged file identity changed before publication.');
        }
        if (digest) await readStaged(source, snapshot, digest, signal);
        await checkPublicationTarget(target);
        signal?.throwIfAborted();
        try {
            await link(temporary, destination);
        } catch (error) {
            if (!copyFallbackCodes.has(error.code)) throw error;
            return await copyExclusively(source, snapshot, destination, target, digest, signal);
        }
        try {
            await checkFinalPath(destination, snapshot);
            await checkPublicationTarget(target);
        } catch (error) {
            throw Object.assign(error, { publication: { mode: 'hard-link', verified: false } });
        }
        return { mode: 'hard-link', atomic: true, bytes: Number(snapshot.size), ...(digest && { sha256: digest }) };
    } finally {
        await source.close();
    }
}
