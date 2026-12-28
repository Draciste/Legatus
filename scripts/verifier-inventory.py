"""Reproduce the verifier's installed-file pins from the two reviewed npm locks.

Run only when maintaining the locks. The installer uses the shipped inventory
offline. No archive is extracted or executed here. The optional directory holds
verified tarballs named by their complete SHA-512 hex digest.
"""
import base64
import hashlib
import json
import re
import sys
import tarfile
import tempfile
from pathlib import Path, PurePosixPath
from urllib.request import urlopen


def check(ok, what):
    if not ok:
        raise ValueError(what)


def tarball(dep, cache):
    algorithm, digest = dep["integrity"].split("-", 1)
    expected = base64.b64decode(digest, validate=True)
    check(algorithm == "sha512" and len(expected) == 64, "Require a SHA-512 lock")
    url = dep["resolved"]
    check(re.fullmatch(r"https://registry\.npmjs\.org/[@A-Za-z0-9._/-]+\.tgz", url), url)
    target = cache / (expected.hex() + ".tgz")
    if target.exists():
        with target.open("rb") as src:
            check(hashlib.file_digest(src, "sha512").digest() == expected, "Bad cached archive")
    else:
        with urlopen(url, timeout=90) as src, tempfile.NamedTemporaryFile(dir=cache, delete=False) as out:
            check(src.url == url and src.status == 200, "Unexpected response")
            h = hashlib.sha512()
            for chunk in iter(lambda: src.read(1048576), b""):
                check(out.tell() + len(chunk) <= 128 * 1024**2, "Archive too large")
                out.write(chunk)
                h.update(chunk)
        check(h.digest() == expected, "Archive disagrees with npm lock")
        Path(out.name).replace(target)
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
        executable = "bin/node.exe" if dep.get("os") == "win32" else "bin/node"
        with tarfile.open(tarball(dep, cache), mode="r|gz") as archive:
            for entry in archive:
                if entry.isdir():
                    continue
                name = str(PurePosixPath(entry.name).relative_to("package"))
                check(".." not in PurePosixPath(name).parts and "\\" not in name, name)
                if portable and name not in ("package.json", executable):
                    continue
                check(name not in files and entry.isfile(), name)
                total += entry.size
                with archive.extractfile(entry) as src:
                    files[name] = hashlib.file_digest(src, "sha256").hexdigest()
        check("package.json" in files and (not portable or executable in files), package)
        tree = "".join(f"{files[name]}  {name}\n" for name in sorted(files))
        pins[package] = {"files": len(files), "size": total, "sha256": hashlib.sha256(tree.encode("utf-8")).hexdigest()}
    return {"manifest": hashlib.sha256((folder / "package.json").read_bytes()).hexdigest(),
            "lock": hashlib.sha256(raw).hexdigest(), "packages": pins}


def generate(cache):
    root = Path(__file__).resolve().parent / "update"
    data = {"libraries": inventory(root, cache, False),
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
