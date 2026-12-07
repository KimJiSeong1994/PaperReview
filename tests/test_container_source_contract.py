"""The runtime image must contain the API entrypoint's local Python imports."""

import ast
from pathlib import Path
import shlex


ROOT = Path(__file__).resolve().parents[1]


def test_runtime_image_copies_local_entrypoint_imports():
    # Only the final stage supplies Python source to the running container.
    runtime_stage = (ROOT / "Dockerfile").read_text().rsplit("\nFROM ", 1)[1]
    copied_sources = set()
    for line in runtime_stage.splitlines():
        if not line.startswith("COPY "):
            continue
        words = shlex.split(line, comments=True)
        if not words[1].startswith("--from="):
            copied_sources.update(source.rstrip("/") for source in words[1:-1])

    entrypoint = ROOT / "api_server.py"
    local_sources = {entrypoint.name}
    for node in ast.walk(ast.parse(entrypoint.read_text())):
        if isinstance(node, ast.Import):
            modules = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom) and not node.level and node.module:
            modules = [node.module]
        else:
            continue
        for module in modules:
            name = module.split(".")[0]
            if (ROOT / name / "__init__.py").is_file():
                local_sources.add(name)
            elif (ROOT / f"{name}.py").is_file():
                local_sources.add(f"{name}.py")

    missing = local_sources - copied_sources
    assert not missing, f"Runtime image is missing local API imports: {sorted(missing)}"
