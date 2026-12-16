"""Isolate server globals before pytest imports any test module."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest


def pytest_configure(config):
    workspace = TemporaryDirectory(prefix="radsysx-tests-")
    config.add_cleanup(workspace.cleanup)
    root = Path(workspace.name)
    patch = pytest.MonkeyPatch()
    config.add_cleanup(patch.undo)
    for name in tuple(os.environ):
        if name.startswith("RADSYSX_") or name in {
            "OPENAI_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY", "FHIR_ACCESS_TOKEN", "FHIR_BASE_URL",
        }:
            patch.delenv(name)
    patch.setenv("RADSYSX_CLINICAL_DATABASE_URL", f"sqlite:///{(root / 'clinical.db').as_posix()}")
    patch.setenv("RADSYSX_LOCAL_IMAGING_STORAGE_DIR", str(root / "images"))
    patch.setenv("PYTHON_DOTENV_DISABLED", "1")
    try:
        import dotenv
    except ImportError:
        return  # The clinical-only environment does not install python-dotenv.

    operator_file = Path(__file__).resolve().parents[2] / ".env.ai"
    read_values = dotenv.dotenv_values

    def test_values(path, *args, **kwargs):
        if Path(path).resolve() == operator_file:
            return {}
        return read_values(path, *args, **kwargs)

    patch.setattr(dotenv, "dotenv_values", test_values)
