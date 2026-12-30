"""Validate data again at the UI boundary. No Anki collection access here."""

import hashlib
import hmac
import json
import os
import re
from pathlib import Path, PureWindowsPath


def pipe_name():
    account = os.environ.get("USERPROFILE", str(Path.home())).lower().encode("utf-8")
    return "dsh-anki-panel-v1-" + hashlib.sha256(account).hexdigest()[:16]


def parse(data):
    if not isinstance(data, dict) or type(data.get("v")) is not int or data["v"] != 1:
        return None
    op, parent, pid = (data.get(key) for key in ("op", "parent", "pid"))
    if any(type(p) is not int or not 0 < p < 2**32 for p in (parent, pid)):
        return None
    if op in ("cover", "release", "detach"):
        return op, parent, pid, None
    if op == "quit":
        token = data.get("token")
        if "token" in data and (not isinstance(token, str) or not re.fullmatch(
                r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", token)):
            return None
        return op, parent, pid, token
    rect = data.get("rect")
    if op != "place" or not isinstance(rect, list) or len(rect) != 6:
        return None
    if not all(type(i) is int and 0 <= i <= 32768 for i in rect):
        return None
    x, y, w, h, vw, vh = rect
    if w < 230 or h < 180 or x + w > vw or y + h > vh:
        return None
    return op, parent, pid, tuple(rect)


def unpack(data):
    """v1 is the DSH pipe. v2 wraps exactly one signed, bounded v1 frame."""
    if not isinstance(data, dict):
        return None
    node = None
    if data.get("v") == 2:
        body, mac = data.get("frame"), data.get("mac")
        if (type(data["v"]) is not int or not isinstance(body, str) or len(body) > 512
                or not isinstance(mac, str) or not re.fullmatch("[0-9a-f]{64}", mac)):
            return None
        try:
            root = Path(os.environ["LOCALAPPDATA"]) / "DSH-Anki" / "codex"
            config = json.loads((root / "bridge.json").read_text(encoding="utf-8-sig"))
            key = config["key"]
            node = PureWindowsPath(config["node"])
            if (not node.is_absolute() or node.name.lower() != "node.exe"
                    or not re.fullmatch("[0-9a-f]{64}", key)):
                return None
            digest = hmac.new(bytes.fromhex(key), body.encode(), "sha256").hexdigest()
            if not hmac.compare_digest(digest, mac):
                return None
            data = json.loads(body)
        except (OSError, ValueError, KeyError, TypeError):
            return None
    result = parse(data)
    if result:
        if node and result[0] == "place":
            x, y, w, h, vw, vh = result[3]
            if x or y or w != vw or not 20 <= vh - h <= 220:
                return None
        return result, node, data.get("take") is True
    return None


def codex_rect(rect, client):
    """The desktop browser is bottom-right aligned. The footer stays clickable."""
    _, _, w, h, _, vh = rect
    left, top, cw, ch = client
    pad = max(3, round((vh - h) / 10))
    if w > cw + pad or vh > ch + pad:
        return None
    return left + cw - w + pad, top + ch - vh + pad, w - pad, h - pad


def to_screen(rect, client):
    """Map both edges to physical pixels. This also handles negative monitor origins."""
    x, y, w, h, vw, vh = rect
    left, top, cw, ch = client
    x1, x2 = round(x * cw / vw), round((x + w) * cw / vw)
    y1, y2 = round(y * ch / vh), round((y + h) * ch / vh)
    return left + x1, top + y1, x2 - x1, y2 - y1
