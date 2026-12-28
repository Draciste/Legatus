# Verifying a Legatus installation or update

Stable installations follow [published GitHub Releases](https://github.com/Draciste/Legatus/releases/latest). Development checkouts follow their chosen remote, branch or pin. Documentation and CI commits can advance a branch between releases. The product version identifies the release series. The commit identifies its source, and the release inventory identifies the distributed file contents.

For routine checks and managed installation without GitHub CLI, see [update modes and recovery](updates.md).

## Inspect an installation

Run these commands from the installation you actually use. The first is offline. The second explicitly reads public GitHub release and tag metadata. These checks are read-only and use the project's supported Node runtime.

```text
node scripts/release-status.mjs --verify-files
node scripts/release-status.mjs --verify-files --online
node scripts/release-status.mjs --require-match
```

A Git checkout reports its revision and working-tree state. The published ZIP includes `RELEASE-BUILD.json` with the source commit and hashes of the shipped files. The online check also compares this inventory's digest with GitHub's published asset digest. Additional local files, installed third-party dependencies and already running processes have their own identities. A Git-generated source archive can expose its original commit through `RELEASE-REVISION`. A copy without provenance reports that its origin is unknown. A higher local version or a different commit at the same version calls for inspection before switching.

A successful online query can still report `same-version-different-commit`.
Inspect `comparison` before relying on it. The third command includes the
online and file checks and requires `same-release-commit`. For an installed
ZIP also require `source.verification.state` to be `match`. A development
checkout can establish a commit match without a ZIP inventory.

In a connected client call `update_status`, check `clientObservation.root`
and the observed version, then run the checks above **in that root**. Compare
with a fresh CLI and reconnect any older server. On a refreshed update check,
`matching-receipt` identifies the recorded managed release and
`matching-manifest` identifies an inventory matching the published digest.
The local inventory must be a regular file no larger than 4 MiB.
Neither comparison checks every installed file. Investigate `identity-conflict` before
switching. A `version-only` match leaves the origin unresolved.

## Install a verified public release

Starting with **0.1.8**, choose the named ZIP attached to a
[published release](https://github.com/Draciste/Legatus/releases).
The shell example resolves the latest published tag once. Review that tag
before using it. Use a new directory for the download and another for extraction.

```sh
set -eu
tag="$(gh release view --repo Draciste/Legatus --json tagName --jq .tagName)"
printf 'Selected release %s\n' "$tag"
gh release download "$tag" --repo Draciste/Legatus --dir downloads --pattern "Legatus-$tag.zip" --pattern "Legatus-$tag.manifest.json" --pattern "SHA256SUMS"
gh release verify "$tag" --repo Draciste/Legatus
for asset in "Legatus-$tag.zip" "Legatus-$tag.manifest.json" SHA256SUMS
do
  gh release verify-asset "$tag" "downloads/$asset" --repo Draciste/Legatus
done
```

GitHub's automatically generated source archives have a different verification
path. For a Git installation, fetch from the trusted remote and compare the
tag's resolved **commit**, including for annotated tags, before selecting it.
Older releases have only the evidence actually published with them.
[GitHub release verification](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)

Extract the verified ZIP into an empty installation directory using the native archive tool. Run `npm ci --prefix scripts/agents-sdk --ignore-scripts --omit=optional`, then `node scripts/openai-agents.mjs qualify` in the extracted directory. The test uses a local transport. If you also use the PowerShell launcher, qualify and select its SDK through the [runtime installer](runtime-maintenance.md). Retain user state, credentials and ongoing jobs when updating the installed skill and reconnecting MCP. Leave a working previous installation available until the new invocation succeeds. For shared dependencies, keep the installation channel and package manager that own them.

## Source bytes and line endings

The repository uses LF for text. Save generated text as UTF-8 with explicit LF
and preserve the intended final newline. Leave byte fixtures and files marked
`-text` alone. `git status` can be clean after a conversion. Run
`git ls-files --eol` and `node scripts/release-status.mjs --verify-files` to
locate CRLF or mixed line endings in sources indexed as LF.

After staging the intended changes, run `python scripts/release-integrity.py`
in the Git checkout. It compares all tracked files with their raw index blobs.
Inspect local edits first. For a conversion alone, save the affected text
with LF and recheck. For other byte differences, review content, encoding,
final newlines, filters and `.git/info/attributes`. Keep local work backed up.
There is no need to change global Git settings.

Build and publish from a trusted checkout containing the tagged commit.
Both steps compare source paths and bytes with Git objects independently
of the generated manifest. `RELEASE-REVISION` expands to the commit ID and
`RELEASE-BUILD.json` is generated separately. ZIP timestamps and compression
can differ across tools. Verify the actual published asset and its digest.

## Maintainer release procedure

Before tagging, run `node scripts/qualification-evidence.mjs` and the full
qualification. If a reviewed test or Battlegrounds scenario changes, inspect
the actual assertions, observe a failing counterexample and compare
`node scripts/qualification-evidence.mjs --propose` with the recorded pins
before updating them. Matching hashes establish content identity only.
The interface test compares the SDK action catalogue, two command
launchers and fresh MCP results on each platform. Timings cover local
lookup and startup. They convey no information about API latency or billing.

Run `node scripts/qualification-portable.mjs` with the qualified verifier
installation and `node scripts/render-index.mjs` to check the published
action table. Review any change before regenerating with `--write`. The
verifier lock covers x64 and arm64 for Linux, macOS and Windows. Each
native run qualifies only its own host and selected package.

For a separate public-source check, save `{"online":true}` to `sources.json`
and run `node scripts/openai-workbench.mjs interfaces.check sources.json`.
This opt-in check compares the provider document, release and OpenAPI
snapshots with the reviewed versions. Compare two downloaded files offline
using `node scripts/openai-workbench.mjs interfaces.compare baseline.json candidate.json`.
The baseline must match the pinned bytes. Inspect each changed schema and
its consumers, including shared fields several references away. Missing or
unreadable sources leave the affected check open. Recheck examples, links,
permissions and the negotiated MCP protocol before refreshing the index.
1. Keep unpublished work identifiable by its commit and local changes. If a distinct local build already used a version, record it as a local build and allocate a fresh patch version for a different public payload. Keep the product manifest, package versions, lockfile root, changelog, CLI and MCP consistent. Third-party dependencies retain their upstream versions.
2. Commit the intended source, create an annotated `vX.Y.Z` tag on that commit and push the branch and new tag together with `git push --atomic origin main refs/tags/vX.Y.Z`. A tag selects a candidate. The portability workflow builds one ZIP from the committed tree and tests those bytes on each operating system. A simultaneous branch push defers to the tag run.
3. Identify the **Portability** run for this tag. The branch summary identifies runs that defer to a matching tag. Each platform must complete extraction, installed inventory verification, Python release tests, version checks, SDK installation and qualification, Node and MCP tests, PowerShell compatibility and recovery, and PowerShell discovery and delegation. Check the tag's completed platform matrix and its `Release archive verified` job. From a trusted checkout, use `python .github/scripts/publish-release.py vX.Y.Z RUN_ID` with an authenticated maintainer GitHub CLI. It can wait for the run, retrieves the tested archive by its workflow receipt, checks the tag and repository immutability, fills a draft, compares GitHub's asset digests, publishes it and verifies each asset. The workflow token only needs read access to repository contents. An interrupted attempt can be resumed with the same tag and run. Existing conflicting assets stop publication.

   Publication checks actual Node, MCP and PowerShell job steps on Windows,
   macOS ARM64 and Linux at the minimum Node version, plus Linux on Node LTS.
   Use the latest result for each required job. Within a partial rerun of
   that release, retain a successful job only if the archive digest, platform,
   runtime requirements and checks still match. Identify the source attempt
   and confirm the required checks actually ran. For a fresh qualification,
   run the requested checks again, even on the same archive.
4. Confirm the latest release, download its named ZIP from GitHub and qualify the local installation from those verified bytes. Record the active CLI and the identity of a newly connected MCP. An already running client may still hold the previous version. Use a new patch release for corrections to a published payload.
