"""Exercise checkout, archive and dirty-copy identity without network access."""
import hashlib
import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TOOL_DIR = "scripts"
PROJECT = "Legatus"
META = "scripts/RELEASE.json"
PACKAGES = ["scripts/agents-sdk/package.json"]
LOCK = "scripts/agents-sdk/package-lock.json"


class ReleaseTests(unittest.TestCase):
    def test_publisher_requires_a_successful_tag_run_and_its_archive_receipt(self):
        spec = importlib.util.spec_from_file_location("publisher", ROOT / ".github/scripts/publish-release.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        tag, sha, run_id = "v1.2.3", "a" * 40, "123"
        repo = {"full_name": "Draciste/" + PROJECT}
        run = dict(workflow_id=42, head_sha=sha, head_branch=tag, event="push", repository=repo,
                   head_repository=repo, status="completed", conclusion="success", run_attempt=1)
        routes = {"commits/" + tag: {"sha": sha}, "actions/workflows/portability.yml": {"id": 42},
                  "actions/runs/123": run, "actions/runs/123/jobs?per_page=100": {"jobs": []}}
        with patch.object(mod, "api", side_effect=routes.__getitem__), patch.object(mod, "gh") as cli:
            for key, wrong in [("head_branch", "main"), ("workflow_id", 43), ("head_sha", "b" * 40),
                               ("event", "pull_request"), ("conclusion", "failure")]:
                with self.subTest(key=key), patch.dict(run, {key: wrong}), self.assertRaises(ValueError):
                    mod.publish_tested_run(tag, run_id)
            with self.assertRaises(ValueError):
                mod.publish_tested_run(tag, run_id)
            cli.assert_not_called()

    def test_archive_uses_committed_bytes_and_detects_modified_install(self):
        def run(*args, cwd, ok=True):
            proc = subprocess.run(args, cwd=cwd, capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(proc.returncode == 0, ok, (proc.stdout, proc.stderr))
            return proc.stdout
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            root = base / "source with spaces"
            root.mkdir()
            tracked = [META, LOCK, *PACKAGES, ".gitattributes", "RELEASE-REVISION",
                       TOOL_DIR + "/release-status.mjs", TOOL_DIR + "/build-release.py"]
            for item in tracked:
                target = root / item
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / item, target)
            # The outer CI job may itself be running from an expanded Git archive.
            (root / "RELEASE-REVISION").write_bytes(b"$Format:%H$\n")
            run("git", "init", "-q", cwd=root)
            run("git", "add", ".", cwd=root)
            run("git", "-c", "user.name=Release Test", "-c", "user.email=release@example.invalid",
                "-c", "commit.gpgsign=false", "commit", "-qm", "fixture", cwd=root)
            version = json.loads((root / META).read_bytes())["version"]
            tag = "v" + version
            run("git", "-c", "tag.gpgsign=false", "tag", tag, cwd=root)
            status = ["node", TOOL_DIR + "/release-status.mjs", "--verify-files"]
            self.assertEqual(json.loads(run(*status, cwd=root))["source"]["verification"]["state"], "match")
            (root / "private-local.txt").write_text("not shipped", encoding="utf-8")
            self.assertTrue(json.loads(run(*status, cwd=root, ok=False))["source"]["dirty"])
            build = [sys.executable, TOOL_DIR + "/build-release.py"]
            run(*build, str(base / "bad"), "--tag", tag + ".9", cwd=root, ok=False)
            run(*build, str(base / "bundle"), "--tag", tag, cwd=root)
            output = root / "detached-install"
            stem = PROJECT + "-" + tag
            with zipfile.ZipFile(base / "bundle" / (stem + ".zip")) as archive:
                self.assertNotIn("private-local.txt", archive.namelist())
                archive.extractall(output)
            manifest = (base / "bundle" / (stem + ".manifest.json")).read_bytes()
            self.assertEqual((output / "RELEASE-BUILD.json").read_bytes(), manifest)
            identity = json.loads(run(*status, cwd=output))["source"]
            self.assertEqual(identity["kind"], "release-archive")
            self.assertEqual(identity["manifestDigest"], "sha256:" + hashlib.sha256(manifest).hexdigest())
            self.assertEqual(identity["verification"]["state"], "match")
            (output / ".gitattributes").write_bytes(b"modified")
            self.assertEqual(json.loads(run(*status, cwd=output, ok=False))["source"]["verification"]["changed"], [".gitattributes"])
            (output / "RELEASE-BUILD.json").unlink()
            unknown_inventory = json.loads(run(*status, cwd=output, ok=False))["source"]
            self.assertEqual(unknown_inventory["kind"], "source-archive")
            self.assertEqual(unknown_inventory["commit"], identity["commit"])


if __name__ == "__main__":
    unittest.main()
