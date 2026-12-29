"""Reproduce the two npm inventories and the IANA table before building."""
import argparse
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"


def check(directory, wheel):
    python = [sys.executable, "-IBX", "utf8"]
    for script, target in [("verifier", "update/verifier-files.json"), ("tokenizer", "tokenizer-files.json")]:
        result = subprocess.check_output([*python, SCRIPTS / (script + "-inventory.py"), directory],
                                         timeout=900).replace(b"\r\n", b"\n")
        if result != (SCRIPTS / target).read_bytes():
            raise ValueError(f"{target} does not match the reviewed npm archives")
        print(target, hashlib.sha256(result).hexdigest())
    subprocess.run([*python, SCRIPTS / "zone-data.py", *(["--wheel", wheel] if wheel else ["--fetch"])],
                   check=True, timeout=300)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--wheel", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as work:
        check(args.cache or Path(work), args.wheel)
