"""
The voice server with a stand-in for the model, so it runs anywhere with numpy.

    python3 tts/zonos/test_server.py
"""
import http.client, json, os, pathlib, queue, sys, threading, time, types, wave, io

import numpy as np

os.environ["TTS_PORT"] = "0"
sys.path.insert(0, str(pathlib.Path(__file__).parent))
RATE = 44100
made, speaking = [], threading.Event()


class Fake:
    voices, sample_rate = ["imogen"], RATE

    def generate(self, text, speed, stream=False, streaming_interval=None, **_):
        """Silence, sound with a gap in it, silence: ten pieces of 0.1 s."""
        t = np.arange(RATE) / RATE
        audio = (0.3 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
        audio[: RATE // 5] = audio[RATE // 2: RATE * 6 // 10] = audio[RATE * 8 // 10:] = 0
        if "fail" in text and not stream:
            raise RuntimeError("no")
        for i, part in enumerate(np.split(audio, 10) if stream else [audio]):
            if "fail" in text and i == int(text[-1]):
                raise RuntimeError("no")
            if stream:
                time.sleep(0.05)
            made.append(text); speaking.set()
            yield types.SimpleNamespace(audio=part)


sys.modules["mlx_audio"] = types.ModuleType("mlx_audio")
sys.modules["mlx_audio.tts"] = types.ModuleType("mlx_audio.tts")
sys.modules["mlx_audio.tts"].load = lambda _: Fake()
import server as z

failures = 0
def check(label, ok, detail=""):
    global failures
    print(f"  {'✓' if ok else '✗'} {label}{'' if ok or not detail else f'  — {detail}'}")
    failures += not ok


def tests(port):
    def ask(**body):
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        c.request("POST", "/speak", json.dumps(body))
        return c, c.getresponse()
    whole = ask(text="Hello.")[1].read()
    with wave.open(io.BytesIO(whole)) as w:
        check("whole: a proper WAV, silence off both ends, gap kept", w.getframerate() == RATE and abs(w.getnframes() / RATE - 0.66) < 0.01, str(w.getnframes() / RATE))
    began = time.time()
    _, r = ask(text="Hello again.", stream=True)
    first = r.read(44 + 100); at = time.time() - began
    rest = r.read(); end = time.time() - began
    check("streamed: starts before it is finished", at < 0.3 < 0.45 < end, f"{at:.2f} {end:.2f}")
    check("… and is the same sound", (first + rest)[44:] == whole[44:], f"{len(first + rest)} {len(whole)}")
    n = len(made)
    check("… kept for next time, either way", ask(text="Hello again.", stream=True)[1].read()[44:] == whole[44:] and ask(text="Hello again.")[1].read() == whole and len(made) == n)
    c, r = ask(text="A long one.", stream=True); r.read(44); r.close(); c.close()
    check("hung up: the next sentence is made", ask(text="Next.", stream=True)[1].read()[44:] == whole[44:])
    check("… and the one before was stopped, and not kept half made", made.count("A long one.") < 10 and not any(k[0] == "A long one." for k in z.CACHE), str(made.count("A long one.")))
    check("fails at once: an error", ask(text="fail 0", stream=True)[1].status == 500 and ask(text="fail 0")[1].status == 500)
    r = ask(text="fail 5", stream=True)[1]
    try:
        r.read(); cut = False
    except http.client.IncompleteRead:
        cut = True
    check("fails halfway: cut short, not passed off as finished", r.status == 200 and cut and not any(k[0].startswith("fail") for k in z.CACHE))
    check("and it goes on working", ask(text="Hello.")[1].read() == whole)
    c = http.client.HTTPConnection("127.0.0.1", port); c.request("GET", "/health")
    check("health", json.loads(c.getresponse().read())["ok"])
    check("no text", ask(text=" ", stream=True)[1].status == 400)


z.start()
httpd = z.ThreadingHTTPServer(("127.0.0.1", 0), z.Handler)
threading.Thread(target=httpd.serve_forever, daemon=True).start()
t = threading.Thread(target=tests, args=(httpd.server_port,), daemon=True); t.start()
while t.is_alive():
    try:
        z.work_once(z.JOBS.get(timeout=0.05))
    except queue.Empty:
        pass
print(f"\n✗ {failures} check(s) failed" if failures else "\n✓ all checks passed")
sys.exit(bool(failures))
