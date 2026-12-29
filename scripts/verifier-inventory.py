"""Reproduce the verifier's installed-file pins from the three reviewed npm locks.

Run only when maintaining the locks. The installer uses the shipped inventory
offline. No archive is extracted or executed here. The optional directory holds
verified tarballs named by their complete SHA-512 hex digest.
"""
import base64
import hashlib
import json
import re
import sys
import time
from urllib.error import HTTPError, URLError
import tarfile
import tempfile
from pathlib import Path, PurePosixPath
from urllib.request import urlopen


def check(ok, what):
    if not ok:
        raise ValueError(what)


def check_source(dep, package):
    check(re.fullmatch(r"(?:@[A-Za-z0-9._-]+/)?[A-Za-z0-9._-]+", package) and ".." not in package and
          re.fullmatch(r"[0-9]+[.][0-9]+[.][0-9]+(?:[+-][A-Za-z0-9.-]+)?", dep["version"]) and
          dep.get("name", package) == package and
          dep["resolved"] == "https://registry.npmjs.org/" + package + "/-/" +
          package.split("/")[-1] + "-" + dep["version"] + ".tgz", "Unrecognized package source for " + package)


def fetch_archive(url, target, expected):
    for attempt in range(3):
        part = None
        try:
            with urlopen(url, timeout=90) as src, tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as out:
                part = Path(out.name)
                check(src.url == url and src.status == 200, "Unexpected response")
                h = hashlib.sha512()
                for chunk in iter(lambda: src.read(1048576), b""):
                    check(out.tell() + len(chunk) <= 128 * 1024**2, "Archive too large")
                    out.write(chunk)
                    h.update(chunk)
            check(h.digest() == expected, "Archive disagrees with npm lock")
            part.replace(target)
            return
        except (URLError, TimeoutError, ConnectionError) as error:
            if attempt == 2 or (isinstance(error, HTTPError) and error.code not in (408, 429, 500, 502, 503, 504)):
                raise
            time.sleep(2**attempt)
        finally:
            if part:
                part.unlink(missing_ok=True)


def tarball(dep, cache, package):
    check_source(dep, package)
    algorithm, digest = dep["integrity"].split("-", 1)
    expected = base64.b64decode(digest, validate=True)
    check(algorithm == "sha512" and len(expected) == 64, "Require a SHA-512 lock")
    url = dep["resolved"]
    check(re.fullmatch(r"https://registry\.npmjs\.org/[@A-Za-z0-9._/-]+\.tgz", url), url)
    target = cache / (expected.hex() + ".tgz")
    check(not target.is_symlink(), "Unexpected link in archive cache")
    if target.exists():
        check(target.is_file() and target.stat().st_size <= 128 * 1024**2, "Unsafe cached archive")
        with target.open("rb") as src:
            check(hashlib.file_digest(src, "sha512").digest() == expected, "Bad cached archive")
    else:
        fetch_archive(url, target, expected)
    return target


def inventory(folder, cache, portable):
    raw = (folder / "package-lock.json").read_bytes()
    pins = {}
    for key, dep in json.loads(raw)["packages"].items():
        if not key:
            continue
        check(key.startswith("node_modules/"), key)
        package = key[len("node_modules/"):]
        check(re.fullmatch(r"(?:@[\w.-]+/)?[\w.-]+", package) and ".." not in package, package)
        files = {}
        total = 0
        executable = "bin/node.exe" if dep.get("os") in ("win32", ["win32"]) else "bin/node"
        with tarfile.open(tarball(dep, cache, package), mode="r|gz") as archive:
            for entry in archive:
                if entry.isdir():
                    continue
                name = str(PurePosixPath(entry.name).relative_to("package"))
                check(".." not in PurePosixPath(name).parts and "\\" not in name, name)
                if portable and name not in ("package.json", executable):
                    continue
                check(name not in files and entry.isfile(), name)
                total += entry.size
                check(0 <= entry.size and total <= 256 * 1024**2, "Package too large")
                with archive.extractfile(entry) as src:
                    if name == "package.json":
                        check(entry.size <= 1024**2, "Manifest too large")
                        data = src.read()
                        manifest = json.loads(data)
                        check(manifest["name"] == package and manifest["version"] == dep["version"],
                              "Wrong package identity for " + package)
                        files[name] = hashlib.sha256(data).hexdigest()
                    else:
                        files[name] = hashlib.file_digest(src, "sha256").hexdigest()
        check("package.json" in files and (not portable or executable in files), package)
        tree = "".join(f"{files[name]}  {name}\n" for name in sorted(files))
        pins[package] = {"files": len(files), "size": total, "sha256": hashlib.sha256(tree.encode("utf-8")).hexdigest()}
    return {"manifest": hashlib.sha256((folder / "package.json").read_bytes()).hexdigest(),
            "lock": hashlib.sha256(raw).hexdigest(), "packages": pins}


def generate(cache):
    root = Path(__file__).resolve().parent / "update"
    data = {"runtime": inventory(root.parent / "agents-sdk", cache, False),
            "libraries": inventory(root, cache, False),
            "node": inventory(root / "portable-node", cache, True)}
    print(json.dumps(data, indent=2, sort_keys=True))


if __name__ == "__main__":
    if len(sys.argv) == 1:
        with tempfile.TemporaryDirectory() as work:
            generate(Path(work))
    elif len(sys.argv) == 2:
        generate(Path(sys.argv[1]).resolve(strict=True))
    else:
        sys.exit("Supply zero arguments or an existing archive cache directory.")
