import http.client
import os
import signal
import socket
import subprocess
import sys
import time

import pytest


@pytest.mark.skipif(os.name == "nt", reason="SIGINT subprocess delivery requires POSIX")
def test_ctrl_c_closes_open_event_stream(tmp_path):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]

    code = """
import runpy
import sys
from pathlib import Path
from backend.settings import settings

settings.base_dir = Path(sys.argv[1])
settings.playlist_file = settings.base_dir / "playlist.json"
settings.covers_dir = settings.base_dir / "covers"
runpy.run_module("server", run_name="__main__")
"""
    process = subprocess.Popen(
        [sys.executable, "-c", code, str(tmp_path)],
        env={**os.environ, "MRV_WEB_PORT": str(port), "MRV_LAN_HOST": ""},
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        deadline = time.monotonic() + 5
        while True:
            try:
                connection.connect()
                break
            except ConnectionRefusedError:
                if time.monotonic() >= deadline or process.poll() is not None:
                    raise
                time.sleep(0.05)
        connection.request("GET", "/api/events")
        with connection.getresponse() as response:
            assert response.status == 200
            assert response.readline().startswith(b"data:")
            process.send_signal(signal.SIGINT)
            _, errors = process.communicate(timeout=5)
            assert process.returncode == 0
            assert b"Traceback" not in errors
            assert b"timeout graceful shutdown exceeded" not in errors
    finally:
        connection.close()
        if process.poll() is None:
            process.kill()
            process.communicate()
