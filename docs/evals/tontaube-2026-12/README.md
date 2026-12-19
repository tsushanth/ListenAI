# Tontaube V1.1 vs production Kokoro for long-form narration (2026-12-18)

The owner asked to "try tontaube for readaloud audiobooks". **Result: Tontaube does not beat what ReadAloud uses
today for chapter-length narration. No engine was added.** Under its licence, production use is also unclear.

## What was compared

- **Production today:** audiobooks hard-code `model_id = 'kokoro-82m'` (`backend/src/routes/audiobooks.ts`) and
  create one job per chapter. The self-hosted path sends text over 1000 characters to `/synthesize-long` on the
  Modal app `readaloud-tts` (`tts-service-modal/app.py`, T4). That endpoint runs one Kokoro `KPipeline` pass and
  concatenates the pieces with no crossfade (24 kHz). The trial ran the same pins (kokoro 0.9.4, torch 2.5.1),
  the same preprocessing and voice `af_heart` on a T4, in a separate ephemeral app. Production was not called.
- **Tontaube:** TontaubeV1.1 (inference release `v1.4.2`, default `lite` backend with int4 weights
  `TontaubeAI/TontaubeV1.1-int4`), `/predict` with `tag=audiobook`, `language=english`, verbalizer off (the
  default). Bundled voice `Madeline` (English audiobook) on every passage, plus `Miles` on Holmes. Whole chapter
  in one request; the server splits it into about 24 segments of up to 350 characters.
  GPU: L4. Ampere or newer is required, so the T4 is out. About 5.3 GiB VRAM was used.
- **Texts (Project Gutenberg, public domain), about 6.8k characters and 1,250 words each:** *Pride and Prejudice*
  ch. 1 (Gutenberg `[Illustration]` captions included), *A Scandal in Bohemia* opening, *Moby-Dick* ch. 1.
  `mk_texts.py` extracts them.
- **Scoring:** faster-whisper large-v3-turbo with jiwer WER after a simple normalisation. Speaker drift uses
  SpeechBrain ECAPA embeddings on 10 s windows, each window compared by cosine to the centroid of the first minute.
  Artefact checks: silences over 1.2 s, sample jumps over 0.5, and repeated 6-grams. All of this is in `trial_app.py`
  (`modal run trial_app.py --outdir OUT --texts-dir TEXTS`). Per-window numbers are in `scores.json`.

## Results

| Passage / engine | Audio | Wall time | RTF | WER | Speaker cos, first vs last minute | Mean cos, first → last quarter | Min window cos |
|---|---:|---:|---:|---:|---:|---:|---:|
| Holmes, Kokoro af_heart (T4) | 397 s | 11.3 s | 0.028 | 0.9% | 0.967 | 0.940 → 0.919 | 0.73 |
| Holmes, Tontaube Madeline (L4) | 477 s | 131.8 s | 0.276 | 1.6% | 0.942 | 0.928 → 0.865 | 0.79 |
| Holmes, Tontaube Miles (L4) | 459 s | 119.2 s | 0.260 | 0.8% | 0.949 | 0.927 → 0.886 | 0.79 |
| Moby-Dick, Kokoro | 393 s | 10.1 s | 0.026 | 2.8% | 0.982 | 0.944 → 0.921 | 0.88 |
| Moby-Dick, Tontaube Madeline | 495 s | 126.9 s | 0.256 | 3.0% | 0.946 | 0.921 → 0.873 | 0.82 |
| Pride ch. 1, Kokoro | 418 s | 15.1 s | 0.036 | 2.5% | 0.966 | 0.919 → 0.918 | 0.85 |
| Pride ch. 1, Tontaube Madeline | 465 s | 122.8 s | 0.264 | 4.7% | 0.947 | 0.908 → 0.886 | 0.81 |

- **Accuracy is about equal.** Most of the remaining WER on both engines is normaliser noise ("pier heads" vs
  "pierheads", "to-morrow"). Tontaube's extra deletions on *Pride* are the `[Illustration: ...]` captions, which
  its character vocabulary drops and Kokoro reads out. Tontaube also garbled "Mr. & Mrs." inside one caption
  because the verbalizer was off. No repeated or skipped sentences were found on either engine.
- **Voice consistency: Tontaube is not better and scores slightly lower.** Its similarity to its own first minute
  falls about 0.04 to 0.06 by the last quarter, against about 0.00 to 0.02 for Kokoro. Kokoro is a fixed-speaker
  model, so it cannot drift in identity. Tontaube's "no drift" claim is relative to other LLM-style cloning TTS.
  More expressive prosody also lowers ECAPA similarity, so part of the gap may be style rather than identity drift.
  Listen before reading much into it.
- **Pace:** Tontaube reads at 151 to 165 wpm, a typical audiobook pace. Kokoro reads at 184 to 191 wpm.
- **Artefacts:** no seams were measured at Tontaube's segment joins. Pride on Tontaube has one silence over 1.2 s.
  Kokoro Pride has sample jumps over 0.5 at 41.8, 45.5, 53.3, 76.8, 131.8, 233.8, 246.0, 279.1 and 286.4 s, with
  no clipping (peak about 0.6 FS). A follow-up check ruled out the concatenation: every Kokoro chunk starts and
  ends with at least 270 ms of silence, there is no level step at any join, and the nearest jump is 728 ms from a
  chunk boundary. The jumps are sibilants (over 99% of their energy is above 5 kHz) and repeat on the same words, so
  they come from the af_heart voice, not from stitching. No fix needed.
- **Speed and cost:**
  - Tontaube's end-to-end RTF on an L4 is 0.26 to 0.28. The server-side generation figure is 0.15; the rest is
    probably the default 48 kHz MossFormer2 output stage, which production does not need at 24 kHz MP3. That
    explanation was not tested.
  - Three concurrent chapters took 354 s for 1,420 s of audio (RTF 0.25), so the default `low-vram` profile gives
    no batching gain on an L4.
  - Cold start, from container up to `/readyz`, is about 290 s. Kokoro's is about 20 s.

| Engine | GPU, $/h | RTF | $ per audio hour (100% utilised) |
|---|---|---:|---:|
| Kokoro (production path) | T4, $0.59 | ~0.03 | **~$0.018** |
| Tontaube V1.1 int4, as measured | L4, $0.80 | ~0.27 | ~$0.21 (about 12x) |
| Tontaube, generation-only best case | L4, $0.80 | ~0.15 | ~$0.12 (about 7x) |

  Each Tontaube cold start costs another ~$0.065 of L4 time. Real utilisation lowers both engines' rates, and
  scale-to-zero makes Tontaube's 5-minute cold start a direct wait for the user on a fresh chapter.

## Licence (weights)

- **The weights are not open source.** They are under the Tontaube Community Model License 1.0
  (`TontaubeAI/TontaubeV1.1*`, Cremer & Cremer Technologies UG, German law). The inference code is Apache-2.0. The
  third-party pieces are DualCodec (MIT), VibeVoice (MIT), w2v-BERT 2.0 (MIT) and Qwen3 (Apache-2.0).
- **Free commercial use has conditions:**
  - It is free only while the consolidated revenue of the licensee and its affiliates is under EUR 200k.
  - "Powered by TontaubeV1" attribution is required.
  - Evaluation (s. 2a) is free at any size but excludes production use.
- **A paid licence may be needed regardless of revenue.** s. 3a says operating a "Speech Generation Service" needs
  a separate paid licence. That is defined as hosted speech generation "where generating speech is itself the
  product". The exemption covers only products whose primary function is not speech generation. A read-aloud and
  audiobook app is arguably exactly that kind of service, so production use would likely need a commercial licence
  from Tontaube. Ask them before any production use.
- TontaubeV1.1 Flash (English, one voice) is Apache-2.0, but it is a different and smaller model. It was not
  tested here.

## Decision

Not adopted. Against production Kokoro, Tontaube showed no measured gain in accuracy or voice consistency. It costs
7 to 12 times more per audio hour, needs a bigger GPU, starts about 15 times slower, and carries licence risk. Its
only plausible advantage is expressive, audiobook-paced prosody and voice cloning, which needs a human listening
check (gate G3) and is not enough on its own. If the owner prefers Tontaube's sound after listening, the next step
is a licence conversation with Tontaube, then a speed pass (24 kHz output, `balanced` profile on a larger GPU).
An integration only makes sense after both.

Modal spend for the trial: about $0.52, from two ephemeral `tontaube-trial` runs, including image builds. Both
runs are stopped, and no volume, deploy or schedule was created.
