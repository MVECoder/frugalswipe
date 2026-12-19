"""Settings (config.json, optional) and secrets (Windows Credential Manager)."""
import json
import secrets
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
HOST = "127.0.0.1"  # deliberately not configurable: never expose this to the network
KEYRING_SERVICE = "offers-aggregator"

DEFAULTS = json.loads((ROOT / "config.example.json").read_text(encoding="utf-8"))


def load() -> dict:
    path = ROOT / "config.json"
    user = json.loads(path.read_text(encoding="utf-8-sig")) if path.exists() else {}
    return {**DEFAULTS, **user}


def get_secret(name: str) -> str | None:
    import keyring
    return keyring.get_password(KEYRING_SERVICE, name)


def set_secret(name: str, value: str) -> None:
    import keyring
    keyring.set_password(KEYRING_SERVICE, name, value)


def shared_secret() -> str:
    """Secret the Chrome extension must send; created on first use."""
    value = get_secret("extension_secret")
    if not value:
        value = secrets.token_urlsafe(32)
        set_secret("extension_secret", value)
    return value
