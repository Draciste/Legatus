"""Publish the tested artifact, resuming a partial draft without replacing assets."""
import argparse
import hashlib
import json
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

REPO = "Draciste/Legatus"


def gh(*args):
    return subprocess.check_output(["gh", *args], text=True, encoding="utf-8").strip()


def api(route):
    return json.loads(gh("api", "repos/" + REPO + "/" + route))


def publish(folder, tag, commit):
    match = re.fullmatch(r"v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", tag)
    if not match or not re.fullmatch(r"[a-f0-9]{40}", commit):
        raise ValueError("A stable tag and the tested commit are required")
    stem = "Legatus-" + tag
    names = [stem + ".zip", stem + ".manifest.json", "SHA256SUMS"]
    hashes = {n: hashlib.sha256((folder / n).read_bytes()).hexdigest() for n in names}
    expected = "".join(f"{hashes[n]}  {n}\n" for n in names[:2]).encode()
    manifest = json.loads((folder / names[1]).read_bytes())
    with zipfile.ZipFile(folder / names[0]) as bundle:
        if bundle.read("RELEASE-BUILD.json") != (folder / names[1]).read_bytes():
            raise ValueError("External manifest differs from the tested archive inventory")
        rows = bundle.read("CHANGELOG.md").decode().splitlines()
        changes = next(row.split("|")[3].split(" [Notes]")[0].strip()
                       for row in rows if row.startswith("| [" + tag[1:] + "]("))
    if (folder / names[2]).read_bytes() != expected or (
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
            notes = changes + "\n\nVerified portable source bundle, file inventory and SHA-256 checksums. " + (
                f"[Changes and update instructions](https://github.com/{REPO}/blob/{tag}/CHANGELOG.md)."
            )
            gh("release", "create", tag, "--repo", REPO, "--verify-tag", "--draft",
               "--title", "Legatus " + tag[1:], "--notes", notes)
            draft = json.loads(gh("release", "view", tag, "--repo", REPO, "--json", "databaseId"))
            release = api("releases/" + str(draft["databaseId"]))
        if not release["draft"]:
            raise ValueError("Expected an unpublished draft")
        current = {a["name"]: a.get("digest") for a in release["assets"]}
        if not current.keys() <= hashes.keys():
            raise ValueError("Draft contains an unexpected asset")
        for n in names:
            if n not in current:
                gh("release", "upload", tag, str(folder / n), "--repo", REPO)
            elif current[n] != "sha256:" + hashes[n]:
                raise ValueError("Existing draft asset differs: " + n)
        completed = api("releases/" + str(release["id"]))
        uploaded = {a["name"]: a.get("digest") for a in completed["assets"]}
        if uploaded != {n: "sha256:" + h for n, h in hashes.items()}:
            raise ValueError("GitHub draft asset digests do not match")
        if api("commits/" + tag)["sha"] != commit:
            raise ValueError("Tag changed during release preparation")
        gh("release", "edit", tag, "--repo", REPO, "--draft=false", "--latest")
    published = api("releases/tags/" + tag)
    if published["draft"] or published["prerelease"] or not published.get("immutable"):
        raise ValueError("Expected a published immutable stable release")
    if {a["name"]: a.get("digest") for a in published["assets"]} != {n: "sha256:" + h for n, h in hashes.items()}:
        raise ValueError("Published asset digests differ")
    gh("release", "verify", tag, "--repo", REPO)
    for n in names:
        gh("release", "verify-asset", tag, str(folder / n), "--repo", REPO)
    print(published["html_url"])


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
    if finished["conclusion"] != "success" or not any(
        job["name"] == "Release archive verified" and job["conclusion"] == "success"
        for job in api(route + "/jobs?per_page=100")["jobs"]
    ):
        raise ValueError("The release archive has not passed the platform matrix")
    with tempfile.TemporaryDirectory() as tmp:
        gh("run", "download", run_id, "-R", REPO, "--name", "release-proof-" + str(finished["run_attempt"]), "--dir", tmp)
        proof = json.loads((Path(tmp) / "proof.json").read_bytes())
        if (proof["GITHUB_SHA"] != commit or proof["GITHUB_RUN_ID"] != run_id or
            not re.fullmatch("release-" + commit + r"-[1-9]\d*", proof["BUNDLE"])):
            raise ValueError("Portability receipt does not identify this run's archive")
        folder = Path(tmp) / "assets"
        gh("run", "download", run_id, "-R", REPO, "--name", proof["BUNDLE"], "--dir", str(folder))
        if hashlib.sha256((folder / ("Legatus-" + tag + ".zip")).read_bytes()).hexdigest() != proof["DIGEST"]:
            raise ValueError("Download differs from the archive used by the platform matrix")
        publish(folder, tag, commit)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("run_id")
    args = parser.parse_args()
    publish_tested_run(args.tag, args.run_id)
