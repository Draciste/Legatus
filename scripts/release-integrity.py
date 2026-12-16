"""Read the index or a commit without checkout, archive or replacement filters."""
import hashlib
import io
import json
from pathlib import Path
import stat
import subprocess
import sys
import unicodedata


def git(root, *args, data=None):
    return subprocess.check_output(
        ["git", "--no-replace-objects", "--no-optional-locks", "-C", str(root), *args],
        input=data)


def entries(data):
    for line in data.split(b"\0"):
        if line:
            header, name = line.split(b"\t", 1)
            yield name.decode("utf-8"), header.split()


def blobs(root, records):
    # Bound memory by batching object names. --batch preserves all blob bytes.
    for offset in range(0, len(records), 64):
        group = records[offset:offset+64]
        ids = b"".join(oid + b"\n" for _, oid in group)
        stream = io.BytesIO(git(root, "cat-file", "--batch", data=ids))
        for name, oid in group:
            obj, kind, size = stream.readline().split()
            if obj != oid or kind != b"blob" or not size.isdigit():
                raise ValueError(f"Unexpected Git object for {name}")
            content = stream.read(int(size))
            if len(content) != int(size) or stream.read(1) != b"\n":
                raise ValueError(f"Incomplete Git object for {name}")
            yield name, content
        if stream.read():
            raise ValueError("Unexpected data after Git object batch")


def check_checkout(root):
    """Report differences against the index, including Git-clean conversions."""
    if Path(git(root, "rev-parse", "--show-toplevel").decode().strip()).resolve() != root:
        raise ValueError("Run from the project's own Git checkout")
    files = []
    issues = {}
    for name, (mode, oid, stage) in entries(git(root, "ls-files", "-s", "-z")):
        if stage != b"0" or mode not in (b"100644", b"100755"):
            issues[name] = "unmerged or non-regular"
        else:
            files.append((name, oid))
    if not files:
        raise ValueError("No tracked files in the release checkout")
    # A byte-oriented fixture can legitimately contain literal CRLF.
    binary = {name for name, flags in entries(git(root, "ls-files", "--eol", "-z"))
              if b"attr/-text" in flags or b"i/-text" in flags}
    for name, expected in blobs(root, files):
        path = root / name
        if not path.is_file() or path.is_symlink() or path.resolve() != path:
            issues[name] = "absent or indirect"
            continue
        actual = path.read_bytes()
        if actual == expected:
            if name not in binary and b"\r" in actual:
                issues[name] = "CR in indexed text"
            continue
        if (name not in binary and b"\0" not in actual and b"\r" not in expected and
                actual.replace(b"\r\n", b"\n") == expected):
            issues[name] = "mixed LF/CRLF" if b"\n" in actual.replace(b"\r\n", b"") else "CRLF"
        else:
            issues[name] = "different bytes"
    return {"tracked": len(files), "differences": issues}


def verify_tree(root, commit, bundle, receipt=None):
    """Require the actual ZIP members to represent the specified Git tree."""
    expected = []
    paths = set()
    for name, (mode, kind, oid) in entries(git(root, "ls-tree", "-rz", "--full-tree", commit)):
        key = unicodedata.normalize("NFC", name).casefold()
        if (key in paths or key == "release-build.json" or "\\" in name or ":" in name or
                any(p in {"", ".", "..", ".git"} for p in key.split("/")) or
                kind != b"blob" or mode not in (b"100644", b"100755")):
            raise ValueError(f"Non-portable release path or mode: {name}")
        paths.add(key)
        expected.append((name, oid))
    directories = {name[:i+1] for name, _ in expected
                   for i, char in enumerate(name) if char == "/"}
    members = {}
    for entry in bundle.infolist():
        if entry.is_dir():
            if entry.filename not in directories or entry.file_size:
                raise ValueError(f"Unexpected ZIP directory: {entry.filename}")
            directories.remove(entry.filename)
            continue
        mode = stat.S_IFMT(entry.external_attr >> 16)
        if entry.filename in members or mode not in (0, stat.S_IFREG):
            raise ValueError(f"Duplicate or non-regular ZIP member: {entry.filename}")
        members[entry.filename] = entry
    paths = {name for name, _ in expected}
    if "RELEASE-REVISION" not in paths:
        raise ValueError("Missing committed release revision")
    if receipt is not None:
        paths.add("RELEASE-BUILD.json")
    if paths != members.keys():
        raise ValueError(f"ZIP paths differ from commit: {sorted(paths ^ members.keys())}")
    inventory = {}
    for name, data in blobs(root, expected):
        if name == "RELEASE-REVISION":
            if data != b"$Format:%H$\n":
                raise ValueError("Invalid committed release revision template")
            data = commit.encode("ascii") + b"\n"
        member = members[name]
        if member.file_size != len(data) or bundle.read(member) != data:
            raise ValueError(f"ZIP bytes differ from commit: {name}. Check git attributes and filters.")
        inventory[name] = hashlib.sha256(data).hexdigest()
    if receipt is not None:
        if receipt.get("files") != inventory or receipt.get("schema") != 1 or receipt.get("commit") != commit:
            raise ValueError("Release inventory differs from the committed files")
        encoded = (json.dumps(receipt, sort_keys=True, indent=2) + "\n").encode()
        if bundle.read("RELEASE-BUILD.json") != encoded:
            raise ValueError("Invalid embedded release inventory")
    return inventory


if __name__ == "__main__":
    report = check_checkout(Path(__file__).resolve().parents[1])
    print(json.dumps(report, indent=2, sort_keys=True))
    sys.exit(1 if report["differences"] else 0)
