"""Read existing local tiktoken data without granting it the source cache."""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

# Names used by tiktoken's cache. o200k_harmony shares o200k_base's BPE data.
O200K = ("fb374d419588a4632f3f557e76b4b70aebbca790",
         "446a9538cb6c348e3516120d7c08b09f57c36495e2acfffe59a5bf8b0cfb1a2d")
TABLES = {
    "o200k_base": O200K,
    "o200k_harmony": O200K,
    "cl100k_base": ("9b5ad71b2ce5302211f9c61530b329a4922fc6a4",
                    "223921b76ee99bde995b7ff738513eef100fb51d18c93597a113bcffe865b2a7"),
}


def read_limited(file, limit):
    if not file.is_absolute() or not file.is_file():
        raise SystemExit("Expected an absolute path to a local regular file.")
    with file.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise SystemExit("Tokenizer input exceeds the selected byte limit.")
    return data


def main(args):
    probe = len(args) == 2 and args[1] == "--probe"
    if not probe and (len(args) != 3 or args[1] not in TABLES):
        raise SystemExit("Supply CACHE --probe or CACHE ENCODING FILE.")
    stdin = not probe and args[2] == "--stdin-json"
    # The synchronous caller can still be writing a large request when a
    # dictionary is missing. Consume the bounded pipe before any early return
    # so the caller can collect the real reason and select its offline fallback.
    limit = 32 * 1024**2
    if stdin:
        raw = sys.stdin.buffer.read(limit + 1)
        if len(raw) > limit:
            raise SystemExit("Tokenizer input exceeds the selected byte limit.")
    name = "o200k_base" if probe else args[1]
    key, expected = TABLES[name]
    source = Path(args[0]) / key
    if not source.is_file():
        raise SystemExit("tokenizer-cache-missing")
    if source.stat().st_size > 4 * 1024**2:
        raise SystemExit("tokenizer-cache-corrupt")
    data = read_limited(source, 4 * 1024**2)
    if hashlib.sha256(data).hexdigest() != expected:
        raise SystemExit("tokenizer-cache-corrupt")
    with tempfile.TemporaryDirectory(prefix="legatus-bpe-") as work:
        (Path(work) / key).write_bytes(data)
        os.environ["TIKTOKEN_CACHE_DIR"] = work
        import tiktoken
        with patch("tiktoken.load.read_file", side_effect=RuntimeError("Offline cache required")):
            enc = tiktoken.get_encoding(name)
            wanted = ([15339, 27, 91, 8862, 728, 428, 91, 29, 3305, 319, 188]
                      if name == "cl100k_base" else [24912, 27, 91, 419, 1440, 919, 91, 29, 5574, 370, 188])
            answer = enc.encode_ordinary("hello<|endoftext|>\uFEFF\r\n\0")
            if answer != wanted:
                raise SystemExit("tokenizer-wrong-answer")
            if probe:
                print("tiktoken " + tiktoken.__version__)
                return
            if args[2] == "--table-json":
                print(json.dumps({"encoding": name, "version": tiktoken.__version__,
                                  "executable": sys.executable, "module": tiktoken.__file__,
                                  "tableSHA256": hashlib.sha256(data).hexdigest(), "answer": answer}))
                return
            if not stdin:
                raw = read_limited(Path(args[2]), limit)
            count = len(enc.encode_ordinary(raw.decode("utf-8")))
            if stdin:
                print(json.dumps({"encoding": name, "version": tiktoken.__version__, "tokens": count,
                                  "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}))
            else:
                print(count)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except ImportError:
        raise SystemExit("tokenizer-import-unavailable") from None
