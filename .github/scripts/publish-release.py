"""Publish the tested artifact, resuming a partial draft without replacing assets."""
import argparse
import hashlib
import json
import re
import runpy
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REPO = "Draciste/Legatus"

# Release requirements are independent of the workflow job inventory.
FULL_SUITE = ("Extract the exact release archive", "Test release identity and changed files",
              "Inspect the received components against the bundle", "Recover the private verifier before installing the SDK",
              "Check release version", "Install and qualify the pinned Node runtime", "Verify the installed archive inventory", "Test Node and MCP",
              "Test PowerShell compatibility and recovery", "Test PowerShell fallback discovery and delegation")
CLIENTS = ("Test isolated JS and Python clients and both tokenizers",)
NATIVE = ("Extract matching native test source", "Run native recovery and tokenizer and both MCP clients")
BUNDLE_STEPS = ("Reproduce reviewed npm and IANA inputs", "Package the committed tree once")
RELEASE_STEPS = ("Verify the tested release digests", "Attest the tested release assets",
                 "Record the archive accepted by every test job")
REQUIRED_PLATFORM_STEPS = {
    "test (ubuntu-24.04, x64)": FULL_SUITE,
    "test (macos-26, arm64)": FULL_SUITE,
    "test (windows-2025, x64)": FULL_SUITE,
    "test (ubuntu-24.04, x64, LTS)": FULL_SUITE + CLIENTS,
    "test (ubuntu-24.04, x64, Node 24)": FULL_SUITE + ("Test additional npm and lock compatibility",),
    "test (macos-26, arm64, Node 26)": FULL_SUITE + CLIENTS,
    "test (windows-2025, x64, Node 26)": FULL_SUITE + CLIENTS,
    "native (ubuntu-24.04-arm, arm64)": NATIVE,
    "native (windows-11-arm, arm64)": NATIVE,
    "native (macos-26-intel, x64)": NATIVE,
}


def gh(*args):
    return subprocess.check_output(["gh", *args], text=True, encoding="utf-8").strip()


def api(route):
    return json.loads(gh("api", "repos/" + REPO + "/" + route))


def asset_hashes(release):
    assets = release["assets"]
    hashes = {a["name"]: a.get("digest") for a in assets}
    if len(assets) != len(hashes):
        raise ValueError("Duplicate release asset names")
    return hashes


def asset_names(tag):
    stem = "Legatus-" + tag
    return [stem + ".zip", stem + ".manifest.json", stem + ".sbom.zip", "SHA256SUMS"]


def require_provenance(folder, tag, commit, run_id, attempt):
    names = asset_names(tag)[:-1]
    expected = {name: hashlib.sha256((folder / name).read_bytes()).hexdigest() for name in names}
    if len(set(folder.iterdir())) != len(names) + 1 or not (folder / "SHA256SUMS").is_file():
        raise ValueError("Unexpected release artifact contents")
    prefix = f"https://github.com/{REPO}"
    workflow = REPO + "/.github/workflows/portability.yml"
    invocation = f"{prefix}/actions/runs/{run_id}/attempts/{attempt}"
    results = json.loads(gh("attestation", "verify", str(folder / names[0]), "--repo", REPO,
                            "--source-digest", commit, "--source-ref", "refs/tags/" + tag,
                            "--signer-workflow", workflow, "--deny-self-hosted-runners", "--format", "json"))
    for entry in results:
        stmt = entry["verificationResult"]["statement"]
        details = stmt["predicate"].get("runDetails", {})
        if (stmt["predicateType"] == "https://slsa.dev/provenance/v1" and
                details.get("metadata", {}).get("invocationId") == invocation and
                details.get("builder", {}).get("id") == "https://github.com/" + workflow + "@refs/tags/" + tag and
                len(stmt["subject"]) == len(expected) and
                {s["name"]: s["digest"].get("sha256") for s in stmt["subject"]} == expected):
            return
    raise ValueError("Missing build provenance for this run, attempt and exact asset set")


def publish(folder, tag, commit):
    match = re.fullmatch(r"v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", tag)
    if not match or not re.fullmatch(r"[a-f0-9]{40}", commit):
        raise ValueError("A stable tag and the tested commit are required")
    names = asset_names(tag)
    hashes = {n: hashlib.sha256((folder / n).read_bytes()).hexdigest() for n in names}
    expected = "".join(f"{hashes[n]}  {n}\n" for n in names[:-1]).encode()
    manifest = json.loads((folder / names[1]).read_bytes())
    with zipfile.ZipFile(folder / names[0]) as bundle:
        if bundle.read("RELEASE-BUILD.json") != (folder / names[1]).read_bytes():
            raise ValueError("External manifest differs from the tested archive inventory")
        # Independently check the downloaded artifact before creating or resuming a draft.
        verify_tree = runpy.run_path(str(ROOT / "scripts/release-integrity.py"))["verify_tree"]
        verify_tree(ROOT, commit, bundle, manifest)
        rows = bundle.read("CHANGELOG.md").decode().splitlines()
        changes = next(row.split("|")[3].split(" [Notes]")[0].strip()
                       for row in rows if row.startswith("| [" + tag[1:] + "]("))
    verify_bom = runpy.run_path(str(ROOT / ".github/scripts/components.py"))["verify"]
    verify_bom(folder / names[0], folder / names[2])
    if (folder / names[-1]).read_bytes() != expected or (
        manifest["repository"], manifest["version"], manifest["tag"], manifest["commit"]
    ) != (REPO, tag[1:], tag, commit):
        raise ValueError("The tested asset set does not match this release")
    if api("commits/" + tag)["sha"] != commit:
        raise ValueError("Remote tag differs from the tested commit")
    if api("immutable-releases").get("enabled") is not True:
        raise ValueError("Enable immutable releases before publishing")
    pages = json.loads(gh("api", "--paginate", "--slurp", "repos/" + REPO + "/releases?per_page=100"))
    releases = [r for page in pages for r in page]
    matches = [r for r in releases if r["tag_name"] == tag]
    if len(matches) > 1:
        raise ValueError("Ambiguous releases for this tag")
    release = matches[0] if matches else None
    if not release or release["draft"]:
        for r in releases:
            stable = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", r["tag_name"])
            if stable and not r["draft"] and not r["prerelease"] and (
                tuple(map(int, stable.groups())) > tuple(map(int, match.groups()))
            ):
                raise ValueError("A newer stable release is already public")
        if not release:
            notes = changes + "\n\nVerified portable source bundle, file inventory, SPDX and CycloneDX component inventories, and SHA-256 checksums. " + (
                f"[Changes and update instructions](https://github.com/{REPO}/blob/{tag}/CHANGELOG.md)."
            )
            gh("release", "create", tag, "--repo", REPO, "--verify-tag", "--draft",
               "--title", "Legatus " + tag[1:], "--notes", notes)
            draft = json.loads(gh("release", "view", tag, "--repo", REPO, "--json", "databaseId"))
            release = api("releases/" + str(draft["databaseId"]))
        if not release["draft"]:
            raise ValueError("Expected an unpublished draft")
        current = asset_hashes(release)
        if not current.keys() <= hashes.keys():
            raise ValueError("Draft contains an unexpected asset")
        for n in names:
            if n not in current:
                gh("release", "upload", tag, str(folder / n), "--repo", REPO)
            elif current[n] != "sha256:" + hashes[n]:
                raise ValueError("Existing draft asset differs: " + n)
        completed = api("releases/" + str(release["id"]))
        uploaded = asset_hashes(completed)
        if uploaded != {n: "sha256:" + h for n, h in hashes.items()}:
            raise ValueError("GitHub draft asset digests do not match")
        if api("commits/" + tag)["sha"] != commit:
            raise ValueError("Tag changed during release preparation")
        gh("release", "edit", tag, "--repo", REPO, "--draft=false", "--latest")
    published = api("releases/tags/" + tag)
    if published["draft"] or published["prerelease"] or not published.get("immutable"):
        raise ValueError("Expected a published immutable stable release")
    if asset_hashes(published) != {n: "sha256:" + h for n, h in hashes.items()}:
        raise ValueError("Published asset digests differ")
    gh("release", "verify", tag, "--repo", REPO)
    for n in names:
        gh("release", "verify-asset", tag, str(folder / n), "--repo", REPO)
    print(published["html_url"])


def attempt_jobs(route, attempt):
    endpoint = f"{route}/attempts/{attempt}/jobs?per_page=100"
    first = api(endpoint)
    rows = list(first["jobs"])
    for page in range(2, (first["total_count"] + 99) // 100 + 1):
        rows.extend(api(f"{endpoint}&page={page}")["jobs"])
    if len(rows) != first["total_count"] or len({job["id"] for job in rows}) != len(rows):
        raise ValueError("Incomplete or ambiguous platform job inventory")
    return rows


def require_job(rows, name, steps, commit, run_id):
    jobs = [row for row in rows if row["name"] == name]
    if not jobs:
        return False
    if len(jobs) == 1:
        job = jobs[0]
        if (job["status"] == "completed" and job["conclusion"] == "success"
                and job["head_sha"] == commit and str(job["run_id"]) == run_id):
            current = job.get("steps") or []
            if all(len(matches := [step for step in current if step["name"] == required]) == 1
                   and matches[0]["status"] == "completed" and matches[0]["conclusion"] == "success"
                   for required in steps):
                return True
    raise ValueError(f"The release archive has not passed the platform matrix: {name}")


def require_platform_matrix(route, current_attempt, bundle_attempt, current_jobs, commit, run_id):
    missing = dict(REQUIRED_PLATFORM_STEPS)
    missing["bundle"] = BUNDLE_STEPS
    for attempt in range(current_attempt, bundle_attempt - 1, -1):
        rows = current_jobs if attempt == current_attempt else attempt_jobs(route, attempt)
        # A newer failed or skipped job cannot fall back to an older success.
        for name, steps in tuple(missing.items()):
            if name == "bundle" and attempt != bundle_attempt:
                continue
            if require_job(rows, name, steps, commit, run_id):
                del missing[name]
        if not missing:
            return
    raise ValueError("The release archive has not passed the platform matrix: missing " + ", ".join(missing))


def publish_tested_run(tag, run_id):
    if not re.fullmatch(r"v(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}", tag) or not re.fullmatch(r"[1-9]\d*", run_id):
        raise ValueError("Expected a stable tag and numeric GitHub Actions run ID")
    commit = api("commits/" + tag)["sha"]
    workflow = api("actions/workflows/portability.yml")
    route = "actions/runs/" + run_id
    run = api(route)
    if (run["workflow_id"] != workflow["id"] or run["head_sha"] != commit or
        run["head_branch"] != tag or run["event"] not in ("push", "workflow_dispatch") or
        run["repository"]["full_name"] != REPO or run["head_repository"]["full_name"] != REPO):
        raise ValueError("Expected this repository's portability run on the exact release tag")
    if run["status"] != "completed":
        gh("run", "watch", run_id, "--repo", REPO, "--exit-status", "--interval", "20")
    finished = api(route)
    attempt = finished["run_attempt"]
    if (finished["status"] != "completed" or finished["conclusion"] != "success"
            or type(attempt) is not int or attempt < 1):
        raise ValueError("The release archive has not passed the platform matrix")
    current_jobs = attempt_jobs(route, attempt)
    if not require_job(current_jobs, "Release archive verified",
                       RELEASE_STEPS, commit, run_id):
        raise ValueError("The release archive has not passed the platform matrix")
    with tempfile.TemporaryDirectory() as tmp:
        gh("run", "download", run_id, "-R", REPO, "--name", "release-proof-" + str(attempt), "--dir", tmp)
        proof = json.loads((Path(tmp) / "proof.json").read_bytes())
        bundle = re.fullmatch("release-" + commit + r"-([1-9]\d*)", proof["BUNDLE"])
        if (proof["GITHUB_SHA"] != commit or proof["GITHUB_RUN_ID"] != run_id or not bundle
                or int(bundle[1]) > attempt):
            raise ValueError("Portability receipt does not identify this run's archive")
        require_platform_matrix(route, attempt, int(bundle[1]), current_jobs, commit, run_id)
        folder = Path(tmp) / "assets"
        gh("run", "download", run_id, "-R", REPO, "--name", proof["BUNDLE"], "--dir", str(folder))
        if hashlib.sha256((folder / ("Legatus-" + tag + ".zip")).read_bytes()).hexdigest() != proof["DIGEST"]:
            raise ValueError("Download differs from the archive used by the platform matrix")
        if hashlib.sha256((folder / ("Legatus-" + tag + ".sbom.zip")).read_bytes()).hexdigest() != proof["SBOM_DIGEST"]:
            raise ValueError("Download differs from the component archive used by the platform matrix")
        require_provenance(folder, tag, commit, run_id, attempt)
        latest = api(route)
        if (latest["status"], latest["conclusion"], latest["run_attempt"], latest["head_sha"]) != (
                "completed", "success", attempt, commit):
            raise ValueError("The portability run changed before publication")
        publish(folder, tag, commit)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("run_id")
    args = parser.parse_args()
    publish_tested_run(args.tag, args.run_id)
