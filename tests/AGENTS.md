# Root Tests DOX

## Purpose

- Own root-level test harnesses outside backend pytest suites.

## Ownership

- Owns `simple_server.py`, `test_client.py` and `test_dev.py`. The latter runs `dev.sh` with isolated process fixtures on Linux to check environment handling and shutdown without binding ports.

## Local Contracts

- These scripts are legacy/lightweight harnesses and do not replace backend clinical pytest coverage.
- Do not make clinical validation depend only on these scripts.

## Work Guidance

- Keep scripts Linux-native and easy to run from the repository root.
- Prefer moving enduring backend behavior tests into `backend/tests`.

## Verification

- `python3 -m pytest -q tests/test_dev.py` with the clinical requirements.

- `python3 tests/simple_server.py`
- `python3 tests/test_client.py`

## Child DOX Index

## Error privacy

- Legacy HTTP harness errors use fixed messages, never exception text or tracebacks. The optional chat UI reads only its named HTML file under the repository frontend. Never mount the frontend source directory as static files.
