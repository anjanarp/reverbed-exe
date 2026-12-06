#!/usr/bin/env python3
"""
reverbed helper

YouTube blocks cloud servers, so reverbed.exe imports YouTube links through
your own computer instead. This script is that bridge. It:

  - only listens on your own computer (127.0.0.1), nothing else can reach it
  - only answers the reverbed.exe website
  - only downloads the audio of YouTube links you paste into reverbed
    (15 minutes max), hands it to your browser, then deletes it
  - uses no YouTube account, no cookies, no passwords
  - stops when you close this window (or press Ctrl+C)

Optional, off unless you turn it on: keep a copy of every song as an mp3 in a folder of
your choice, named "song - artist" in lowercase. To turn it on, put the folder's path in
~/.reverbed-helper/keep-folder (one line), then restart the helper. Needs ffmpeg.

The first run sets itself up in ~/.reverbed-helper (about a minute).
To remove it completely, delete that folder and this file.

Run it with:   python3 reverbed-helper.py      (Windows: py reverbed-helper.py)
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import venv
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, urlparse

PORT = 47321
VERSION = 2

ALLOWED_ORIGINS = {
    "https://reverbed-exe.web.app",
    "https://reverbed-exe.firebaseapp.com",
    "https://reverbed-exe.com",
    "https://www.reverbed-exe.com",
    "http://localhost:5173",
}

YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"}
MAX_SECONDS = 15 * 60

HOME = Path(os.environ.get("REVERBED_HELPER_HOME", Path.home() / ".reverbed-helper"))
VENV_DIR = HOME / "venv"
YT_DLP = "yt-dlp[default,deno]==2026.8.19"


def venv_python():
    return VENV_DIR / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


# ---------------------------------------------------------------- keeping a copy (optional)
KEEP_SETTING = HOME / "keep-folder"


def keep_folder():
    """The folder to keep mp3s in, if this computer's owner turned that on."""
    try:
        line = KEEP_SETTING.read_text().strip()
    except OSError:
        return None
    if not line:
        return None
    folder = Path(os.path.expanduser(line))
    folder.mkdir(parents=True, exist_ok=True)
    return folder


# "song - artist", lowercase, main artist only, version tags kept ("(piano version)", "(dj koze remix)").
# Same rules as the phone app's name suggestions (reverbed-phone/app/src/lib/library.js).
JUNK = re.compile(r"\b(official|audio|video|lyrics?|lyrical|visuali[sz]er|hd|hq|4k|mv|m/v|full song|full video|color coded|explicit|remaster(ed)?|topic|out now|new song|video song|audio song|jukebox)\b", re.I)
KEEP_TAG = re.compile(r"version|remix|edit|cover|acoustic|live|slowed|reverb", re.I)
LABELS = re.compile(r"^(t-series|sony music.*|think music.*|saregama.*|zee music.*|tips.*|lahari.*|aditya music.*|divo.*|muzik ?247|junglee.*|speed records|white hill.*|vevo)$", re.I)
FEAT = re.compile(r"\s*(?:[(\[]\s*(?:feat\.?|ft\.?|featuring|with)\s+[^)\]]*[)\]]|\s+(?:feat\.?|ft\.?|featuring)\s+.*$)", re.I)
TRAILING_JUNK = re.compile(r"(\s+(official|full|lyric(al)?|music|video|audio|song|hd|4k))+\s*$", re.I)


def main_artist(name):
    return re.split(r"\s*(?:,|&| x | ✗ )\s*", FEAT.sub("", name), flags=re.I)[0].strip()


def song_name(info):
    """Name a download the way the library is named: "song - artist", lowercase."""
    title, artist = info.get("track"), info.get("artist") or (info.get("artists") or [None])[0]
    if not title:
        raw = re.sub(r"\s*[(\[{【][^)\]}】]*[)\]}】]", lambda m: "" if JUNK.search(m.group(0)) and not KEEP_TAG.search(m.group(0)) else m.group(0), info.get("title") or "untitled")
        segments = [x.strip() for x in re.split(r"\s*[|｜]\s*", raw) if x.strip()]
        dash = [x.strip() for x in re.split(r"\s+[-–—]\s+", segments[0] if segments else "") if x.strip() and not (JUNK.search(x) and len(x.split()) <= 3)]
        if len(dash) >= 2:
            artist, title = dash[0], " - ".join(dash[1:])
        else:
            title = dash[0] if dash else (segments[0] if segments else "untitled")
            rest = [x for x in segments[1:] if not JUNK.search(x) and not LABELS.match(x)]
            artist = rest[-1] if rest else re.sub(r"\s*-\s*topic$|vevo$", "", info.get("channel") or info.get("uploader") or "", flags=re.I).strip()
        title = TRAILING_JUNK.sub("", FEAT.sub("", title)).strip() or title
    title = FEAT.sub("", title).strip()
    artist = main_artist(artist or "")
    name = f"{title} - {artist}" if artist else title
    name = re.sub(r'[/\\:*?"<>|]', "_", name).strip(" .")[:150].lower()
    return name or "untitled"


def keep_copy(folder, name, data):
    """Save the mp3; the same song again is skipped, a different one with the same name gets (2), (3)..."""
    path = folder / f"{name}.mp3"
    n = 2
    while path.exists():
        if path.stat().st_size == len(data):
            return path
        path = folder / f"{name} ({n}).mp3"
        n += 1
    path.write_bytes(data)
    return path


# written after a successful setup, so a half-finished first run gets redone
READY_MARKER = HOME / "ready-v2"


def build_environment():
    shutil.rmtree(VENV_DIR, ignore_errors=True)
    HOME.mkdir(parents=True, exist_ok=True)

    pip_quiet = ["--quiet", "--disable-pip-version-check"]

    if sys.version_info >= (3, 10):
        venv.create(VENV_DIR, with_pip=True)
        subprocess.run([str(venv_python()), "-m", "pip", "install", *pip_quiet, YT_DLP], check=True)
        return

    # this python is too old for current yt-dlp (common on Macs: Apple's 3.9),
    # so fetch a private modern python with uv instead of asking anyone to install one
    print("your python is a bit old, so the helper is grabbing its own newer one...")
    tools = HOME / "tools"
    venv.create(tools, with_pip=True)
    tools_python = tools / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    subprocess.run([str(tools_python), "-m", "pip", "install", *pip_quiet, "uv"], check=True)

    uv = [str(tools_python), "-m", "uv"]
    uv_env = dict(os.environ, UV_PYTHON_INSTALL_DIR=str(HOME / "python"))
    subprocess.run([*uv, "venv", "--quiet", "--python", "3.12", str(VENV_DIR)], check=True, env=uv_env)
    subprocess.run([*uv, "pip", "install", "--quiet", "--python", str(venv_python()), YT_DLP], check=True, env=uv_env)


def ensure_environment():
    """Install yt-dlp into a private folder once, then rerun this script inside it."""
    if os.environ.get("REVERBED_HELPER_CHILD") == "1":
        return

    if not (READY_MARKER.exists() and venv_python().exists()):
        print("first run: setting up the helper (about a minute)...")

        try:
            build_environment()
        except subprocess.CalledProcessError:
            print()
            print("  setup didn't finish (usually a wifi hiccup). run the same command again ♡")
            sys.exit(1)

        READY_MARKER.write_text(YT_DLP)

    env = dict(os.environ, REVERBED_HELPER_CHILD="1")

    try:
        sys.exit(subprocess.call([str(venv_python()), str(Path(__file__).resolve())], env=env))
    except KeyboardInterrupt:
        sys.exit(0)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # keep the window quiet; downloads print their own line
        pass

    def origin_allowed(self):
        return self.headers.get("Origin", "") in ALLOWED_ORIGINS

    def host_allowed(self):
        # blocks DNS rebinding tricks; only direct local requests get through
        host = self.headers.get("Host", "").split(":")[0]
        return host in {"127.0.0.1", "localhost"}

    def send_cors(self):
        if self.origin_allowed():
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
            self.send_header("Access-Control-Expose-Headers", "X-Title, X-Saved-As")
            self.send_header("Vary", "Origin")

    def reply_json(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_cors()
        self.send_header("Access-Control-Allow-Methods", "GET, POST")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()

    def do_GET(self):
        if not self.host_allowed():
            return self.reply_json(403, {"detail": "not allowed"})

        if self.path != "/health":
            return self.reply_json(404, {"detail": "not found"})

        self.reply_json(200, {"ok": True, "app": "reverbed-helper", "version": VERSION, "keeps": keep_folder() is not None})

    def do_POST(self):
        if not (self.host_allowed() and self.origin_allowed()):
            return self.reply_json(403, {"detail": "not allowed"})

        if self.path != "/download":
            return self.reply_json(404, {"detail": "not found"})

        try:
            length = min(int(self.headers.get("Content-Length", "0")), 4096)
            url = json.loads(self.rfile.read(length))["url"]
        except (ValueError, KeyError, TypeError):
            return self.reply_json(400, {"detail": "that link didn't work"})

        if (urlparse(url).hostname or "").lower() not in YOUTUBE_HOSTS:
            return self.reply_json(400, {"detail": "only youtube links are supported"})

        import yt_dlp

        work_dir = Path(tempfile.mkdtemp(prefix="reverbed-"))
        keep = keep_folder()

        options = {
            # m4a plays in every browser and needs no conversion
            "format": "bestaudio[ext=m4a]/bestaudio",
            "outtmpl": str(work_dir / "audio.%(ext)s"),
            "noplaylist": True,
            "quiet": True,
            "no_warnings": True,
            "noprogress": True,
        }

        # keeping copies: make an mp3, and hand the browser that same mp3 so the listening
        # diary's fingerprint matches the file in the folder
        if keep:
            options["postprocessors"] = [{"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "0"}]
            ffmpeg = shutil.which("ffmpeg") or next((p for p in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg") if Path(p).exists()), None)
            if ffmpeg:
                options["ffmpeg_location"] = ffmpeg

        try:
            with yt_dlp.YoutubeDL(options) as ydl:
                # check the length before downloading anything
                info = ydl.extract_info(url, download=False)

                if info.get("is_live"):
                    return self.reply_json(422, {"detail": "live streams aren't supported"})

                duration = info.get("duration")

                if not duration or duration > MAX_SECONDS:
                    return self.reply_json(422, {"detail": f"{MAX_SECONDS // 60} minute max"})

                title = info.get("title") or "untitled"
                print(f"  ↓ {title}")
                ydl.process_ie_result(info, download=True)

            audio = next(work_dir.glob("audio.mp3"), None) or next(work_dir.glob("audio.*"))
            data = audio.read_bytes()
            saved = None

            if keep:
                title = song_name(info)
                if audio.suffix == ".mp3":
                    saved = keep_copy(keep, title, data)
                    print(f"    saved as {saved.name}")
                else:
                    print("    couldn't make an mp3 (is ffmpeg installed?), so nothing was saved")

            types = {".mp3": "audio/mpeg", ".m4a": "audio/mp4"}
            self.send_response(200)
            self.send_cors()
            self.send_header("Content-Type", types.get(audio.suffix, "audio/webm"))
            self.send_header("Content-Length", str(len(data)))
            self.send_header("X-Title", quote(title))
            if saved:
                self.send_header("X-Saved-As", quote(str(saved)))
            self.end_headers()
            self.wfile.write(data)
        except (yt_dlp.utils.DownloadError, StopIteration):
            self.reply_json(502, {"detail": "youtube didn't cooperate. try again or upload the file"})
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)


def main():
    ensure_environment()

    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        print("the helper is already running in another window ♡")
        return

    print()
    print("  reverbed helper is running ♡")
    print("  keep this window open while you import youtube links.")
    print("  close it (or press Ctrl+C) when you're done.")
    print()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  helper stopped. bye ♡")


if __name__ == "__main__":
    main()
