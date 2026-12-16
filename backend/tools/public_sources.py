"""Small bounded reads for synchronous research tools dispatched by LangChain."""
import http.client
import json
import threading
import time
from urllib.parse import urlencode

MAX_BYTES = 8 * 1024 * 1024
_NCBI_LOCK = threading.Lock()
_next_ncbi_read = 0.0


def _pace_ncbi():
    global _next_ncbi_read
    with _NCBI_LOCK:
        time.sleep(max(0, _next_ncbi_read - time.monotonic()))
        _next_ncbi_read = time.monotonic() + 0.4


def read(host: str, path: str, params: dict) -> bytes:
    if host.endswith(".ncbi.nlm.nih.gov"):
        _pace_ncbi()
    connection = http.client.HTTPSConnection(host, timeout=10)
    try:
        target = f"{path}?{urlencode(params)}" if params else path
        connection.request("GET", target, headers={
            "User-Agent": "RadSysX (https://github.com/TerminallyLazy/RadSysX)",
        })
        with connection.getresponse() as response:
            if response.status == 404 and host == "api.fda.gov":
                return b'{"results":[]}'
            if response.status != 200:
                raise ValueError("Source unavailable.")
            payload = response.read(MAX_BYTES + 1)
            if len(payload) > MAX_BYTES:
                raise ValueError("Source exceeded the response limit.")
            return payload
    except (OSError, http.client.HTTPException):
        raise ValueError("Source unavailable.") from None
    finally:
        connection.close()


def read_json(host: str, path: str, params: dict) -> dict:
    data = json.loads(read(host, path, params))
    if not isinstance(data, dict) or "error" in data:
        raise ValueError("Source returned an invalid response.")
    return data
