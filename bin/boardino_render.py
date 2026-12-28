"""Draws an HTML artifact with headless Chrome, as image tiles a Herdr mod can show."""

import base64
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

RENDER_DIR = "boardino-renders"
TILE_HEIGHT = 1200
MAX_PAGE_HEIGHT = 30000
SETTLE_SECONDS = 0.6
LAYOUT_VERSION = 1

MEASURE = """new Promise(done => setTimeout(() => done({
  height: Math.ceil(document.documentElement.getBoundingClientRect().height),
  links: [...document.querySelectorAll('a[href]')]
    .filter(link => /^https?:/.test(link.href))
    .flatMap(link => [...link.getClientRects()].map(box => ({
      url: link.href, x: box.x + scrollX, y: box.y + scrollY, w: box.width, h: box.height })))
}), %d))""" % int(SETTLE_SECONDS * 1000)


class Chrome:
    """A headless Chrome driven over --remote-debugging-pipe (NUL-separated JSON on fds 3 and 4)."""

    def __init__(self, binary, profile):
        child_in, self._write = os.pipe()
        self._read, child_out = os.pipe()
        command = [binary, "--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars",
                   "--remote-debugging-pipe", f"--user-data-dir={profile}", "about:blank"]
        shell = f'exec "$@" 3<&{child_in} 4>&{child_out}'
        self._process = subprocess.Popen(
            ["bash", "-c", shell, "chrome", *command], pass_fds=(child_in, child_out),
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        os.close(child_in)
        os.close(child_out)
        self._buffer = b""
        self._next_id = 0
        self._events = []
        self._session = None

    def attach(self):
        targets = self.call("Target.getTargets")["targetInfos"]
        page = next(target for target in targets if target["type"] == "page")
        self._session = self.call("Target.attachToTarget", targetId=page["targetId"], flatten=True)["sessionId"]

    def _message(self):
        while b"\0" not in self._buffer:
            chunk = os.read(self._read, 1 << 20)
            if not chunk:
                raise RuntimeError("Chrome closed before the page was drawn")
            self._buffer += chunk
        raw, self._buffer = self._buffer.split(b"\0", 1)
        return json.loads(raw)

    def call(self, method, **params):
        self._next_id += 1
        request = {"id": self._next_id, "method": method, "params": params}
        if self._session:
            request["sessionId"] = self._session
        os.write(self._write, json.dumps(request).encode() + b"\0")
        while True:
            message = self._message()
            if message.get("id") != self._next_id:
                self._events.append(message.get("method"))
                continue
            if "error" in message:
                raise RuntimeError(f"Chrome {method}: {message['error'].get('message')}")
            return message["result"]

    def wait_for(self, event):
        while event not in self._events:
            self._events.append(self._message().get("method"))

    def close(self):
        self._process.terminate()
        self._process.wait(timeout=10)
        os.close(self._write)
        os.close(self._read)


def chrome_binary():
    binary = next(filter(None, map(shutil.which, ("google-chrome", "chromium", "chromium-browser"))), None)
    if not binary:
        raise RuntimeError("Google Chrome or Chromium is needed to show HTML artifacts")
    return binary


def app_config_dir():
    configured = os.environ.get("HERDR_APP_CONFIG_DIR")
    if configured:
        return Path(configured)
    installed = [*Path("/mnt/c/Users").glob("*/.config/herdr-app/mods/boardino-dashboard"),
                 *Path.home().glob(".config/herdr-app/mods/boardino-dashboard")]
    if not installed:
        raise RuntimeError("no Herdr app config has boardino-dashboard installed; set HERDR_APP_CONFIG_DIR")
    return installed[0].parent.parent


def draw(html, width, scheme, folder):
    with tempfile.TemporaryDirectory(prefix="boardino-render-", ignore_cleanup_errors=True) as scratch:
        page = Path(scratch) / "page.html"
        page.write_text(html, encoding="utf-8-sig")
        chrome = Chrome(chrome_binary(), f"{scratch}/profile")
        try:
            chrome.attach()
            chrome.call("Page.enable")
            chrome.call("Emulation.setEmulatedMedia", features=[{"name": "prefers-color-scheme", "value": scheme}])
            chrome.call("Emulation.setDeviceMetricsOverride", width=width, height=900, deviceScaleFactor=1, mobile=False)
            chrome.call("Page.navigate", url=page.as_uri())
            chrome.wait_for("Page.loadEventFired")
            measured = chrome.call("Runtime.evaluate", expression=MEASURE, awaitPromise=True, returnByValue=True)
            layout = measured["result"]["value"]
            height = min(layout["height"], MAX_PAGE_HEIGHT)
            tiles = []
            for index, top in enumerate(range(0, height, TILE_HEIGHT)):
                tile_height = min(TILE_HEIGHT, height - top)
                shot = chrome.call("Page.captureScreenshot", format="png", captureBeyondViewport=True,
                                   clip={"x": 0, "y": top, "width": width, "height": tile_height, "scale": 1})
                name = f"{index}.png"
                (folder / name).write_bytes(base64.b64decode(shot["data"]))
                tiles.append({"name": name, "height": tile_height})
        finally:
            chrome.close()
    return {"width": width, "height": height, "tiles": tiles, "links": layout["links"]}


def render(artifact_id, html, width, scheme):
    """Returns tile paths relative to the Herdr app config, redrawing only when the page, width or theme changed."""
    digest = hashlib.sha256(f"{LAYOUT_VERSION}:{width}:{scheme}:{html}".encode()).hexdigest()[:16]
    renders = app_config_dir() / RENDER_DIR / artifact_id
    folder = renders / digest
    manifest = folder / "render.json"
    if not manifest.exists():
        shutil.rmtree(renders, ignore_errors=True)
        folder.mkdir(parents=True)
        manifest.write_text(json.dumps(draw(html, width, scheme, folder)))
    drawn = json.loads(manifest.read_text())
    for tile in drawn["tiles"]:
        tile["image"] = f"{RENDER_DIR}/{artifact_id}/{digest}/{tile.pop('name')}"
    return drawn
