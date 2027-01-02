"""
ZONOS3-Mini on an Apple Silicon Mac, as a drop-in for the Kokoro service: the
same /health and /speak as tts/server.py, so TTS_URL or TTS_PORT switches to it.

    python3.12 -m venv tts/zonos/.venv
    tts/zonos/.venv/bin/pip install -r tts/zonos/requirements.txt
    tts/zonos/.venv/bin/hf download mlx-community/ZONOS3-Mini --local-dir tts/zonos/model
    tts/zonos/.venv/bin/python tts/zonos/server.py

It speaks in one of the model's own voices, or in one made from a recording:
/embed turns a recording into 192 numbers, and /speak takes them back as
`speaker`. Nothing of a recording is kept here. Apache 2.0 weights.
"""
import ast, io, json, os, pathlib, queue, subprocess, sys, tempfile, threading, time, wave
from concurrent.futures import Future
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np

HERE = pathlib.Path(__file__).parent
DATA = pathlib.Path(os.environ.get("ZONOS_DIR", HERE))
PORT = int(os.environ.get("TTS_PORT", "8790"))
VOICE = os.environ.get("TTS_VOICE", "imogen")
SPEED = float(os.environ.get("TTS_SPEED", "1.0"))
# The openers the agent says all the time, kept in one place: tts/server.py.
WARM = next(ast.literal_eval(n.value) for n in ast.parse((HERE.parent / "server.py").read_text()).body
            if isinstance(n, ast.Assign) and n.targets[0].id == "WARM_PHRASES")
CACHE: dict = {}
# MLX keeps its GPU stream per thread, so the main thread does all the speaking.
JOBS: queue.Queue = queue.Queue()


def on_gpu(work, *args):
    done: Future = Future()
    JOBS.put((done, work, args))
    return done.result(timeout=120)


def start():
    global MODEL
    from mlx_audio.tts import load
    MODEL = load(str(DATA / "model"))
    if VOICE not in MODEL.voices:
        raise SystemExit(f"no voice called {VOICE}; built in: {', '.join(MODEL.voices)}")


def synth(text, voice, speed):
    """`voice` is a name or 192 numbers. Another engine's name ("af_heart") gets this engine's usual voice."""
    own = isinstance(voice, list)
    if not own and voice not in MODEL.voices:
        voice = VOICE
    source = {"speaker_embedding": np.asarray(voice, np.float32)} if own else {"voice": voice}
    key = (text, tuple(voice) if own else voice, round(speed, 2))
    if key not in CACHE:
        audio = np.concatenate([np.array(r.audio, np.float32).reshape(-1) for r in MODEL.generate(text=text, speed=speed, **source)])
        loud = np.flatnonzero(np.abs(audio) > 0.004)
        if len(loud):  # the silence at each end stacks up into a gap between sentences
            pad = int(0.02 * MODEL.sample_rate)
            audio = audio[max(0, loud[0] - pad):loud[-1] + pad * 2]
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(MODEL.sample_rate)
            w.writeframes((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())
        if len(CACHE) >= 300:
            CACHE.pop(next(iter(CACHE)))
        CACHE[key] = buf.getvalue()
    return CACHE[key]


def embed(recording: bytes):
    """192 numbers that carry the voice, from 10 to 60 seconds of one person."""
    with tempfile.TemporaryDirectory() as tmp:
        raw, clean = f"{tmp}/raw", f"{tmp}/clean.wav"
        pathlib.Path(raw).write_bytes(recording)
        # Rumble and the silence before speech out, level evened.
        made = subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", raw, "-t", "60", "-ac", "1", "-ar", str(MODEL.sample_rate), "-af",
                               "highpass=f=70,silenceremove=start_periods=1:start_threshold=-45dB,loudnorm=I=-20", clean], timeout=60)
        if made.returncode:
            raise ValueError("That file couldn't be read as a recording.")
        with wave.open(clean) as w:
            if w.getnframes() / w.getframerate() < 8:
                raise ValueError("That was too short or too quiet. Record at least 10 seconds.")
        return np.asarray(MODEL.extract_speaker_embedding(clean), np.float32).reshape(-1).tolist()


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, body=b"", kind="application/json", **extra):
        self.send_response(code)
        for k, v in {"content-type": kind, "content-length": str(len(body)), **extra}.items():
            self.send_header(k, v)
        self.end_headers(); self.wfile.write(body)

    def do_GET(self):
        if not self.path.startswith("/health"):
            return self.reply(404)
        self.reply(200, json.dumps({"ok": True, "device": "mlx", "engine": "zonos3-mini", "voice": VOICE, "speed": SPEED, "cached": len(CACHE)}).encode())

    def do_POST(self):
        if self.path == "/embed":
            size = int(self.headers.get("content-length", "0"))
            try:
                if not 0 < size < 10_000_000:
                    raise ValueError("That file is too big, or empty.")
                return self.reply(200, json.dumps({"speaker": on_gpu(embed, self.rfile.read(size))}).encode())
            except ValueError as e:
                return self.reply(400, str(e).encode(), "text/plain")
            except Exception as e:  # noqa: BLE001
                print(f"[zonos] error: {e}", file=sys.stderr, flush=True)
                return self.reply(500)
        if not self.path.startswith("/speak"):
            return self.reply(404)
        try:
            ask = json.loads(self.rfile.read(int(self.headers.get("content-length", "0"))) or b"{}")
            text = (ask.get("text") or "").strip()[:1000]
            own = ask.get("speaker")
            if not text or (own is not None and not (isinstance(own, list) and len(own) == 192)):
                return self.reply(400)
            began = time.time()
            wav = on_gpu(synth, text, own or ask.get("voice"), float(ask.get("speed") or SPEED))
            self.reply(200, wav, "audio/wav", **{"x-generation-ms": str(int((time.time() - began) * 1000))})
        except Exception as e:  # noqa: BLE001: one bad line must not end the service
            print(f"[zonos] error: {e}", file=sys.stderr, flush=True)
            self.reply(500)

    def log_message(self, *_):
        pass


if __name__ == "__main__":
    start()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print(f"[zonos] {VOICE} on http://127.0.0.1:{PORT}", flush=True)
    todo = list(WARM)
    while True:
        try:
            # The usual openers are made while nobody is waiting.
            done, work, args = JOBS.get(block=not todo)
        except queue.Empty:
            synth(todo.pop(), VOICE, SPEED)
            continue
        try:
            done.set_result(work(*args))
        except Exception as e:  # noqa: BLE001
            done.set_exception(e)
