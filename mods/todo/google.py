#!/usr/bin/env python3
# Google sign-in for the Todo mod, standard library only.
#   auth     opens the browser once, keeps the refresh token in ~/.config/herdr-todo/token.json
#   token    prints {"access_token", "expires_at"}, refreshing it when it's old
#   signout  forgets the token
# Exit codes: 2 no client_secret.json, 3 not signed in, 1 anything else (message on stderr).
import base64
import hashlib
import http.server
import json
import os
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

DIR = os.path.expanduser("~/.config/herdr-todo")
CLIENT = os.path.join(DIR, "client_secret.json")
TOKEN = os.path.join(DIR, "token.json")
SCOPE = "https://www.googleapis.com/auth/tasks"
TOKEN_URL = "https://oauth2.googleapis.com/token"
SIGN_IN_WAIT_S = 300


def fail(code, message):
    print(message, file=sys.stderr)
    sys.exit(code)


def client():
    try:
        with open(CLIENT) as f:
            data = json.load(f)
    except FileNotFoundError:
        fail(2, f"No {CLIENT}.")
    except ValueError:
        fail(2, f"{CLIENT} is not valid JSON.")
    found = data.get("installed") or data.get("web") or data
    if "client_id" not in found or "client_secret" not in found:
        fail(2, f"{CLIENT} has no client_id and client_secret.")
    return found["client_id"], found["client_secret"]


def post(fields):
    request = urllib.request.Request(TOKEN_URL, data=urllib.parse.urlencode(fields).encode(), method="POST")
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.load(response)
    except urllib.error.HTTPError as e:
        body = e.read().decode(errors="replace")
        # A revoked or expired refresh token means signing in again.
        if "invalid_grant" in body:
            fail(3, "Google sign-in expired. Sign in again.")
        fail(1, f"Google refused: {body[:300]}")
    except urllib.error.URLError as e:
        fail(1, f"Cannot reach Google: {e.reason}")


# Only this user can read the token.
def save(token):
    os.makedirs(DIR, mode=0o700, exist_ok=True)
    fd = os.open(TOKEN, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(token, f)


def auth():
    client_id, client_secret = client()
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(16)
    result = {}

    class Answer(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            if query.get("state", [None])[0] != state:
                self.send_response(404)
                self.end_headers()
                return
            result.update({key: values[0] for key, values in query.items()})
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            done = "Signed in." if "code" in result else "Sign-in was cancelled."
            self.wfile.write(f"<p style='font-family:sans-serif'>{done} You can close this tab and go back to Herdr.</p>".encode())

        def log_message(self, *_args):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Answer)
    server.timeout = 5
    redirect = f"http://127.0.0.1:{server.server_port}"
    url = "https://accounts.google.com/o/oauth2/v2/auth?" + urllib.parse.urlencode({
        "client_id": client_id,
        "redirect_uri": redirect,
        "response_type": "code",
        "scope": SCOPE,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "state": state,
        "access_type": "offline",
        "prompt": "consent",
    })
    try:
        subprocess.Popen(["xdg-open", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        webbrowser.open(url)
    deadline = time.time() + SIGN_IN_WAIT_S
    while not result and time.time() < deadline:
        server.handle_request()
    server.server_close()
    if "code" not in result:
        fail(1, "Sign-in was cancelled." if result else "Sign-in timed out.")
    token = post({
        "code": result["code"],
        "client_id": client_id,
        "client_secret": client_secret,
        "redirect_uri": redirect,
        "grant_type": "authorization_code",
        "code_verifier": verifier,
    })
    token["expires_at"] = time.time() + token.get("expires_in", 3600)
    save(token)
    print(json.dumps({"access_token": token["access_token"], "expires_at": token["expires_at"]}))


def token():
    client_id, client_secret = client()
    try:
        with open(TOKEN) as f:
            saved = json.load(f)
    except (FileNotFoundError, ValueError):
        fail(3, "Not signed in.")
    if saved.get("expires_at", 0) - 60 < time.time():
        if "refresh_token" not in saved:
            fail(3, "Not signed in.")
        fresh = post({
            "client_id": client_id,
            "client_secret": client_secret,
            "refresh_token": saved["refresh_token"],
            "grant_type": "refresh_token",
        })
        saved.update(fresh)
        saved["expires_at"] = time.time() + fresh.get("expires_in", 3600)
        save(saved)
    print(json.dumps({"access_token": saved["access_token"], "expires_at": saved["expires_at"]}))


def signout():
    try:
        os.remove(TOKEN)
    except FileNotFoundError:
        pass
    print("{}")


if __name__ == "__main__":
    commands = {"auth": auth, "token": token, "signout": signout}
    if len(sys.argv) != 2 or sys.argv[1] not in commands:
        fail(1, "usage: google.py auth|token|signout")
    commands[sys.argv[1]]()
