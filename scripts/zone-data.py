"""Reproduce the local schedule table from the reviewed tzdata wheel. No pip or code loading."""
import argparse
import datetime as dt
import hashlib
import io
import json
from pathlib import Path
import re
import struct
import urllib.request
from zipfile import ZipFile
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
VERSION = "2026f"
WHEEL = "2026.6"
URL = "https://files.pythonhosted.org/packages/0a/66/9a06c2227fedfd4919f0eaaa8b94377d9730882a7e4f95823c9a331ab5e1/tzdata-2026.6-py2.py3-none-any.whl"
SHA = "0a10eec6e13ef16b627fabed9a5f2ba61a62b1c67f327305f4e7e412a70b4aec"
UTC = dt.timezone.utc
EPOCH = dt.datetime(1970, 1, 1, tzinfo=UTC)
BEGIN = -3 * 86400
END = int((dt.datetime(2110, 1, 1, tzinfo=UTC) - EPOCH).total_seconds())


def require(condition, message):
    if not condition:
        raise ValueError(message)


def wheel(local):
    if local is None:
        with urllib.request.urlopen(URL, timeout=30) as response:
            require(response.url == URL, "unexpected origin")
            data = response.read(2_000_000)
    else:
        data = local.read_bytes()
    require(hashlib.sha256(data).hexdigest() == SHA, "unreviewed wheel")
    return ZipFile(io.BytesIO(data))


def transitions(data):
    """Read all explicit transition instants from the second TZif block."""
    require(data[:5] in (b"TZif2", b"TZif3", b"TZif4"), "unexpected TZif header")
    ut, std, leap, count, types, abbr = struct.unpack_from(">6I", data, 20)
    block = 44 + ut + std + 8 * leap + 5 * count + 6 * types + abbr
    require(data[block:block + 5] == data[:5], "missing 64-bit TZif block")
    count, = struct.unpack_from(">I", data, block + 32)
    return struct.unpack_from(">" + str(count) + "q", data, block + 44)


def offsets(raw):
    zone = ZoneInfo.from_file(io.BytesIO(raw))

    def seconds(instant):
        return int((EPOCH + dt.timedelta(seconds=instant)).astimezone(zone).utcoffset().total_seconds())

    seq = [BEGIN, seconds(BEGIN)]
    last = BEGIN
    for at in transitions(raw):
        if BEGIN < at < END:
            if seconds(at) != seq[-1]:
                seq.extend((at, seconds(at)))
            last = at
    # In this pinned distribution every recurring POSIX tail uses either a
    # constant offset or two annual switches separated by more than one day.
    if b"," in raw.split(b"\n")[-2]:
        previous = last
        for start in range(previous + 1, END, 86400):
            stop = min(END - 1, start + 86399)
            offset = seconds(stop)
            if offset != seq[-1]:
                lo, hi = start, stop
                while lo < hi:
                    mid = (lo + hi) // 2
                    if seconds(mid) == offset:
                        hi = mid
                    else:
                        lo = mid + 1
                require(seconds(lo - 1) == seq[-1] and seconds(lo) == offset, "transition boundary")
                seq.extend((lo, offset))
    require(seconds(END - 1) == seq[-1], "incomplete POSIX tail")
    return tuple(seq)


def render(z):
    source = z.read("tzdata/zoneinfo/tzdata.zi")
    require(source.startswith(b"# version " + VERSION.encode("ascii") + b"\n"), "IANA version")
    require(b"public domain" in source[:300], "check distribution terms")
    zones = sorted(z.read("tzdata/zones").decode("ascii").splitlines())
    require(len(zones) >= 590 and len({k.lower() for k in zones}) == len(zones), "zone index")
    entries, tables, memo = {}, {}, {}
    for key in zones:
        require(re.fullmatch(r"[a-zA-Z][a-zA-Z0-9._+/-]*", key) and ".." not in key, "zone key")
        raw = z.read("tzdata/zoneinfo/" + key)
        if raw not in memo:
            memo[raw] = offsets(raw)
        table = memo[raw]
        entries[key] = tables.setdefault(table, len(tables))
    data = dict(format=1, iana=VERSION, source=URL, distribution="tzdata", version=WHEEL,
                sha256=SHA, fromUnix=BEGIN, untilUnix=END, zones=entries, tables=list(tables))
    return (json.dumps(data, separators=(",", ":"), ensure_ascii=True) + "\n").encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--wheel", type=Path)
    source.add_argument("--fetch", action="store_true", help="Download only the source pinned in this script")
    parser.add_argument("--write", action="store_true", help="Regenerate the reviewed data for a source update")
    args = parser.parse_args()
    with wheel(args.wheel) as z:
        data = render(z)
        licences = ("tzdata-" + WHEEL + ".dist-info/licenses/")
        notices = (b"Legatus derives the UTC offset table from IANA public-domain data in the tzdata wheel.\n"
                   b"The table contains offsets and transition instants. No package code is bundled.\n\n" +
                   z.read(licences + "LICENSE") + b"\n" + z.read(licences + "licenses/LICENSE_APACHE"))
    notices = b"\n".join(line.rstrip() for line in notices.splitlines()).rstrip() + b"\n"
    for name, body in [("zone-data.json", data), ("tzdata-NOTICE.txt", notices)]:
        path = ROOT / name
        if args.write:
            path.write_bytes(body)
        require(path.read_bytes() == body, name + " differs from the reviewed source")
        print(name, len(body), hashlib.sha256(body).hexdigest())


if __name__ == "__main__":
    main()
