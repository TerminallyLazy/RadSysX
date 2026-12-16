"""Exercise Linux dev.sh supervision without binding ports or using operator files."""
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest


@pytest.mark.skipif(sys.platform != "linux", reason="Linux process-group launcher")
def test_dev_services_stop_together_and_read_settings_as_data(tmp_path):
    root = Path(__file__).resolve().parents[1]
    shutil.copy(root / "dev.sh", tmp_path)
    (tmp_path / "backend").symlink_to(root / "backend", target_is_directory=True)
    (tmp_path / ".env.local").write_text(
        'RADSYSX_APP_MODE=" PILOT "\nRADSYSX_CLINICAL_API_SECRET=$(touch executed)\n'
    )
    (tmp_path / "uvicorn.py").write_text("""
import os, sys
assert '--no-access-log' in sys.argv and '--env-file' in sys.argv
assert sys.argv[sys.argv.index('--host') + 1] == '127.0.0.1'
os.execlp('bash', 'bash', '-c', '''
    trap 'touch stopped; exit 0' TERM
    touch ready
    sleep 5
''')
""")
    binary = tmp_path / "node_modules" / ".bin" / "next"
    binary.parent.mkdir(parents=True)
    binary.touch(mode=0o755)
    npm = tmp_path / "npm"
    npm.write_text("""#!/usr/bin/env bash
[[ $* == 'run dev --workspace frontend -- --hostname 127.0.0.1 --port 3000' ]] || exit 1
[[ $NEXT_PUBLIC_RADSYSX_APP_MODE == pilot && -z ${RADSYSX_CLINICAL_API_SECRET+x} ]] || exit 2
for _ in {1..100}; do [[ -f ready ]] && exit 37; sleep 0.02; done
exit 3
""")
    npm.chmod(0o755)
    env = {"PATH": f"{tmp_path}:{os.environ['PATH']}", "VIRTUAL_ENV": sys.prefix}
    result = subprocess.run(["bash", "dev.sh"], cwd=tmp_path, env=env, timeout=8)
    assert result.returncode == 37
    assert (tmp_path / "stopped").is_file()
    assert not (tmp_path / "executed").exists()
