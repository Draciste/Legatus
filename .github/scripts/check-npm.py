"""Verify the additional npm line in a disposable tree, without replacing the host installation."""
import argparse
import json
from pathlib import Path
import runpy
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
TRIAL = json.loads((Path(__file__).with_name("npm-trial.json")).read_bytes())


def check(folder, cache):
    harness = runpy.run_path(str(SCRIPTS / "verifier-inventory.py"))
    require = harness["check"]
    source = harness["tarball"](TRIAL, cache, "npm")
    with tarfile.open(source, mode="r:gz") as tgz:
        tgz.extractall(folder, filter="data")
    data = json.loads((folder / "package/package.json").read_bytes())
    require(data["name"] == "npm" and data["version"] == TRIAL["version"] and
            data["engines"]["node"] == TRIAL["engine"], "Unexpected npm test package")
    npm = ["node", folder / "package/bin/npm-cli.js"]
    require(subprocess.check_output([*npm, "--version"], cwd=folder).decode().strip() == TRIAL["version"],
            "Unexpected npm CLI")
    components = runpy.run_path(str(Path(__file__).with_name("components.py")))
    version = json.loads((SCRIPTS / "RELEASE.json").read_bytes())["version"]
    for root in components["ROOTS"]:
        original = tuple((ROOT / root / key).read_bytes() for key in ["package.json", "package-lock.json"])
        docs, meta = components["derived"](*original, version)
        pins = components["expected"](original[1])
        graph = components["release_graph"](original[1], meta)
        for fmt, raw in components["npm_scratch"](meta, docs, npm).items():
            components["verify_bom"](raw, fmt, pins, meta)
            components["verify_graph"](json.loads(raw), fmt, graph)
        stage = folder / root
        stage.mkdir(parents=True)
        for key, body in zip(["package.json", "package-lock.json"], original):
            (stage / key).write_bytes(body)
        subprocess.run([*npm, "ci", "--registry=https://registry.npmjs.org/", "--ignore-scripts", "--no-audit",
                        "--no-fund", "--prefer-offline", "--include=optional"], check=True, cwd=stage, timeout=600)
        require(tuple((stage / k).read_bytes() for k in ["package.json", "package-lock.json"]) == original,
                "Modified release inputs")
        count = 0
        for location, item in json.loads(original[1])["packages"].items():
            if not location:
                continue
            actual = stage / location / "package.json"
            if not actual.exists() and item.get("optional"):
                continue
            pkg = json.loads(actual.read_bytes())
            require((pkg["name"], pkg["version"]) ==
                    (location.split("node_modules/")[-1], item["version"]), "Wrong npm selection")
            count += 1
        require(count == (1 if root.endswith("/portable-node") else len(json.loads(original[1])["packages"]) - 1),
                "Incomplete npm installation")
        print(root, count, TRIAL["version"], flush=True)
    for action in ["doctor", "qualify"]:
        result = json.loads(subprocess.check_output(
            ["node", SCRIPTS / "openai-agents.mjs", folder / "scripts/agents-sdk"],
            input=json.dumps({"action": action}).encode(), cwd=folder, timeout=150))
        require(result["version"] == version and result["tokenizerBackup"]["knownAnswers"] == "passed" and
                Path(result["loaded"]["root"]).resolve() == (folder / "scripts/agents-sdk").resolve() and
                (result["ready"] is True if action == "doctor" else result["networkUsed"] is False
                 and result["syntheticRequests"] == 11), "Wrong trial qualification")
        print(action, result["loaded"]["lockSha256"], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="legatus-npm-") as work:
        check(Path(work), args.cache or Path(work))
