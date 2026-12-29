"""Insert an unsent draft in a new Herdr agent terminal."""

import json
import os
import re
import select
import signal
import struct
import subprocess
import time


BRACKETED_MODE = re.compile(rb"\x1b\[\?2004([hl])")


def _terminal_state(address, deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise RuntimeError("The agent input wasn't ready in time.")
    result = subprocess.run(["hc", "get", address, "--json"], capture_output=True, text=True,
                            timeout=remaining)
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "Herdr could not read the new terminal.")
    return json.loads(result.stdout)


def prefill_draft(address, text):
    """Send one bracketed paste, with no submit key, to an idle new agent."""
    import fcntl
    import pty
    import termios

    if not address or not text:
        raise RuntimeError("chat draft requires --terminal and --body.")
    text = text.replace("\r\n", "\n")
    if re.search(r"[\x00-\x08\x0b-\x1f\x7f]", text):
        raise RuntimeError("Draft contains terminal control characters.")
    payload = b"\x1b[200~" + (text.rstrip("\n") + "\n\n").encode() + b"\x1b[201~"
    deadline = time.monotonic() + 4
    while True:
        info = _terminal_state(address, deadline)
        status = (info.get("status") or {}).get("state")
        if info.get("state") != "live" or info.get("turn") != 0 or status == "blocked":
            return {"inserted": False}
        if status == "idle":
            break
        time.sleep(0.15)

    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.execlp("hc", "hc", "attach", address)
        finally:
            os._exit(127)
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", info["rows"], info["cols"], 0, 0))
        output = b""
        while time.monotonic() < deadline:
            if not select.select([fd], [], [], max(0, deadline - time.monotonic()))[0]:
                break
            output = (output + os.read(fd, 8192))[-65536:]
            modes = BRACKETED_MODE.findall(output)
            if modes and modes[-1] == b"h":
                current = _terminal_state(address, deadline)
                if current.get("state") != "live" or current.get("turn") != 0 \
                        or (current.get("status") or {}).get("state") != "idle":
                    return {"inserted": False}
                # Wait briefly for the attach client to forward the input before detaching.
                while payload:
                    payload = payload[os.write(fd, payload):]
                time.sleep(0.2)
                return {"inserted": True}
        return {"inserted": False}
    finally:
        os.close(fd)
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        os.waitpid(pid, 0)
