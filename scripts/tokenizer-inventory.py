"""Pin the code and BPE data used by the local fallback, from a locked archive.

Run with an optional cache of SHA-512 tarballs. Redirect stdout as UTF-8 LF
to scripts/tokenizer-files.json only after review. No package code is executed.
"""
from pathlib import Path, PurePosixPath
import hashlib
import json
import runpy
import sys
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
ENCODINGS = ("cl100k_base", "o200k_base", "o200k_harmony")


def generate(cache):
    sdk = HERE / "agents-sdk"
    name = "gpt-tokenizer"
    packages = json.loads((sdk / "package-lock.json").read_bytes())["packages"]
    dep = packages["node_modules/" + name]
    archive = runpy.run_path(HERE / "verifier-inventory.py")
    check = archive["check"]
    check(packages[""]["dependencies"][name] == dep["version"] ==
          json.loads((sdk / "package.json").read_bytes())["dependencies"][name], "Tokenizer pin mismatch")
    files = {}
    with tarfile.open(archive["tarball"](dep, cache, name), mode="r|gz") as tgz:
        for item in tgz:
            path = PurePosixPath(item.name).relative_to("package")
            rel = path.as_posix()
            check(".." not in path.parts and "\\" not in rel, rel)
            if item.isdir() or not (rel in ("package.json", "cjs/package.json") or
                    rel.startswith("cjs/") and rel.endswith(".js") and
                    not rel.startswith(("cjs/model/", "cjs/fixtures/"))):
                continue
            check(item.isfile() and rel not in files and item.size <= 16 * 1024**2, rel)
            with tgz.extractfile(item) as src:
                data = src.read()
            if rel == "package.json":
                manifest = json.loads(data)
                check(manifest["name"] == name and manifest["version"] == dep["version"], "Wrong tokenizer")
            files[rel] = {"size": item.size, "sha256": hashlib.sha256(data).hexdigest()}
    for key in ["package.json", "cjs/package.json", "cjs/bpeRanks/cl100k_base.js", "cjs/bpeRanks/o200k_base.js",
                *("cjs/encoding/" + enc + ".js" for enc in ENCODINGS)]:
        check(key in files, key)
    print(json.dumps({"name": name, "version": dep["version"], "integrity": dep["integrity"],
                      "files": files}, sort_keys=True, indent=2))


if __name__ == "__main__":
    if len(sys.argv) == 1:
        with tempfile.TemporaryDirectory() as work:
            generate(Path(work))
    elif len(sys.argv) == 2:
        generate(Path(sys.argv[1]).resolve(strict=True))
    else:
        sys.exit("Supply zero arguments or an existing archive cache directory.")
