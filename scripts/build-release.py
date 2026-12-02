"""Build the portable source bundle from a committed tree. Used by release CI."""
import argparse
import hashlib
import json
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

PROJECT = "Legatus"
ROOT = Path(__file__).resolve().parents[1]
META = "scripts/RELEASE.json"
PACKAGES = ["scripts/agents-sdk/package.json"]
LOCK = "scripts/agents-sdk/package-lock.json"


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args])


def committed_json(commit, path):
    return json.loads(git("show", f"{commit}:{path}"))


def build(destination, expected_tag=None):
    if Path(git("rev-parse", "--show-toplevel").decode().strip()).resolve() != ROOT:
        raise ValueError("Build from the project's own Git checkout")
    commit = git("rev-parse", "HEAD^{commit}").decode().strip()
    meta = committed_json(commit, META)
    version = meta["version"]
    if meta["name"] != PROJECT or not re.fullmatch(r"(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}", version):
        raise ValueError("Invalid project release metadata")
    tag = "v" + version
    if expected_tag and (expected_tag != tag or
                         git("rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}").decode().strip() != commit):
        raise ValueError("The tag, committed version and checked-out commit must match")
    lock = committed_json(commit, LOCK)
    versions = [committed_json(commit, p)["version"] for p in PACKAGES]
    if any(v != version for v in [*versions, lock["version"], lock["packages"][""]["version"]]):
        raise ValueError("Product, package and lock versions differ")
    if committed_json(commit, PACKAGES[-1])["dependencies"] != lock["packages"][""]["dependencies"]:
        raise ValueError("Runtime dependency pins differ from the lockfile")
    destination = destination.resolve()
    destination.mkdir(parents=True, exist_ok=True)
    stem = f"{PROJECT}-{tag}"
    names = [stem + ".zip", stem + ".manifest.json", "SHA256SUMS"]
    if any((destination / n).exists() for n in names):
        raise FileExistsError("Use an empty output directory for release assets")
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        stage = Path(tmp)
        bundle = stage / names[0]
        git("-c", "core.autocrlf=false", "archive", "--format=zip", "-o", str(bundle), commit)
        with zipfile.ZipFile(bundle, "a") as archive:
            inventory = {}
            for entry in archive.infolist():
                if entry.is_dir():
                    continue
                if entry.filename == "RELEASE-BUILD.json" or entry.filename in inventory:
                    raise ValueError("Reserved or duplicate archive entry")
                if entry.external_attr >> 28 == 10:
                    raise ValueError("Release bundles require regular files")
                inventory[entry.filename] = hashlib.sha256(archive.read(entry)).hexdigest()
            receipt = dict(schema=1, repository="Draciste/" + PROJECT, version=version,
                           tag=tag, commit=commit, files=inventory)
            data = (json.dumps(receipt, sort_keys=True, indent=2) + "\n").encode()
            info = zipfile.ZipInfo("RELEASE-BUILD.json")
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)
        (stage / names[1]).write_bytes(data)
        sums = "".join(f"{hashlib.sha256((stage / n).read_bytes()).hexdigest()}  {n}\n" for n in names[:2])
        (stage / names[2]).write_bytes(sums.encode())
        for n in names:
            (stage / n).replace(destination / n)
    print(f"{stem} {commit} ({len(inventory)} source files)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument("--tag", help="Require this release tag to resolve to HEAD")
    args = parser.parse_args()
    build(args.out, args.tag)
