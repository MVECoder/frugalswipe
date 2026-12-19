import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from cashback_hub.db import Store


@pytest.fixture
def store(tmp_path):
    return Store(tmp_path / "test.db")
