"""Release test only. Compare the selected Python and Node paths in a clean tree.

Supply --cache ABSOLUTE_DIR or explicitly --fetch to stage the two reviewed
dictionaries. Normal Legatus token counts never perform this acquisition.
"""
import argparse
import array
import base64
import hashlib
import json
import os
from pathlib import Path
import platform
import runpy
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch
from urllib.request import urlopen


HERE = Path(__file__).resolve().parents[1]
HELPER = HERE / "offline_tokens.py"
TABLES = runpy.run_path(HELPER)["TABLES"]
ENCODINGS = ("o200k_base", "cl100k_base", "o200k_harmony")
if set(ENCODINGS) != set(TABLES):
    raise RuntimeError("Review the full encoding inventory")
SENTINEL = "hello<|endoftext|>\uFEFF\r\n\0\u2028\u2029🇨🇿"
LONG = "Tři koně. \ufeff 123,40\u00a0€ / 10 kg «سلام» yes ů 👩‍💻 日本語\r\n<|endoftext|>."
ONE = 1024**2
LONG_BYTES = (LONG * 24000).encode()
INPUTS = (("controls", SENTINEL.encode()), ("limit", b"abcdefghij " * (ONE // 11) + b"a" * (ONE % 11)),
          ("long", LONG_BYTES))


def require(ok, label):
    if not ok:
        raise RuntimeError(label)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def stage(root, cache):
    for enc in ("cl100k_base", "o200k_base"):
        key, expected = TABLES[enc]
        if cache:
            raw = (cache / key).read_bytes()
        else:
            url = "https://openaipublic.blob.core.windows.net/encodings/" + enc + ".tiktoken"
            with urlopen(url, timeout=60) as source:
                require(source.status == 200 and source.url == url, "unexpected origin")
                raw = source.read(4 * ONE + 1)
        require(len(raw) <= 4 * ONE and digest(raw) == expected, "dictionary mismatch")
        (root / key).write_bytes(raw)


def peak():
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [("size", wintypes.DWORD), ("faults", wintypes.DWORD),
                        ("peak", ctypes.c_size_t), ("rest", ctypes.c_size_t * 7)]

        counters = Counters()
        ok = ctypes.windll.psapi.GetProcessMemoryInfo(ctypes.c_void_p(-1), ctypes.byref(counters), ctypes.sizeof(counters))
        require(ok, "working set unavailable")
        return counters.peak // 1024
    import resource
    value = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return value // 1024 if sys.platform == "darwin" else value


def run(argv, data, env):
    start = time.monotonic()
    out = subprocess.run(argv, cwd=HERE.parent, input=data, capture_output=True,
                         check=True, timeout=180, env=env)
    return json.loads(out.stdout), round((time.monotonic() - start) * 1000)


def samples():
    # Keep complete strings, including whitespace, special-token spellings and non-BMP text.
    for _, raw in INPUTS:
        yield raw
    for value in ("", " ", "\r\n", "\0", "\n\r", "ooo!!!", "ﬀ", "\u200d", "<|endofprompt|>",
                  "<|return|>", "<|end|>", "<|start|>", "𓂀", "شَكْل", "中文", "👨‍👧‍👦", "café", "cafe\u0301"):
        yield value.encode()
    for i in range(256):
        runes = [((i * 4477 + n * 2833) % 0x110000) for n in range(7)]
        text = "".join(chr(v) for v in runes if v < 0xd800 or v > 0xdfff)
        yield ("a7 " + text + "’s\t" + str(i)).encode()


def correspondence():
    import tiktoken
    with patch("tiktoken.load.read_file", side_effect=RuntimeError("network not allowed")):
        encoders = {key: tiktoken.get_encoding(key) for key in ENCODINGS}
        for raw in samples():
            row = []
            for name, encoder in encoders.items():
                ids = array.array("I", encoder.encode_ordinary(raw.decode("utf-8")))
                require(ids.itemsize == 4, "expected uint32")
                if sys.byteorder != "little":
                    ids.byteswap()
                row.append([name, len(ids), digest(ids)])
            print(json.dumps([digest(raw), row], separators=(",", ":")))


def compare_ids(env):
    # A forked worker can inherit the controller's high-water RSS. Load the
    # large dictionaries only in separate workers. Run timing probes after
    # disposing of the fixture buffer and never after importing tiktoken here.
    python = [sys.executable, "-IBX", "utf8", Path(__file__).resolve(), "--reference"]
    js = ["node", HERE / "mcp-clients" / "token-ids.mjs"]
    fixture = b"".join(base64.b64encode(raw) + b"\n" for raw in samples())
    def observe(cmd, buf):
        proc = subprocess.run(cmd, input=buf, cwd=HERE.parent, env=env, timeout=180, check=True, capture_output=True)
        return [json.loads(row) for row in proc.stdout.splitlines()]
    result = observe(python, b"")
    other = observe(js, fixture)
    require(len(result) == len(other) == 277, "missing reference samples")
    for raw, left, right in zip(samples(), result, other, strict=True):
        require(left == right and left[0] == digest(raw) and [r[0] for r in left[1]] == list(ENCODINGS),
                "ordinary token sequence mismatch")
    return result


def missing_cache_input(root):
    # Independent of the pipe capacity and scheduling on this runner.
    import io
    stream = io.BytesIO(LONG_BYTES)
    worker = runpy.run_path(HELPER)["main"]
    with patch.object(sys, "stdin", io.TextIOWrapper(stream)):
        try:
            worker([str(root / "empty"), "o200k_base", "--stdin-json"])
        except SystemExit as error:
            require(error.code == "tokenizer-cache-missing" and stream.tell() == len(LONG_BYTES),
                    "worker abandoned input before reporting a missing cache")
        else:
            raise RuntimeError("an empty cache passed")


def examine(root):
    missing_cache_input(root)
    from importlib.metadata import version
    os.environ["TIKTOKEN_CACHE_DIR"] = str(root)
    env = {key: value for key, value in os.environ.items() if key.upper() in
           ("PATH", "SYSTEMROOT", "WINDIR", "TMP", "TEMP", "TMPDIR", "LANG")}
    env.update(TIKTOKEN_CACHE_DIR=str(root), LEGATUS_UPDATE_PYTHON=sys.executable)
    out = {"platform": platform.platform(), "arch": platform.machine(), "python": platform.python_version(),
           "tiktoken": version("tiktoken"), "node": subprocess.check_output(["node", "--version"], env=env).decode().strip()}
    records = []
    cli = ["node", HERE / "openai-workbench.mjs", "tokens.local"]
    baseline = compare_ids(env)
    selections = []
    for enc_index, name in enumerate(ENCODINGS):
        for case_index, (label, raw) in enumerate(INPUTS):
            expected = baseline[case_index][1][enc_index][1]
            if name == "o200k_base" and label == "long":
                require(len(raw) == 2232000 and expected == 888000, "incorrect long reference")
            for backend, cmd in (
                ("tiktoken", [sys.executable, "-IBX", "utf8", Path(__file__).resolve(), "--worker", root, name]),
                ("gpt-tokenizer", ["node", HERE / "tokenizer-engine.mjs", "count", name, HERE / "agents-sdk"]),
            ):
                row, elapsed = run(cmd, raw, env)
                require(row["bytes"] == len(raw) and row["sha256"] == digest(raw) and row["encoding"] == name and
                        row["tokens"] == expected and row["peakKiB"] > 0, "engine measurement mismatch")
                records.append({**row, "engine": backend, "ms": elapsed, "case": label})
            for engine, extra in (("tiktoken", {}), ("gpt-tokenizer", {"TIKTOKEN_CACHE_DIR": str(root / "empty")})):
                row, elapsed = run([*cli, name, "-"], raw, env | extra)
                require(row["source"] == engine and row["tokens"] == expected and row["sha256"] == digest(raw)
                        and not row["serverRequest"] and not row["completeRequestCount"],
                        f"incorrect engine selection for {name}/{label}/{engine} after {elapsed}ms "
                        f"(source={row.get('source')}, fallback={row.get('fallbackReason')}, "
                        f"count_match={row.get('tokens') == expected}, input_match={row.get('sha256') == digest(raw)})")
                selections.append([name, label, engine])
                if extra:
                    require(row["fallbackReason"] == "tokenizer-cache-missing", "incorrect fallback reason")
    def inspect(corrupt):
        # A shared o200k table affects both o200k encodings. The other table
        # must still work. Do not copy host paths into the CI summary.
        inventory, _ = run(["node", HERE / "openai-agents.mjs", "update", "inspect"], b"",
                           env | {"LEGATUS_UPDATE_MODE": "manual", "LEGATUS_UPDATE_DIR": str(root / "state")})
        require(inventory["account"]["requestSent"] is False, "local check contacted a service")
        python = next(d for d in inventory["dependencies"] if d["name"] == "Python")
        primary = next(d for d in inventory["dependencies"] if d["name"] == "tiktoken")
        require(Path(python["executable"]).samefile(sys.executable), "wrong Python probe")
        entries = primary["encodingChecks"]
        require([r["encoding"] for r in entries] == list(ENCODINGS), "missing encoding")
        summary = {}
        for record in entries:
            name = record["encoding"]
            if corrupt and name != "cl100k_base":
                require(record == {"encoding": name, "state": "unverified", "reason": "tokenizer-cache-corrupt"},
                        "a changed dictionary passed")
            else:
                require(record["state"] == "verified-sample" and record["tableSHA256"] == TABLES[name][1] and
                        record["version"] == out["tiktoken"] and len(record["answer"]) == 11 and
                        Path(record["executable"]).samefile(sys.executable) and
                        Path(record["module"]).samefile(Path(primary["package"]) / "__init__.py"),
                        "unrelated interpreter or untested dictionary")
            summary[name] = record.get("reason", record["state"])
        return summary

    key, expected = TABLES["o200k_base"]
    original = (root / key).read_bytes()
    damaged = bytes([original[0] ^ 1]) + original[1:]
    (root / key).write_bytes(damaged)
    observed = {"damaged": inspect(True)}
    row, _ = run([*cli, "o200k_base", "-"], b"hello", env)
    require(row["source"] == "gpt-tokenizer" and row["fallbackReason"] == "tokenizer-cache-corrupt"
            and row["tokens"] == 1 and (root / key).read_bytes() == damaged, "corruption mishandled")
    (root / key).write_bytes(original)
    observed["restored"] = inspect(False)
    row, _ = run([*cli, "o200k_base", "-"], b"hello", env)
    require(row["source"] == "tiktoken" and row["tokens"] == 1 and digest((root / key).read_bytes()) == expected,
            "restored primary was not selected")
    print(json.dumps({**out, "tableChecks": observed, "measurements": records, "selections": selections, "transitions": len(selections) + 2,
                      "sequencePairs": sum(len(sets) for _, sets in baseline),
                      "sequencesSHA256": digest(json.dumps(baseline, separators=(",", ":")).encode())}, indent=2))


if __name__ == "__main__":
    if sys.argv[1:] == ["--reference"]:
        correspondence()
    elif sys.argv[1:2] == ["--worker"]:
        import contextlib
        import io
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            runpy.run_path(HELPER)["main"]([sys.argv[2], sys.argv[3], "--stdin-json"])
        print(json.dumps({**json.loads(buf.getvalue()), "peakKiB": peak()}))
    else:
        parser = argparse.ArgumentParser()
        mode = parser.add_mutually_exclusive_group(required=True)
        mode.add_argument("--fetch", action="store_true")
        mode.add_argument("--cache", type=Path)
        options = parser.parse_args()
        with tempfile.TemporaryDirectory(prefix="legatus-bpe-check-") as directory:
            stage(Path(directory), options.cache)
            examine(Path(directory))
