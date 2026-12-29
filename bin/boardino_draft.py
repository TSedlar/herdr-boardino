"""Insert an unsent draft in a new Herdr agent terminal."""

import json
import os
import re
import select
import signal
import struct
import subprocess
import sys
import time


BRACKETED_MODE = re.compile(rb"\x1b\[\?2004([hl])")
INPUT_SEPARATOR = "---\n\n"
STARTUP_TIMEOUT = 300
ATTACH_TIMEOUT = 4
PASTE_INTERVAL = 0.3
POLL_INTERVAL = 0.2


def _terminal_state(address, deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise RuntimeError("The agent input wasn't ready in time.")
    result = subprocess.run(["hc", "get", address, "--json"], capture_output=True, text=True,
                            timeout=remaining)
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "Herdr could not read the new terminal.")
    return json.loads(result.stdout)


def _is_unused(info):
    return info.get("state") == "live" and info.get("turn") == 0


def _is_idle(info):
    return (info.get("status") or {}).get("state") == "idle"


def wait_for_input(address, timeout=STARTUP_TIMEOUT):
    """Wait while the person answers startup prompts. Return None once the chat is used or closed."""
    deadline = time.monotonic() + timeout
    while True:
        info = _terminal_state(address, deadline)
        if not _is_unused(info):
            return None
        if _is_idle(info):
            return info
        time.sleep(POLL_INTERVAL)


def draft_pastes(text):
    """Claude Code hides a paste with three or more line breaks, so send the separator on its own."""
    text = text.replace("\r\n", "\n")
    if re.search(r"[\x00-\x08\x0b-\x1f\x7f]", text):
        raise RuntimeError("Draft contains terminal control characters.")
    return [b"\x1b[200~" + part.encode() + b"\x1b[201~" for part in (text.rstrip("\n") + "\n\n", INPUT_SEPARATOR)]


def prefill_in_background(address, text):
    """Keep waiting for the agent after the dashboard view that started it closes."""
    if not address or not text:
        raise RuntimeError("chat draft requires --terminal and --body.")
    draft_pastes(text)
    subprocess.Popen([sys.executable, __file__, address, text], start_new_session=True,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return {"waiting": True}


def prefill_draft(address, text):
    """Send bracketed pastes, with no submit key, to an idle new agent."""
    import fcntl
    import pty
    import termios

    pastes = draft_pastes(text)
    info = wait_for_input(address)
    if not info:
        return {"inserted": False}

    deadline = time.monotonic() + ATTACH_TIMEOUT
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
                if not _is_unused(current) or not _is_idle(current):
                    return {"inserted": False}
                # Wait briefly for the attach client to forward the input before detaching.
                for paste in pastes:
                    while paste:
                        paste = paste[os.write(fd, paste):]
                    time.sleep(PASTE_INTERVAL)
                return {"inserted": True}
        return {"inserted": False}
    finally:
        os.close(fd)
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        os.waitpid(pid, 0)


if __name__ == "__main__":
    prefill_draft(*sys.argv[1:])
