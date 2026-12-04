#!/usr/bin/env python3
# Collects Teams' desktop notifications for the Teams Chat Notifications mod, standard library only.
# Listens to the session bus with busctl, keeps the ones that mention Teams, and appends
# them as JSON lines to <data dir>/notifications.jsonl. A notification's picture (Chrome sends
# the sender's photo) is saved as <data dir>/avatars/<hash>.png. One copy runs at a time (a lock
# in the same folder), and it stops by itself once Herdr is no longer running.
# Usage: watch.py <data dir>
import fcntl
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import zlib
from urllib.parse import unquote, urlparse

KEEP = 300
TRIM_AT = 400
HERDR_CHECK_S = 60
MATCH = "type='method_call',interface='org.freedesktop.Notifications',member='Notify'"


def plain(text):
    text = re.sub(r"<[^>]+>", "", text or "")
    for code, char in (("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&#39;", "'"), ("&apos;", "'"), ("&amp;", "&")):
        text = text.replace(code, char)
    return text.strip()


def png(width, height, rowstride, channels, pixels):
    rows = b"".join(b"\0" + bytes(pixels[y * rowstride:y * rowstride + width * channels]) for y in range(height))

    def chunk(kind, data):
        return len(data).to_bytes(4, "big") + kind + data + zlib.crc32(kind + data).to_bytes(4, "big")

    header = width.to_bytes(4, "big") + height.to_bytes(4, "big") + bytes([8, 6 if channels == 4 else 2, 0, 0, 0])
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


# The picture as PNG or JPEG bytes: raw pixels in a hint, or a file named by a hint or the icon.
def picture_bytes(icon, hints):
    for key in ("image-data", "image_data", "icon_data"):
        found = hints.get(key, {}).get("data")
        if found:
            width, height, rowstride, _alpha, bits, channels, pixels = found
            if bits == 8 and channels in (3, 4) and len(pixels) >= rowstride * (height - 1) + width * channels:
                return png(width, height, rowstride, channels, pixels), ".png"
    for path in (hints.get("image-path", {}).get("data"), hints.get("image_path", {}).get("data"), icon):
        if not path:
            continue
        if path.startswith("file://"):
            path = unquote(urlparse(path).path)
        ext = os.path.splitext(path)[1].lower()
        if os.path.isabs(path) and ext in (".png", ".jpg", ".jpeg") and os.path.isfile(path):
            with open(path, "rb") as f:
                return f.read(), ext
    return None


# Saved under its content's hash, so a new photo gets a new name (Herdr keeps an image by name).
def save_picture(folder, icon, hints):
    found = picture_bytes(icon, hints)
    if not found:
        return None
    data, ext = found
    name = hashlib.sha1(data).hexdigest()[:16] + ext
    avatars = os.path.join(folder, "avatars")
    os.makedirs(avatars, exist_ok=True)
    path = os.path.join(avatars, name)
    if not os.path.exists(path):
        with open(path, "wb") as f:
            f.write(data)
    # image() reads paths from Herdr's home: data/<mod>/avatars/<name>.
    return os.path.relpath(path, os.path.dirname(os.path.dirname(folder)))


# Pictures no kept message points to any more.
def drop_unused_pictures(folder, kept):
    avatars = os.path.join(folder, "avatars")
    if not os.path.isdir(avatars):
        return
    used = "".join(kept)
    for name in os.listdir(avatars):
        if name not in used:
            os.remove(os.path.join(avatars, name))


def herdr_running():
    return subprocess.run(["pgrep", "-x", "herdr-app"], stdout=subprocess.DEVNULL).returncode == 0


def main():
    folder = sys.argv[1]
    os.makedirs(folder, exist_ok=True)
    lock = open(os.path.join(folder, "watch.lock"), "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return  # another copy is already listening
    out_path = os.path.join(folder, "notifications.jsonl")
    monitor = subprocess.Popen(
        ["busctl", "--user", "monitor", "--json=short", "--match", MATCH],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
    )

    def stop_with_herdr():
        while True:
            time.sleep(HERDR_CHECK_S)
            if not herdr_running():
                monitor.terminate()
                return

    threading.Thread(target=stop_with_herdr, daemon=True).start()
    written = 0
    for line in monitor.stdout:
        try:
            message = json.loads(line)
            app, _id, icon, summary, body, _actions, hints, _timeout = message["payload"]["data"]
        except (ValueError, KeyError, TypeError):
            continue
        # GNOME Shell passes each notification on again, marked with its sender.
        if "x-shell-sender" in hints:
            continue
        entry = hints.get("desktop-entry", {}).get("data", "")
        body = plain(body)
        if "teams" not in f"{app} {summary} {body} {entry}".lower():
            continue
        # Browsers start the body with the site's name: that line isn't the message.
        lines = [l for l in body.split("\n") if l.strip()]
        if lines and re.fullmatch(r"\s*teams\.((microsoft|live)\.com|cloud\.microsoft)\S*\s*", lines[0]):
            lines = lines[1:]
        record = {
            "at": int(time.time() * 1000),
            "app": app,
            "from": plain(summary),
            "text": "\n".join(lines),
        }
        try:
            avatar = save_picture(folder, icon, hints)
        except (OSError, ValueError, TypeError):
            avatar = None
        if avatar:
            record["avatar"] = avatar
        with open(out_path, "a") as f:
            f.write(json.dumps(record) + "\n")
        written += 1
        if written % 50 == 0:
            with open(out_path) as f:
                kept = f.readlines()
            if len(kept) > TRIM_AT:
                with open(out_path, "w") as f:
                    f.writelines(kept[-KEEP:])
                drop_unused_pictures(folder, kept[-KEEP:])


if __name__ == "__main__":
    main()
