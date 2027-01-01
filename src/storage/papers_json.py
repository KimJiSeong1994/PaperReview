"""The one lock and the one way to rewrite raw/papers.json.

SearchAgent, the admin page and account deletion all rewrite the whole file, so
they must share a lock. Keep network and model calls outside it: coroutine
handlers wait on it too.
"""

import json
import threading
from pathlib import Path
from typing import Any, Dict, Union

papers_lock = threading.Lock()


def write_json_atomic(path: Union[str, Path], data: Dict[str, Any]) -> None:
    """Replace *path* in one step, so no reader ever sees half a file."""
    path = Path(path)
    tmp = path.with_suffix(".json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    tmp.replace(path)
