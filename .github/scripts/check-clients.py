"""Install official test clients outside the product and check every expected case."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
CLIENTS = SCRIPTS / "mcp-clients"
RELEASE = json.loads((SCRIPTS / "RELEASE.json").read_bytes())["version"]
READ = ["find_action", "plan_work", "review_funding", "update_status"]
TOOLS = [READ, READ + ["list_jobs"], READ + ["list_jobs", "list_results", "read_result"]]


def require(ok, label):
    if not ok:
        raise ValueError(label)


def verify_mcp(rows, python):
    expected = [(2, "legacy"), (2, "auto"), (2, "2026-07-28")] if python else [
        (1, "default"), (2, "default"), (2, "legacy"), (2, "auto"), (2, "pin")]
    profiles = {(profile, sdk, mode) for profile in range(3) for sdk, mode in expected}
    for row in rows:
        mode = row["mode"]
        profile = row["profile"]
        key = (profile, 2 if python else row["clientSDK"], mode)
        require(key in profiles, "Unexpected or repeated MCP case")
        profiles.remove(key)
        protocol = "2025-11-25" if mode in ("legacy", "default") else "2026-07-28"
        require(row["protocol" if python else "version"] == protocol and
                row["version" if python else "release"] == RELEASE and
                sorted(row["tools"]) == sorted(TOOLS[profile]), f"Wrong MCP content for {key}")
        require(row["planning"] == ["not-supplied", "declared-forecast", "invalid_tool_input"],
                f"Wrong plan_work behavior for {key}")
        if python:
            require(row["sdk"] == (CLIENTS / "requirements.in").read_text(encoding="utf-8").strip(), "Wrong SDK")
        else:
            require({"tools/list", "tools/call", "initialize" if protocol == "2025-11-25"
                     else "server/discover"} <= set(row["covered"]), "Missing protocol method")
    require(not profiles, f"Missing MCP cases {profiles}")


def verify_tokens(data):
    pin = (CLIENTS / "tokenizer.in").read_text(encoding="utf-8").strip()
    lock = json.loads((SCRIPTS / "agents-sdk/package.json").read_bytes())
    versions = {"tiktoken": pin.split("==")[1], "gpt-tokenizer": lock["dependencies"]["gpt-tokenizer"]}
    required = {(enc, kind) for enc in ["o200k_base", "cl100k_base", "o200k_harmony"]
                for kind in ["controls", "limit", "long"]}
    samples = {
        "controls": (38, "4d5d6ca28ffd6c3b700c4624b8521960949b2d7b21ba21811bdbb287dc0a233f", 18, 21),
        "limit": (1048576, "765fab63d826aa57eba9decc24bfd7b618fca2769cd69bb2c75b35ec9b799087", 381299, 381299),
        "long": (2232000, "98f519c55a96b8532d4daa205ed23b7bd2fdf2297676132a202c13372e768289", 888000, 1032000),
    }
    expected = sorted([enc, case, engine] for enc, case in required for engine in versions)
    require(sorted(data["selections"]) == expected and data["transitions"] == len(expected) + 2,
            "Incomplete route selections")
    healthy = dict.fromkeys(("cl100k_base", "o200k_base", "o200k_harmony"), "verified-sample")
    changed = {"cl100k_base": "verified-sample", "o200k_base": "tokenizer-cache-corrupt",
               "o200k_harmony": "tokenizer-cache-corrupt"}
    require(data["tableChecks"] == {"damaged": changed, "restored": healthy}, "Wrong encoding availability")
    require(data["sequencePairs"] == 831 and
            data["sequencesSHA256"] == "20b958ee8af74d1082e501f0bae7236abc2f76bd5f6bbb2bd3379d7e3e52db64",
            "Wrong ordinary token ID sequences")
    results = {}
    for item in data["measurements"]:
        pair = results.setdefault((item["encoding"], item["case"]), {})
        engine = item["engine"]
        require(engine not in pair and item["version"] == versions[engine], "Wrong or repeated tokenizer")
        require(type(item["ms"]) is int and item["ms"] >= 0 and
                type(item["peakKiB"]) is int and item["peakKiB"] > 0, "Missing worker measurements")
        pair[engine] = (item["bytes"], item["sha256"], item["tokens"])
    require(set(results) == required, "Incomplete tokenizer run")
    for key, pair in results.items():
        size, digest, base, cl = samples[key[1]]
        require(pair["tiktoken"] == pair["gpt-tokenizer"] == (size, digest, cl if key[0] == "cl100k_base" else base),
                f"Mismatched counts or input bytes for {key}")
    require(results["o200k_base", "long"]["tiktoken"][2] == 888000, "Long count mismatch")


def isolated(root, name):
    venv = root / name
    subprocess.run([sys.executable, "-IB", "-m", "venv", venv], timeout=180, check=True)
    python = venv / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    common = [python, "-IBX", "utf8", "-m", "pip", "--isolated", "--disable-pip-version-check"]
    subprocess.run([*common, "install", "--no-input", "--require-hashes", "--only-binary=:all:",
                    "-r", CLIENTS / (name + ".txt")], check=True, timeout=600)
    subprocess.run([*common, "check"], check=True, timeout=60)
    return [python, "-IBX", "utf8"]


def check(directory, js_only, cache):
    direct = ["package.json", "package-lock.json", "check.mjs"]
    for file in direct:
        shutil.copyfile(CLIENTS / file, directory / file)
    subprocess.run(["node", "--input-type=module", "-e",
                    "import {ci} from './scripts/update/process.mjs'; await ci(process.argv[1],{optional:true});",
                    directory], cwd=ROOT, timeout=660, check=True)
    for file in direct:
        require((directory / file).read_bytes() == (CLIENTS / file).read_bytes(), "Client inputs changed")

    def exercise(args, python):
        raw = subprocess.check_output(args, cwd=directory, timeout=300)
        rows = [json.loads(row) for row in raw.splitlines()]
        verify_mcp(rows, python)
        print(json.dumps(rows), flush=True)

    exercise(["node", directory / "check.mjs", ROOT], False)
    if js_only:
        return
    exercise([*isolated(directory, "requirements"), CLIENTS / "check.py", ROOT], True)
    source = ["--cache", cache] if cache else ["--fetch"]
    data = json.loads(subprocess.check_output([*isolated(directory, "tokenizer"), CLIENTS / "tokenizers.py", *source],
                                             cwd=directory, timeout=480))
    verify_tokens(data)
    print(json.dumps(data), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--js-only", action="store_true")
    parser.add_argument("--cache", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="legatus-clients-") as work:
        check(Path(work), args.js_only, args.cache.resolve() if args.cache else None)
