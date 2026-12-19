"""Is there a newer release on GitHub? Sends nothing about the user: a plain request for the public release list."""
import json
import re
import urllib.request

from . import config

REPO = "MVECoder/frugalswipe"


def installed() -> str:
    """The version of the files on this PC. extension/manifest.json is the only place it is written down."""
    return json.loads((config.ROOT / "extension" / "manifest.json").read_text(encoding="utf-8"))["version"]


def key(version: str) -> tuple[int, ...]:
    return tuple(int(n) for n in version.split("."))


def newest(releases: list[dict]) -> str | None:
    tags = [re.fullmatch(r"v(\d+\.\d+\.\d+)", str(r.get("tag_name"))) for r in releases if not r.get("draft")]
    return max((t[1] for t in tags if t), key=key, default=None)


def latest() -> str | None:
    # The list, not /releases/latest: that one leaves out pre-releases.
    request = urllib.request.Request(f"https://api.github.com/repos/{REPO}/releases?per_page=20",
                                     headers={"User-Agent": "frugalswipe", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(request, timeout=15) as response:
        return newest(json.load(response))


def page(version: str) -> str:
    return f"https://github.com/{REPO}/releases/tag/v{version}"
