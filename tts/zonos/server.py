"""
ZONOS3-Mini on an Apple Silicon Mac, as a drop-in for the Kokoro service: the
same /health and /speak as tts/server.py, so TTS_URL or TTS_PORT switches to it.

    python3.12 -m venv tts/zonos/.venv
    tts/zonos/.venv/bin/pip install -r tts/zonos/requirements.txt
    tts/zonos/.venv/bin/hf download mlx-community/ZONOS3-Mini --local-dir tts/zonos/model
    tts/zonos/.venv/bin/python tts/zonos/server.py

It speaks in one of the model's own voices, or in one made from a recording:
with "stream": true the sound is sent as it is made, so it starts in about
0.2 s instead of when the sentence is done. /embed turns a recording into 192 numbers, and /speak takes them back as
`speaker`. Nothing of a recording is kept here. Apache 2.0 weights.
"""
import ast, io, json, os, pathlib, queue, select, socket, struct, subprocess, sys, tempfile, threading, time, wave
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


def work_once(job):
    done, work, args = job
    try:
        done.set_result(work(*args))
    except Exception as e:  # noqa: BLE001
        done.set_exception(e)


def start():
    global MODEL
    from mlx_audio.tts import load
    MODEL = load(str(DATA / "model"))
    if VOICE not in MODEL.voices:
        raise SystemExit(f"no voice called {VOICE}; built in: {', '.join(MODEL.voices)}")


class Trim:
    """Drops the silence at each end, which stacks up into a gap between sentences. Sound may come in pieces."""
    LOUD = 0.004

    def __init__(self, rate):
        self.pad = int(0.02 * rate)
        self.held = np.zeros(0, np.float32)
        self.at = 0       # where `held` begins, in samples from the start
        self.until = None  # how far may be let out: just past the last sound so far

    def push(self, audio):
        self.held = np.concatenate([self.held, audio])
        loud = np.flatnonzero(np.abs(self.held) > self.LOUD)
        if len(loud):
            if self.until is None:
                self._drop(max(0, loud[0] - self.pad))
                loud = np.flatnonzero(np.abs(self.held) > self.LOUD)
            self.until = self.at + int(loud[-1]) + self.pad * 2
        elif self.until is None:
            self._drop(max(0, len(self.held) - self.pad))
            return self.held[:0]
        return self._drop(min(len(self.held), max(0, self.until - self.at)))

    def _drop(self, n):
        out, self.held = self.held[:n], self.held[n:]
        self.at += n
        return out


def pcm16(audio):
    return (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()


def wav_header(size):
    """Length not known yet: the largest there is, and the reader goes on until the end."""
    rate = MODEL.sample_rate
    return b"RIFF" + struct.pack("<I", min(size + 36, 0xFFFFFFFF)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16) + b"data" + struct.pack("<I", size)


def hung_up(connection):
    """The caller spoke over it, so nobody is waiting for the rest."""
    try:
        return bool(select.select([connection], [], [], 0)[0]) and connection.recv(1, socket.MSG_PEEK) == b""
    except OSError:
        return True


def asked_for(text, voice, speed):
    """`voice` is a name or 192 numbers. Another engine's name ("af_heart") gets this engine's usual voice."""
    own = isinstance(voice, list)
    if not own and voice not in MODEL.voices:
        voice = VOICE
    source = {"speaker_embedding": np.asarray(voice, np.float32)} if own else {"voice": voice}
    return source, (text, tuple(voice) if own else voice, round(speed, 2))


def keep(key, pcm):
    if len(CACHE) >= 300:
        CACHE.pop(next(iter(CACHE)))
    CACHE[key] = wav_header(len(pcm)) + pcm
    return CACHE[key]


def synth(text, voice, speed):
    source, key = asked_for(text, voice, speed)
    if key in CACHE:
        return CACHE[key]
    trim = Trim(MODEL.sample_rate)
    made = [trim.push(np.array(r.audio, np.float32).reshape(-1)) for r in MODEL.generate(text=text, speed=speed, **source)]
    return keep(key, pcm16(np.concatenate(made)))


def synth_stream(text, voice, speed, out, gone):
    """Puts sound in `out` as it is made. Stops when `gone()`: the next sentence needs the GPU."""
    source, key = asked_for(text, voice, speed)
    if key in CACHE:
        out.put(CACHE[key][44:])
        return
    trim, made = Trim(MODEL.sample_rate), []
    if gone():
        return
    for r in MODEL.generate(text=text, speed=speed, stream=True, streaming_interval=0.3, **source):
        if gone():
            return
        pcm = pcm16(trim.push(np.array(r.audio, np.float32).reshape(-1)))
        if pcm:
            made.append(pcm); out.put(pcm)
    keep(key, b"".join(made))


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
    protocol_version = "HTTP/1.1"  # for sending in pieces: cut short, it must not look finished

    def stream(self, text, voice, speed):
        out: queue.Queue = queue.Queue()
        done: Future = Future()
        # Last of all: None when it went well, or what went wrong.
        done.add_done_callback(lambda d: out.put(d.exception()))
        JOBS.put((done, synth_stream, (text, voice, speed, out, lambda: hung_up(self.connection))))
        began, piece = time.time(), out.get(timeout=120)
        if isinstance(piece, Exception):
            raise piece
        self.send_response(200)
        for k, v in {"content-type": "audio/wav", "transfer-encoding": "chunked", "connection": "close",
                     "x-generation-ms": str(int((time.time() - began) * 1000))}.items():
            self.send_header(k, v)
        self.end_headers()
        send = lambda b: self.wfile.write(b"%x\r\n%s\r\n" % (len(b), b))
        try:
            send(wav_header(0xFFFFFFFF))
            while piece is not None:
                if isinstance(piece, Exception):
                    raise piece
                send(piece)
                piece = out.get(timeout=120)
            self.wfile.write(b"0\r\n\r\n")
        except (BrokenPipeError, ConnectionResetError):
            pass  # they hung up
        except Exception as e:  # noqa: BLE001: the answer has begun, so it can only be cut short
            print(f"[zonos] error while speaking: {e}", file=sys.stderr, flush=True)
        self.close_connection = True

    def reply(self, code, body=b"", kind="application/json", **extra):
        self.send_response(code)
        for k, v in {"content-type": kind, "content-length": str(len(body)), "connection": "close", **extra}.items():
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
            said = text, own or ask.get("voice"), float(ask.get("speed") or SPEED)
            if ask.get("stream"):
                return self.stream(*said)
            began = time.time()
            wav = on_gpu(synth, *said)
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
            job = JOBS.get(block=not todo)
        except queue.Empty:
            synth(todo.pop(), VOICE, SPEED)
            continue
        work_once(job)
