"""Use the pinned Python MCP client to exercise the exact release, outside its root."""

import asyncio
import json
import os
from importlib.metadata import version
from pathlib import Path
import shutil
import sys
import tempfile

from mcp.client import Client
from mcp.client.stdio import StdioServerParameters

if not __debug__:
    raise RuntimeError("Run these checks without -O")
ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
VERSION = json.loads((ROOT / "scripts/RELEASE.json").read_text(encoding="utf-8"))["version"]
PIN = (Path(__file__).parent / "requirements.in").read_text(encoding="utf-8").strip()
assert PIN == "mcp==" + version("mcp")


async def check(mode, profile):
    with tempfile.TemporaryDirectory(prefix="legatus-mcp-猫-") as directory:
        root = Path(directory)
        dirs = [root / "jobs", root / "results"][:profile]
        for path in dirs:
            path.mkdir(mode=0o700)
        env = {k: v for k, v in os.environ.items()
               if k.upper() in {"PATH", "PATHEXT", "SYSTEMROOT", "HOME", "USERPROFILE", "TEMP", "TMP", "LANG"}}
        env.update(LEGATUS_UPDATE_MODE="manual", LEGATUS_STATE_DIR=directory,
                   LEGATUS_UPDATE_DIR=str(root / "update"), LEGATUS_MCP_REMOTE_PROJECT="",
                   LEGATUS_MCP_REMOTE_IDS="", LEGATUS_MCP_TASK_DIR="")
        args = [str(ROOT / "scripts/openai-workbench-mcp.mjs"), *map(str, dirs)]
        server = StdioServerParameters(command=shutil.which("node"), args=args, env=env, cwd=root)
        async with asyncio.timeout(45), Client(server, mode=mode) as client:
            protocol = client.protocol_version
            assert protocol == ("2025-11-25" if mode == "legacy" else "2026-07-28")
            required = ["find_action", "update_status", "review_funding", "plan_work"]
            if profile:
                required.append("list_jobs")
            if profile == 2:
                required.extend(["read_result", "list_results"])
            tools = await client.list_tools()
            assert sorted(t.name for t in tools.tools) == sorted(required)
            if mode != "legacy":
                assert tools.ttl_ms == 0 and tools.cache_scope == "private"
            status = await client.call_tool("update_status", {})
            assert not status.is_error
            data = json.loads(status.content[0].text)
            assert data["clientObservation"]["version"] == data["installed"] == VERSION
            answer = await client.call_tool("find_action", {"query": "models.retrieve", "limit": 1})
            assert not answer.is_error
            assert json.loads(answer.content[0].text)["matches"][0]["action"] == "models.retrieve"
            return dict(version=VERSION, protocol=protocol, sdk=PIN, mode=mode, tools=sorted(required), profile=profile)


async def main():
    failed = False
    for profile in range(3):
        for mode in ("legacy", "auto", "2026-07-28"):
            try:
                print(json.dumps(await check(mode, profile)), flush=True)
            except Exception as exc:
                while isinstance(exc, BaseExceptionGroup):
                    exc = exc.exceptions[0]
                print(json.dumps(dict(profile=profile, mode=mode, error=str(exc)[:600])), file=sys.stderr)
                failed = True
    return int(failed)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
