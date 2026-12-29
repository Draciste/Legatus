"""Exercise checkout, archive and dirty-copy identity without network access."""
import hashlib
import importlib.machinery
import importlib.util
import json
import os
import py_compile
import runpy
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


class SourceOnlyLoader(importlib.machinery.SourceFileLoader):
    """Test the current file even when an older cache has its size and timestamp."""

    def get_code(self, fullname):
        return self.source_to_code(self.get_data(self.path), self.path)


def load_publisher(path=ROOT / ".github/scripts/publish-release.py"):
    loader = SourceOnlyLoader("publisher", str(path))
    spec = importlib.util.spec_from_file_location(loader.name, path, loader=loader)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class PublisherTests(unittest.TestCase):
    def setUp(self):
        self.mod = load_publisher()
        self.tag, self.sha, self.run_id = "v1.2.3", "a" * 40, "123"
        self.repo = "Draciste/" + PROJECT
        self.run = dict(workflow_id=42, head_sha=self.sha, head_branch=self.tag, event="push",
                        repository={"full_name": self.repo}, head_repository={"full_name": self.repo},
                        status="completed", conclusion="success", run_attempt=2)
        route = "actions/runs/" + self.run_id
        def job(job_id, name, steps):
            return dict(id=job_id, name=name, status="completed", conclusion="success",
                        head_sha=self.sha, run_id=int(self.run_id),
                        steps=[dict(name=step, status="completed", conclusion="success") for step in steps])

        self.job = job(20, "Release archive verified", ("Verify the tested release digests",
                       "Attest the tested release assets", "Record the archive accepted by every test job"))
        steps = ("Extract the exact release archive", "Test release identity and changed files",
              "Check release version", "Install and qualify the pinned Node runtime", "Test Node and MCP", "Test PowerShell compatibility and recovery",
                 "Inspect the received components against the bundle", "Recover the private verifier before installing the SDK",
                 "Test PowerShell fallback discovery and delegation")
        clients = ("Test isolated JS and Python clients and both tokenizers",)
        native = ("Extract matching native test source", "Run native recovery and tokenizer and both MCP clients")
        required = [
            ("test (ubuntu-24.04, x64)", steps),
            ("test (macos-26, arm64)", steps),
            ("test (windows-2025, x64)", steps),
            ("test (ubuntu-24.04, x64, LTS)", steps + clients),
            ("test (ubuntu-24.04, x64, Node 24)", steps + ("Test additional npm and lock compatibility",)),
            ("test (macos-26, arm64, Node 26)", steps + clients),
            ("test (windows-2025, x64, Node 26)", steps + clients),
            ("native (ubuntu-24.04-arm, arm64)", native),
            ("native (windows-11-arm, arm64)", native),
            ("native (macos-26-intel, x64)", native),
            ("bundle", ("Reproduce reviewed npm and IANA inputs", "Package the committed tree once")),
        ]
        self.platform_jobs = [job(index, name, ("Verify the installed archive inventory", *steps) if name.startswith("test (") else steps)
                              for index, (name, steps) in enumerate(required, 1)]
        self.jobs = {1: self.platform_jobs, 2: [self.job]}
        routes = {"commits/" + self.tag: {"sha": self.sha}, "actions/workflows/portability.yml": {"id": 42},
                  route: self.run}
        self.extra_responses = {}

        def fake_api(endpoint):
            if endpoint in self.extra_responses:
                return self.extra_responses[endpoint]
            for attempt, jobs in self.jobs.items():
                if endpoint == f"{route}/attempts/{attempt}/jobs?per_page=100":
                    return {"jobs": jobs, "total_count": len(jobs)}
            return routes[endpoint]

        self.enter_mock("api", side_effect=fake_api)
        self.archive_name = PROJECT + "-" + self.tag + ".zip"
        stem = PROJECT + "-" + self.tag
        self.assets = {self.archive_name: b"tested source fixture", stem + ".manifest.json": b"manifest",
                       stem + ".sbom.zip": b"checked components", "SHA256SUMS": b"sums"}
        self.invocation = f"https://github.com/{self.repo}/actions/runs/{self.run_id}/attempts/2"
        self.signer = self.repo + "/.github/workflows/portability.yml"
        self.subject = [{"name": k, "digest": {"sha256": hashlib.sha256(v).hexdigest()}}
                        for k, v in self.assets.items() if k != "SHA256SUMS"]
        self.bundle = "release-" + self.sha + "-1"
        self.proof = {"GITHUB_SHA": self.sha, "GITHUB_RUN_ID": self.run_id, "BUNDLE": self.bundle,
                      "SBOM_DIGEST": hashlib.sha256(self.assets[stem + ".sbom.zip"]).hexdigest(),
                      "DIGEST": hashlib.sha256(self.assets[self.archive_name]).hexdigest()}
        self.cli = self.enter_mock("gh", side_effect=self.fake_gh)
        self.publish = self.enter_mock("publish")

    def enter_mock(self, name, **kwargs):
        patcher = patch.object(self.mod, name, **kwargs)
        self.addCleanup(patcher.stop)
        return patcher.start()

    def fake_gh(self, *args):
        if args[:2] == ("run", "watch"):
            self.assertEqual(args, ("run", "watch", self.run_id, "--repo", self.repo,
                                    "--exit-status", "--interval", "20"))
            self.run["status"] = "completed"
            return
        if args[:2] == ("attestation", "verify"):
            self.assertEqual(Path(args[2]).name, self.archive_name)
            self.assertEqual(args[3:], ("--repo", self.repo, "--source-digest", self.sha,
                             "--source-ref", "refs/tags/" + self.tag, "--signer-workflow", self.signer,
                             "--deny-self-hosted-runners", "--format", "json"))
            details = {"builder": {"id": "https://github.com/" + self.signer + "@refs/tags/" + self.tag},
                       "metadata": {"invocationId": self.invocation}}
            return json.dumps([{"verificationResult": {"statement": {
                "predicateType": "https://slsa.dev/provenance/v1", "predicate": {"runDetails": details},
                "subject": self.subject}}}])
        self.assertEqual(args[:6], ("run", "download", self.run_id, "-R", self.repo, "--name"))
        name, flag, destination = args[6:]
        self.assertEqual(flag, "--dir")
        folder = Path(destination)
        if name == "release-proof-2":
            (folder / "proof.json").write_text(json.dumps(self.proof), encoding="utf-8")
        else:
            self.assertEqual(name, self.bundle)
            folder.mkdir()
            for filename, data in self.assets.items():
                (folder / filename).write_bytes(data)

    def invoke(self):
        self.mod.publish_tested_run(self.tag, self.run_id)

    def test_publisher_accepts_tested_archive_and_manual_tag_rerun(self):
        for event, status in [("push", "completed"), ("workflow_dispatch", "in_progress")]:
            with self.subTest(event=event), patch.dict(self.run, event=event, status=status):
                self.cli.reset_mock()
                self.publish.reset_mock()
                self.invoke()
                self.publish.assert_called_once()
                folder, tag, sha = self.publish.call_args.args
                self.assertEqual((folder.name, tag, sha), ("assets", self.tag, self.sha))
                operations = [call.args[:2] for call in self.cli.call_args_list]
                self.assertEqual(operations, ([("run", "watch")] if status == "in_progress" else []) +
                                 [("run", "download"), ("run", "download"), ("attestation", "verify")])

    def test_publisher_requires_matching_run_identity_before_download(self):
        other = {"full_name": "example/other"}
        for field, value in [("head_branch", "main"), ("workflow_id", 43), ("head_sha", "b" * 40),
                             ("event", "pull_request"), ("repository", other), ("head_repository", other)]:
            with self.subTest(field=field), patch.dict(self.run, {field: value}):
                self.cli.reset_mock()
                self.publish.reset_mock()
                with self.assertRaisesRegex(ValueError, "exact release tag"):
                    self.invoke()
                self.cli.assert_not_called()
                self.publish.assert_not_called()

    def test_publisher_requires_a_successful_run_and_verification_job(self):
        for obj, change in [(self.run, {"conclusion": "failure"}), (self.job, {"conclusion": "skipped"}),
                            (self.job, {"name": "another job"})]:
            with self.subTest(change=change), patch.dict(obj, change):
                self.cli.reset_mock()
                self.publish.reset_mock()
                with self.assertRaisesRegex(ValueError, "passed the platform matrix"):
                    self.invoke()
                self.cli.assert_not_called()
                self.publish.assert_not_called()

    def test_publisher_requires_successful_platform_steps_from_the_selected_bundle(self):
        windows = self.platform_jobs[2]
        for scenarios, replacement, expected in (
            ({1: [], 2: [self.job]}, {}, "missing"),
            ({2: [self.job, dict(windows, id=22, conclusion="skipped")]}, {}, "windows"),
            ({2: [self.job, dict(windows, id=22, steps=windows["steps"][:-1])]}, {}, "windows"),
            ({2: [self.job, dict(windows, id=22, head_sha="b" * 40)]}, {}, "windows"),
            ({}, {"BUNDLE": f"release-{self.sha}-2"}, "missing"),
            ({}, {"BUNDLE": f"release-{self.sha}-3"}, "receipt"),
        ):
            with self.subTest(expected=expected), patch.dict(self.jobs, scenarios), patch.dict(self.proof, replacement):
                with self.assertRaisesRegex(ValueError, expected):
                    self.invoke()
                self.publish.assert_not_called()

    def test_every_platform_phase_is_unique_complete_and_required(self):
        windows = self.platform_jobs[2]
        steps = windows["steps"]
        self.assertEqual(len(steps), 10)
        for i, step in enumerate(steps):
            for replacement in ([], [step, step], [dict(step, conclusion="skipped")],
                                [dict(step, conclusion="failure")], [dict(step, status="in_progress")]):
                broken = dict(windows, steps=steps[:i] + replacement + steps[i+1:])
                with self.subTest(step=step["name"], variant=replacement), self.assertRaisesRegex(ValueError, "windows"):
                    self.mod.require_job([broken], windows["name"], self.mod.FULL_SUITE, self.sha, self.run_id)

    def test_publisher_reads_later_platform_job_pages_and_rejects_an_incomplete_inventory(self):
        endpoint = f"actions/runs/{self.run_id}/attempts/1/jobs?per_page=100"
        first = [{"id": number, "name": f"other {number}"} for number in range(1000, 1100)]
        self.extra_responses[endpoint] = {"total_count": 111, "jobs": first}
        self.extra_responses[endpoint + "&page=2"] = {"total_count": 111, "jobs": self.platform_jobs}
        self.invoke()
        self.publish.assert_called_once()
        self.publish.reset_mock()
        self.extra_responses[endpoint + "&page=2"]["jobs"] = self.platform_jobs[:-1]
        with self.assertRaisesRegex(ValueError, "Incomplete or ambiguous"):
            self.invoke()
        self.publish.assert_not_called()

    def test_publisher_binds_the_receipt_and_downloaded_bytes_before_handoff(self):
        for field, value, message in [("GITHUB_SHA", "b" * 40, "receipt"),
                                      ("GITHUB_RUN_ID", "124", "receipt"),
                                      ("BUNDLE", "release-" + "b" * 40 + "-1", "receipt"),
                                      ("SBOM_DIGEST", "0" * 64, "component archive used"),
                                      ("DIGEST", "0" * 64, "archive used")]:
            with self.subTest(field=field), patch.dict(self.proof, {field: value}):
                self.publish.reset_mock()
                with self.assertRaisesRegex(ValueError, message):
                    self.invoke()
                self.publish.assert_not_called()


    def test_check_new_jobs_and_provenance_by_actual_effect(self):
        for job in self.platform_jobs:
            for i, step in enumerate(job["steps"]):
                with self.subTest(job=job["name"], step=step["name"]):
                    sanitized = [dict(job, steps=job["steps"][:i] + job["steps"][i+1:]) if x is job else x
                                 for x in self.platform_jobs]
                    with patch.dict(self.jobs, {1: sanitized}), self.assertRaisesRegex(ValueError, "platform matrix"):
                        self.invoke()
        for step in self.job["steps"]:
            with patch.dict(step, conclusion="skipped"), self.assertRaisesRegex(ValueError, "platform matrix"):
                self.invoke()
        for subjects in [self.subject[:-1], [self.subject[0], self.subject[0], self.subject[2]],
                         [*self.subject, self.subject[-1]],
                         [dict(item, digest={"sha256": "b" * 64}) for item in self.subject]]:
            with patch.object(self, "subject", subjects), self.assertRaisesRegex(ValueError, "provenance"):
                self.invoke()
        with patch.object(self, "invocation", self.invocation[:-1] + "1"), self.assertRaisesRegex(ValueError, "provenance"):
            self.invoke()
        with patch.dict(self.assets, {next(k for k in self.assets if k.endswith(".json")): b"other"}), \
                self.assertRaisesRegex(ValueError, "provenance"):
            self.invoke()
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            self.mod.asset_hashes({"assets": [{"name": "a"}] * 2})
        self.publish.assert_not_called()


class OfflineTokensTests(unittest.TestCase):
    def test_bad_dictionary_stays_untouched(self):
        script = ROOT / TOOL_DIR / "offline_tokens.py"
        with tempfile.TemporaryDirectory() as temp:
            dataset = Path(temp) / "fb374d419588a4632f3f557e76b4b70aebbca790"
            for damaged in (None, b"", b"bad", b"!" * (4 * 1024**2 + 1)):
                if damaged is not None:
                    dataset.write_bytes(damaged)
                before = dataset.stat() if dataset.exists() else None
                run = subprocess.run([sys.executable, "-I", "-B", str(script), temp, "--probe"],
                                     capture_output=True, timeout=30)
                self.assertEqual(run.returncode, 1)
                self.assertEqual(run.stderr.strip(), b"tokenizer-cache-corrupt" if before else b"tokenizer-cache-missing")
                self.assertEqual(run.stdout, b"")
                if before:
                    self.assertEqual(dataset.read_bytes(), damaged)
                    self.assertEqual(dataset.stat().st_mtime_ns, before.st_mtime_ns)
                else:
                    self.assertFalse(dataset.exists())

    def test_probe_and_count_read_only_isolated_copies(self):
        import types
        script = ROOT / TOOL_DIR / "offline_tokens.py"
        loader = SourceOnlyLoader("offline_tokens", str(script))
        probe = types.ModuleType("offline_tokens")
        loader.exec_module(probe)
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "dictionary"
            source.write_bytes(b"synthetic local vocabulary")
            text = root / "Měření 東京.txt"
            text.write_text("Měření 東京½", encoding="utf-8")
            fake = types.ModuleType("tiktoken")
            fetch = types.ModuleType("tiktoken.load")
            fake.load, fake.__version__ = fetch, "trial"
            fetch.read_file = lambda _: self.fail("remote fallback")
            seen = []
            wrong_answer = False

            def encoding(name):
                self.assertIn(name, probe.TABLES)
                copy = Path(probe.os.environ["TIKTOKEN_CACHE_DIR"]) / source.name
                self.assertTrue(copy.is_file())
                self.assertFalse(copy.samefile(source))
                self.assertEqual(copy.read_bytes(), source.read_bytes())
                seen.append(copy)
                with self.assertRaisesRegex(RuntimeError, "Offline cache required"):
                    fetch.read_file("blocked")
                copy.unlink()
                def encode(value):
                    if value == "hello<|endoftext|>\uFEFF\r\n\0":
                        expected = ([15339, 27, 91, 8862, 728, 428, 91, 29, 3305, 319, 188]
                                    if name == "cl100k_base" else [24912, 27, 91, 419, 1440, 919, 91, 29, 5574, 370, 188])
                        return expected[:-1] + [189] if wrong_answer else expected
                    self.assertEqual(value, "Měření 東京½")
                    return list(value)
                return types.SimpleNamespace(encode_ordinary=encode)

            fake.get_encoding = encoding
            table = (source.name, hashlib.sha256(source.read_bytes()).hexdigest())
            vocabularies = {k: table for k in ("o200k_base", "cl100k_base", "o200k_harmony")}
            with patch.dict(sys.modules, {"tiktoken": fake, "tiktoken.load": fetch}), patch.object(probe, "os", types.SimpleNamespace(environ={})), \
                    patch.dict(probe.TABLES, vocabularies), patch("builtins.print") as show:
                probe.main([temp, "--probe"])
                show.assert_called_once_with("tiktoken trial")
                for name in vocabularies:
                    probe.main([temp, name, str(text)])
                    show.assert_called_with(len("Měření 東京½"))
                self.assertEqual(len(seen), 4)
                wrong_answer = True
                show.reset_mock()
                for name in vocabularies:
                    with self.assertRaisesRegex(SystemExit, "tokenizer-wrong-answer"):
                        probe.main([temp, name, str(text)])
                show.assert_not_called()
                self.assertEqual(len(seen), 7)
                self.assertTrue(all(not p.parent.exists() for p in seen))
                self.assertEqual(source.read_bytes(), b"synthetic local vocabulary")


class ReleaseTests(unittest.TestCase):
    def test_qualifier_reads_current_test_file_despite_matching_bytecode(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "test-release.py"
            qualifier = path.with_name("qualify-release.py")
            shutil.copyfile(ROOT / ".github/scripts/qualify-release.py", qualifier)
            for marker in ("old", "new"):
                path.write_bytes(f'raise SystemExit("{marker}")\n'.encode())
                os.utime(path, (1700000000, 1700000000))
                if marker == "old":
                    with patch.object(sys, "pycache_prefix", None):
                        py_compile.compile(str(path), doraise=True,
                            invalidation_mode=py_compile.PycInvalidationMode.TIMESTAMP)
            result = subprocess.run([sys.executable, "-I", "-B", str(qualifier)],
                                    capture_output=True, timeout=30)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stderr.strip(), b"new")

    def test_publisher_reads_current_source_despite_matching_bytecode(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "publish-release.py"
            with patch.object(sys, "pycache_prefix", None):
                stamp = 1700000000
                path.write_bytes(b"VALUE = 1\n")
                os.utime(path, (stamp, stamp))
                cache = Path(py_compile.compile(str(path), doraise=True,
                             invalidation_mode=py_compile.PycInvalidationMode.TIMESTAMP))
                before = cache.read_bytes()
                path.write_bytes(b"VALUE = 2\n")
                os.utime(path, (stamp, stamp))
                self.assertEqual(load_publisher(path).VALUE, 2)
                self.assertEqual(cache.read_bytes(), before)
                cache.unlink()
                self.assertEqual(load_publisher(path).VALUE, 2)
                self.assertFalse(cache.exists())

    def assert_published_assets_verified(self, folder, tag, sha, source_root):
        publisher = load_publisher()
        publisher.ROOT = source_root
        names = sorted(file.name for file in folder.iterdir())
        release = {"draft": False, "prerelease": False, "immutable": True, "tag_name": tag,
                   "html_url": "https://example.test/release", "assets": [
                       {"name": name, "digest": "sha256:" + hashlib.sha256((folder / name).read_bytes()).hexdigest()}
                       for name in names]}
        repo = "Draciste/" + PROJECT
        routes = {"commits/" + tag: {"sha": sha}, "immutable-releases": {"enabled": True},
                  "releases/tags/" + tag: release}
        list_command = ("api", "--paginate", "--slurp", "repos/" + repo + "/releases?per_page=100")
        verify_tag = ("release", "verify", tag, "--repo", repo)
        verify_assets = [("release", "verify-asset", tag, str(folder / name), "--repo", repo) for name in names]
        def verify_only(*args):
            if args == list_command:
                return json.dumps([[release]])
            self.assertIn(args, [verify_tag, *verify_assets])
        with patch.object(publisher, "api", side_effect=routes.__getitem__), \
                patch.object(publisher, "gh", side_effect=verify_only) as cli, patch("builtins.print"):
            publisher.publish(folder, tag, sha)
            self.assertCountEqual([call.args for call in cli.call_args_list], [list_command, verify_tag, *verify_assets])
            cli.reset_mock()
            release["assets"][0]["digest"] = "sha256:" + "0" * 64
            with self.assertRaisesRegex(ValueError, "Published asset digests differ"):
                publisher.publish(folder, tag, sha)
            cli.assert_called_once_with(*list_command)

    def test_git_clean_conversion_and_byte_controls(self):
        def run(*cmd, success=True):
            result = subprocess.run(cmd, cwd=repo, capture_output=True)
            self.assertEqual(result.returncode == 0, success, (cmd, result.stdout, result.stderr))
            return result.stdout

        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp).resolve()
            for item in [META, LOCK, *PACKAGES, TOOL_DIR + "/release-status.mjs", TOOL_DIR + "/release-integrity.py"]:
                (repo / item).parent.mkdir(exist_ok=True, parents=True)
                shutil.copyfile(ROOT / item, repo / item)
            run("git", "init", "-q")
            run("git", "config", "core.autocrlf", "true")
            run("git", "config", "core.safecrlf", "false")
            (repo / ".gitattributes").write_bytes(b"* text=auto eol=lf\n*.wire -text\n")
            (repo / "exact.wire").write_bytes(b"keep\r\n")
            (repo / "opaque.bin").write_bytes(b"\0\r\n\xff")
            name = "unicode test.txt"
            fixture = repo / name
            lf = "Příliš 🐉\nWrocław\n".encode()
            fixture.write_bytes(lf)
            run("git", "add", ".")
            run("git", "-c", "user.name=Release Test", "-c", "user.email=release@example.invalid",
                "-c", "commit.gpgsign=false", "commit", "-qm", "fixture")
            check = [sys.executable, TOOL_DIR + "/release-integrity.py"]
            status = ["node", TOOL_DIR + "/release-status.mjs", "--verify-files"]
            self.assertFalse(json.loads(run(*check))["differences"])
            self.assertEqual(json.loads(run(*status))["source"]["verification"]["state"], "match")
            for label, data in [("CRLF", lf.replace(b"\n", b"\r\n")),
                                ("mixed LF/CRLF", lf.replace(b"\n", b"\r\n", 1))]:
                with self.subTest(label=label):
                    fixture.write_bytes(data)
                    run("git", "add", "--", name)
                    self.assertFalse(run("git", "status", "--porcelain"))
                    self.assertEqual(json.loads(run(*check, success=False))["differences"], {name: label})
                    observed = json.loads(run(*status, success=False))["source"]
                    self.assertFalse(observed["dirty"])
                    self.assertEqual(observed["verification"]["lineEndings"],
                                     [{"path": name, "format": "crlf" if label == "CRLF" else "mixed"}])
            # A local rule can silently override the repository's eol=lf.
            rule = repo / ".git/info/attributes"
            rule.parent.mkdir(exist_ok=True)
            rule.write_bytes(b"*.txt text eol=crlf\n")
            fixture.write_bytes(lf.replace(b"\n", b"\r\n"))
            run("git", "add", "--", name)
            self.assertFalse(run("git", "status", "--porcelain"))
            self.assertEqual(json.loads(run(*status, success=False))["source"]["verification"]["lineEndings"],
                             [{"path": name, "format": "crlf"}])
            rule.unlink()
            for bad in (lf[:-1], b"\xef\xbb\xbf" + lf, lf.replace(b"\n", b"\r"),
                        lf.replace(b"\n", b"\r\r\n"), lf + b" ", lf + b"edit\r\n"):
                with self.subTest(data=bad):
                    fixture.write_bytes(bad)
                    self.assertEqual(json.loads(run(*check, success=False))["differences"],
                                     {name: "different bytes"})
            fixture.write_bytes(lf)
            run("git", "add", "--", name)
            self.assertFalse(json.loads(run(*check))["differences"])
            self.assertEqual(json.loads(run(*status))["source"]["verification"]["state"], "match")

    def test_archive_uses_committed_bytes_and_detects_modified_install(self):
        def run(*args, cwd, ok=True):
            proc = subprocess.run(args, cwd=cwd, capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(proc.returncode == 0, ok, (proc.stdout, proc.stderr))
            return proc.stdout
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            root = base / "source with spaces"
            root.mkdir()
            tracked = [META, LOCK, *PACKAGES, ".gitattributes", "RELEASE-REVISION", "CHANGELOG.md",
                       TOOL_DIR + "/release-status.mjs", TOOL_DIR + "/build-release.py"]
            tracked.append(TOOL_DIR + "/release-integrity.py")
            components = runpy.run_path(str(ROOT / ".github/scripts/components.py"))
            tracked.extend([".github/scripts/components.py", *components["COMPONENT_INPUTS"]])
            for lockroot in components["ROOTS"]:
                tracked.extend(lockroot + "/" + name for name in ("package.json", "package-lock.json"))
            for group in components["PY_TESTS"]:
                tracked.extend("scripts/mcp-clients/" + group + ext for ext in (".in", ".txt"))
            for item in tracked:
                target = root / item
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / item, target)
            # The outer CI job may itself be running from an expanded Git archive.
            (root / "RELEASE-REVISION").write_bytes(b"$Format:%H$\n")
            tracked_sample = "tracked-fixture.txt"
            (root / tracked_sample).write_bytes(b"committed\n")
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
            (root / tracked_sample).write_bytes(b"uncommitted edit\n")
            build = [sys.executable, TOOL_DIR + "/build-release.py"]
            run(*build, str(base / "bad"), "--tag", tag + ".9", cwd=root, ok=False)
            attributes = root / ".git/info/attributes"
            attributes.parent.mkdir(exist_ok=True)
            for i, override in enumerate(("text eol=crlf", "export-ignore", "export-subst")):
                with self.subTest(override=override):
                    rule = (tracked_sample + " " + override if i < 2 else "RELEASE-REVISION -export-subst")
                    attributes.write_bytes((rule + "\n").encode())
                    dest = base / f"override-{i}"
                    result = subprocess.run([*build, str(dest), "--tag", tag], cwd=root, capture_output=True)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(b"differ from commit", result.stderr)
                    self.assertFalse(list(dest.glob("*.zip")))
            attributes.unlink()
            run(*build, str(base / "bundle"), "--tag", tag, cwd=root)
            run(sys.executable, ".github/scripts/components.py", str(base / "bundle"), cwd=root)
            output = root / "detached-install"
            stem = PROJECT + "-" + tag
            with zipfile.ZipFile(base / "bundle" / (stem + ".zip")) as archive:
                self.assertNotIn("private-local.txt", archive.namelist())
                self.assertEqual(archive.read(tracked_sample), b"committed\n")
                archive.extractall(output)
            manifest = (base / "bundle" / (stem + ".manifest.json")).read_bytes()
            self.assertEqual((output / "RELEASE-BUILD.json").read_bytes(), manifest)
            identity = json.loads(run(*status, cwd=output))["source"]
            self.assertEqual(identity["kind"], "release-archive")
            self.assertEqual(identity["manifestDigest"], "sha256:" + hashlib.sha256(manifest).hexdigest())
            self.assertEqual(identity["verification"]["state"], "match")
            self.assert_published_assets_verified(base / "bundle", tag, identity["commit"], root)
            source = base / "bundle" / (stem + ".zip")
            sbom = source.with_suffix(".sbom.zip")
            with zipfile.ZipFile(sbom) as companion:
                entries = {name: companion.read(name) for name in companion.namelist()}
            for i, (name, mutate, reason) in enumerate((
                ("scripts/agents-sdk/spdx.json", lambda o: o["packages"][-1].update(licenseDeclared="unknown"), "License"),
                ("scripts/update/cyclonedx.json", lambda o: o["components"][0]["hashes"][0].update(content="a"*128), "Integrity"),
                ("scripts/mcp-clients/spdx.json", lambda o: o["relationships"].pop(), "graph|relationship"),
                ("scripts/update/portable-node/cyclonedx.json", lambda o: o["components"].pop(), "count"),
                ("external.json", lambda o: o["tiktoken"]["o200k_base"].update(sha256="0"*64), "contents"),
            )):
                with self.subTest(file=name):
                    record = json.loads(entries[name])
                    mutate(record)
                    changed = components["encode"](record)
                    index = json.loads(entries["index.json"])
                    index["sha256"][name] = hashlib.sha256(changed).hexdigest()
                    mutated = base / f"changed-{i}.zip"
                    with zipfile.ZipFile(mutated, "w") as archive:
                        for file, body in {**entries, name: changed, "index.json": components["encode"](index)}.items():
                            archive.writestr(file, body)
                    with self.assertRaisesRegex(ValueError, reason):
                        components["verify"](source, mutated)
            # Even a perfectly self-consistent manifest must not authorize a different blob.
            altered = base / "altered"
            shutil.copytree(base / "bundle", altered)
            meta_path = altered / (stem + ".manifest.json")
            altered_meta = json.loads(manifest)
            wrong = b"committed\r\n"
            altered_meta["files"][tracked_sample] = hashlib.sha256(wrong).hexdigest()
            meta_path.write_bytes((json.dumps(altered_meta, sort_keys=True, indent=2) + "\n").encode())
            with zipfile.ZipFile(base / "bundle" / (stem + ".zip")) as old, \
                    zipfile.ZipFile(altered / (stem + ".zip"), "w") as new:
                for entry in old.infolist():
                    data = old.read(entry)
                    if entry.filename == tracked_sample:
                        data = wrong
                    elif entry.filename == "RELEASE-BUILD.json":
                        data = meta_path.read_bytes()
                    new.writestr(entry, data)
            sums = altered / "SHA256SUMS"
            names = [line.split("  ")[1] for line in sums.read_text(encoding="utf-8").splitlines()]
            sums.write_bytes("".join(hashlib.sha256((altered / n).read_bytes()).hexdigest() +
                                     "  " + n + "\n" for n in names).encode())
            publisher = load_publisher()
            publisher.ROOT = root
            with patch.object(publisher, "gh") as cli, self.assertRaisesRegex(ValueError, "ZIP bytes differ"):
                publisher.publish(altered, tag, identity["commit"])
            cli.assert_not_called()
            # Serve only deterministic GitHub metadata in the child. No online fetch.
            offline = base / "fake-github.mjs"
            offline.write_text("""
const [tag, sha, digest] = process.argv.splice(2, 3);
globalThis.fetch = async url => Response.json(url.endsWith('/releases/latest') ?
    {tag_name:tag, immutable:true, assets:[{name:'Legatus-'+tag+'.manifest.json',digest}]} :
    {object:{type:'commit',sha}});
""", encoding="utf-8")
            for sha, digest, expected in [
                    (identity["commit"], identity["manifestDigest"], "same-release-commit"),
                    ("b" * 40, identity["manifestDigest"], "same-version-different-commit"),
                    (identity["commit"], "sha256:" + "0" * 64, "inventory-differs")]:
                cmd = ["node", "--import", offline.as_uri(), status[1], tag, sha, digest, "--require-match"]
                result = json.loads(run(*cmd, cwd=output, ok=expected == "same-release-commit"))
                self.assertEqual(result["comparison"], expected)
                self.assertEqual(result["source"]["verification"]["state"], "match")
            (output / ".gitattributes").write_bytes(b"modified")
            self.assertEqual(json.loads(run(*status, cwd=output, ok=False))["source"]["verification"]["changed"], [".gitattributes"])
            (output / tracked_sample).unlink()
            changed = json.loads(run(*status, cwd=output, ok=False))["source"]["verification"]["changed"]
            self.assertCountEqual(changed, [".gitattributes", tracked_sample])
            (output / "RELEASE-BUILD.json").unlink()
            unknown_inventory = json.loads(run(*status, cwd=output, ok=False))["source"]
            self.assertEqual(unknown_inventory["kind"], "source-archive")
            self.assertEqual(unknown_inventory["commit"], identity["commit"])


if __name__ == "__main__":
    unittest.main()
