"""
Has the caller finished, judged by the sound of their voice?

Smart Turn v3.2 (Pipecat, BSD 2-clause, 8 MB) listens to the last eight
seconds and gives 0 to 1. Words alone can't tell "my number is" said as a
statement from the same words trailing off. Optional: without its file or its
packages the silence rule decides alone, as before.

Get it with `npm run stt:fetch-turn`.
"""
import os
import numpy as np

MODEL_PATH = os.environ.get("SMART_TURN_MODEL", "models/smart-turn/smart-turn-v3.2-cpu.onnx")
RATE, SECONDS = 16000, 8


class SmartTurn:
    def __init__(self, path: str = MODEL_PATH):
        import onnxruntime as ort
        from transformers import WhisperFeatureExtractor

        options = ort.SessionOptions()
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(path, sess_options=options, providers=["CPUExecutionProvider"])
        self.features = WhisperFeatureExtractor(chunk_length=SECONDS)
        self.finished(np.zeros(RATE, dtype=np.float32))  # the first run is slow

    def finished(self, pcm: np.ndarray) -> float:
        """`pcm`: the caller's turn so far, 16 kHz, -1 to 1."""
        size = RATE * SECONDS
        # The model was trained with the speech at the end and silence before it.
        pcm = pcm[-size:] if len(pcm) >= size else np.pad(pcm, (size - len(pcm), 0))
        x = self.features(pcm, sampling_rate=RATE, return_tensors="np", padding="max_length",
                          max_length=size, truncation=True, do_normalize=True).input_features.astype(np.float32)
        return float(np.asarray(self.session.run(None, {"input_features": x})[0]).reshape(-1)[0])


def load():
    """The model, or None and why not."""
    if not os.path.exists(MODEL_PATH):
        return None, "not downloaded (npm run stt:fetch-turn)"
    try:
        return SmartTurn(), None
    except Exception as e:  # noqa: BLE001: optional, so never fatal
        return None, str(e)
