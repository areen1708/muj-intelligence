"""Local sentence embeddings (all-MiniLM-L6-v2, 384-d) through ONNX Runtime. No PyTorch, ~90 MB, CPU only."""
from __future__ import annotations

import os
import threading
from functools import lru_cache
from pathlib import Path

import numpy as np

DEFAULT = Path(__file__).resolve().parents[3] / "models" / "all-MiniLM-L6-v2"
DIM = 384
_lock = threading.Lock()


class ModelMissing(RuntimeError):
    pass


@lru_cache(maxsize=1)
def _load():
    import onnxruntime as ort
    from tokenizers import Tokenizer
    d = Path(os.environ.get("EMBEDDING_MODEL_DIR") or DEFAULT)
    if not d.is_absolute():
        d = Path(__file__).resolve().parents[3] / d
    if not (d / "model.onnx").exists():
        raise ModelMissing(f"Embedding model not found in {d}. Run infrastructure/scripts/fetch-models.sh")
    tok = Tokenizer.from_file(str(d / "tokenizer.json"))
    tok.enable_truncation(256); tok.enable_padding()
    o = ort.SessionOptions()
    o.intra_op_num_threads = int(os.environ.get("EMBEDDING_THREADS", "2"))
    o.enable_cpu_mem_arena = False  # the arena never shrinks: one long document would hold its memory for good
    return tok, ort.InferenceSession(str(d / "model.onnx"), o, providers=["CPUExecutionProvider"])


@lru_cache(maxsize=20000)
def _cached(text: str) -> bytes:
    return _run([text])[0].tobytes()


def _run(texts: list[str]) -> np.ndarray:
    tok, sess = _load()
    out = []
    for i in range(0, len(texts), 8):
        enc = tok.encode_batch([t or " " for t in texts[i:i + 8]])
        ids = np.array([e.ids for e in enc], dtype=np.int64); mask = np.array([e.attention_mask for e in enc], dtype=np.int64)
        feed = {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)}
        with _lock:
            h = sess.run(None, {k: v for k, v in feed.items() if k in {x.name for x in sess.get_inputs()}})[0]
        m = mask[..., None].astype(np.float32)
        v = (h * m).sum(1) / np.clip(m.sum(1), 1e-9, None)
        out.append(v / np.linalg.norm(v, axis=1, keepdims=True))
    return np.concatenate(out).astype(np.float32) if out else np.zeros((0, DIM), np.float32)


def embed(texts: list[str]) -> np.ndarray:
    return np.stack([np.frombuffer(_cached(t), dtype=np.float32) for t in texts]) if texts else np.zeros((0, DIM), np.float32)
