"""tontaube-trial: one-off Modal evaluation of TontaubeV1.1 vs ReadAloud's production Kokoro for long-form narration.

Ephemeral only: run with `modal run trial_app.py::<entry>`; never `modal deploy`. No volumes, no schedules.
"""
import io
import json
import time

import modal

TONTAUBE_TAG = "v1.4.2"

tontaube_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg", "libopus0", "g++", "git", "curl")
    .pip_install("uv", "requests")
    .run_commands(
        f"git clone --branch {TONTAUBE_TAG} --depth 1 https://github.com/craitech/tontaube.git /srv/tontaube",
        "cd /srv/tontaube && uv sync --frozen --python 3.12 --no-dev",
    )
    .env({"TTS_HOST": "127.0.0.1", "TTS_PORT": "8080", "HF_HUB_DISABLE_TELEMETRY": "1"})
    .run_commands("cd /srv/tontaube && .venv/bin/tontaube preflight", gpu="L4")
)

# Same pins as ReadAloudAI/tts-service-modal/app.py (production Modal app `readaloud-tts`).
kokoro_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("espeak-ng", "libsndfile1")
    .pip_install(
        "kokoro==0.9.4", "torch==2.5.1", "torchaudio==2.5.1", "transformers==4.44.0",
        "soundfile==0.12.1", "numpy>=1.24.0,<2.0.0",
        extra_index_url="https://download.pytorch.org/whl/cu121",
    )
    .run_commands("python3 -c \"from kokoro import KPipeline; p=KPipeline(lang_code='a'); next(p('Test.', voice='af_heart'))\"")
)

eval_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "libsndfile1")
    .pip_install(
        "faster-whisper==1.1.1", "jiwer==3.0.5", "speechbrain==1.0.2", "torch==2.5.1", "torchaudio==2.5.1",
        "soundfile", "numpy<2", "huggingface_hub<0.26",
        extra_index_url="https://download.pytorch.org/whl/cu121",
    )
    .run_commands(
        "python3 -c \"from faster_whisper import WhisperModel; WhisperModel('large-v3-turbo', device='cpu', compute_type='int8')\"",
        "python3 -c \"from speechbrain.inference.speaker import EncoderClassifier; "
        "EncoderClassifier.from_hparams(source='speechbrain/spkrec-ecapa-voxceleb', savedir='/root/ecapa')\"",
    )
)

app = modal.App("tontaube-trial")


@app.cls(image=tontaube_image, gpu="L4", scaledown_window=60, timeout=3600, max_containers=1)
class Tontaube:
    @modal.enter()
    def start(self):
        import subprocess, requests
        t0 = time.time()
        self.proc = subprocess.Popen(["/srv/tontaube/.venv/bin/tontaube", "serve"], cwd="/srv/tontaube")
        while time.time() - t0 < 900:
            try:
                if requests.get("http://127.0.0.1:8080/readyz", timeout=2).ok:
                    break
            except Exception:
                pass
            if self.proc.poll() is not None:
                raise RuntimeError("tontaube serve exited")
            time.sleep(2)
        self.load_s = time.time() - t0
        print(f"tontaube ready in {self.load_s:.1f}s")

    @modal.method()
    def synth(self, text: str, voice: str = "samples/Madeline.mp3", tag: str = "audiobook") -> dict:
        import base64, requests, subprocess
        body = {"text": text, "language": "english", "tag": tag, "format": "wav", "voice_path": voice}
        t0 = time.time()
        r = requests.post("http://127.0.0.1:8080/predict", json=body, timeout=3000)
        wall = time.time() - t0
        if not r.ok:
            return {"error": r.status_code, "detail": r.text[:2000]}
        j = r.json()
        wav = base64.b64decode(j["audio_b64"])
        gpu = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.used", "--format=csv,noheader"],
                             capture_output=True, text=True).stdout.strip()
        meta = {k: v for k, v in j.items() if k != "audio_b64" and not isinstance(v, (list, dict))}
        return {"wav": wav, "wall_s": wall, "load_s": self.load_s, "gpu": gpu, "meta": meta}

    @modal.method()
    def synth_many(self, texts: list, voice: str = "samples/Madeline.mp3") -> dict:
        """Concurrent requests into one container: aggregate throughput."""
        from concurrent.futures import ThreadPoolExecutor
        t0 = time.time()
        with ThreadPoolExecutor(len(texts)) as ex:
            outs = list(ex.map(lambda t: self.synth.local(t, voice), texts))
        return {"wall_s": time.time() - t0, "outs": outs}


@app.cls(image=kokoro_image, gpu="T4", scaledown_window=60, timeout=3600, max_containers=1)
class Kokoro:
    @modal.enter()
    def load(self):
        from kokoro import KPipeline
        self.p = KPipeline(lang_code="a")

    @modal.method()
    def synth(self, text: str, voice: str = "af_heart") -> dict:
        """Mirrors readaloud-tts /synthesize-long: preprocess, one KPipeline pass, plain concat, 24 kHz WAV."""
        import re, numpy as np, soundfile as sf
        text = re.sub(r"\n{2,}", "\n\n", text)
        text = "\n\n".join(re.sub(r"\s+", " ", p.strip()) for p in text.split("\n\n") if p.strip())
        text = re.sub(r'(\d+)"', r"\1 inches", text).strip()
        t0 = time.time()
        parts = [a for _g, _p, a in self.p(text, voice=voice, speed=1.0)]
        wav = np.concatenate(parts)
        wall = time.time() - t0
        buf = io.BytesIO(); sf.write(buf, wav, 24000, format="WAV")
        return {"wav": buf.getvalue(), "wall_s": wall, "n_chunks": len(parts)}


@app.cls(image=eval_image, gpu="T4", scaledown_window=60, timeout=3600, max_containers=1)
class Scorer:
    @modal.enter()
    def load(self):
        from faster_whisper import WhisperModel
        from speechbrain.inference.speaker import EncoderClassifier
        self.asr = WhisperModel("large-v3-turbo", device="cuda", compute_type="float16")
        self.spk = EncoderClassifier.from_hparams(source="speechbrain/spkrec-ecapa-voxceleb", savedir="/root/ecapa",
                                                  run_opts={"device": "cuda"})

    @modal.method()
    def score(self, wav_bytes: bytes, ref_text: str) -> dict:
        import re, numpy as np, soundfile as sf, torch, torchaudio, jiwer
        x, sr = sf.read(io.BytesIO(wav_bytes), dtype="float32")
        if x.ndim > 1:
            x = x.mean(1)
        x16 = torchaudio.functional.resample(torch.from_numpy(x), sr, 16000).numpy()
        dur = len(x16) / 16000
        # ASR
        segs, _ = self.asr.transcribe(x16, language="en", beam_size=5, vad_filter=False, condition_on_previous_text=False,
                                      word_timestamps=True)
        segs = list(segs)
        hyp = " ".join(s.text for s in segs)

        def norm(s):
            s = s.lower().replace("’", "'").replace("—", " ").replace("-", " ")
            s = re.sub(r"[^a-z0-9' ]+", " ", s)
            return re.sub(r"\s+", " ", s).strip()
        out = jiwer.process_words(norm(ref_text), norm(hyp))
        # WER per fifth of the passage (by reference words, aligned by order): crude drift-in-accuracy check
        # Speaker: ECAPA embeddings on 10 s windows
        win = 16000 * 10
        embs, t = [], []
        for i in range(0, len(x16) - win + 1, win):
            seg = torch.from_numpy(x16[i:i + win]).unsqueeze(0).cuda()
            with torch.no_grad():
                e = self.spk.encode_batch(seg).squeeze().cpu().numpy()
            embs.append(e / np.linalg.norm(e)); t.append(i / 16000)
        E = np.stack(embs)
        n60 = 6
        early = E[:n60].mean(0); early /= np.linalg.norm(early)
        late = E[-n60:].mean(0); late /= np.linalg.norm(late)
        sim_to_early = E @ early
        k = len(E)
        q = max(1, k // 4)
        # gaps / long silences (> 1.2 s) and click-like jumps
        frame = 160
        rms = np.sqrt(np.convolve(x16 ** 2, np.ones(frame) / frame, mode="valid")[::frame] + 1e-12)
        silent = rms < 10 ** (-45 / 20)
        long_sil, run = 0, 0
        for s in silent:
            run = run + 1 if s else 0
            if run == 120:
                long_sil += 1
        jumps = int(np.sum(np.abs(np.diff(x)) > 0.5))
        # repeats: any 6-gram of hypothesis occurring more often than in the reference
        def grams(ws, n=6):
            from collections import Counter
            return Counter(tuple(ws[i:i + n]) for i in range(len(ws) - n + 1))
        gr, gh = grams(norm(ref_text).split()), grams(norm(hyp).split())
        repeats = sum(max(0, c - gr.get(g, 0)) for g, c in gh.items() if c > 1)
        return {
            "duration_s": dur,
            "wer": out.wer, "subs": out.substitutions, "dels": out.deletions, "ins": out.insertions,
            "ref_words": len(norm(ref_text).split()),
            "spk_early_vs_late_cos": float(early @ late),
            "spk_q1_mean": float(sim_to_early[:q].mean()), "spk_q4_mean": float(sim_to_early[-q:].mean()),
            "spk_min_window_cos": float(sim_to_early.min()), "spk_min_window_t": float(t[int(sim_to_early.argmin())]),
            "spk_window_cos": [round(float(v), 3) for v in sim_to_early],
            "long_silences_gt1p2s": long_sil, "sample_jumps_gt0p5": jumps, "repeated_6grams": repeats,
            "hyp": hyp,
        }

    @modal.method()
    def spk_sim(self, a: bytes, b: bytes) -> float:
        import numpy as np, soundfile as sf, torch, torchaudio
        def emb(wb):
            x, sr = sf.read(io.BytesIO(wb), dtype="float32")
            if x.ndim > 1:
                x = x.mean(1)
            x = torchaudio.functional.resample(torch.from_numpy(x), sr, 16000)[: 16000 * 60]
            e = self.spk.encode_batch(x.unsqueeze(0).cuda()).squeeze().cpu().numpy()
            return e / np.linalg.norm(e)
        return float(emb(a) @ emb(b))


@app.local_entrypoint()
def main(outdir: str, texts_dir: str, stage: str = "all"):
    import pathlib
    out = pathlib.Path(outdir); out.mkdir(parents=True, exist_ok=True)
    texts = {p.stem: p.read_text() for p in sorted(pathlib.Path(texts_dir).glob("*.txt"))}
    results = {}
    jobs = []  # (label, text_name)
    if stage in ("all", "smoke"):
        r = Tontaube().synth.remote("It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.")
        if "error" in r:
            print("SMOKE FAIL", r); return
        (out / "smoke_tontaube.wav").write_bytes(r["wav"]); print("smoke ok", r["wall_s"], r["gpu"], r["load_s"], r["meta"])
        if stage == "smoke":
            return
    tt, kk = Tontaube(), Kokoro()
    for name, text in texts.items():
        r = tt.synth.remote(text)
        if "error" in r:
            print("tontaube error", name, r); continue
        (out / f"{name}__tontaube_madeline.wav").write_bytes(r["wav"])
        results[f"{name}__tontaube_madeline"] = {k: v for k, v in r.items() if k != "wav"}
        print("tontaube", name, r["wall_s"], r["gpu"])
        r = kk.synth.remote(text)
        (out / f"{name}__kokoro_af_heart.wav").write_bytes(r["wav"])
        results[f"{name}__kokoro_af_heart"] = {k: v for k, v in r.items() if k != "wav"}
        print("kokoro", name, r["wall_s"])
    # second Tontaube voice on one passage
    name = "holmes_bohemia"
    r = tt.synth.remote(texts[name], "samples/Miles.wav")
    if "error" not in r:
        (out / f"{name}__tontaube_miles.wav").write_bytes(r["wav"])
        results[f"{name}__tontaube_miles"] = {k: v for k, v in r.items() if k != "wav"}
    # concurrency: all three at once
    r = tt.synth_many.remote(list(texts.values()))
    results["tontaube_concurrent3"] = {"wall_s": r["wall_s"], "each_wall_s": [o.get("wall_s") for o in r["outs"]]}
    (out / "synth_results.json").write_text(json.dumps(results, indent=2, default=str))
    sc = Scorer()
    scores = {}
    for label in [k for k in results if "__" in k]:
        name = label.split("__")[0]
        s = sc.score.remote((out / f"{label}.wav").read_bytes(), texts[name])
        scores[label] = s
        print(label, {k: v for k, v in s.items() if k not in ("hyp", "spk_window_cos")})
    (out / "scores.json").write_text(json.dumps(scores, indent=2))
