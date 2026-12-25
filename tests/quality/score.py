#!/usr/bin/env python3
"""STOI, extended STOI, SI-SDR and speech-recogniser agreement per SNR.
usage: score.py DATA SUBDIR WHISPER_DIR scene... """
import glob, json, os, sys, collections
import numpy as np, soundfile as sf
from scipy.signal import resample_poly
from pystoi import stoi
import jiwer, re, warnings
warnings.filterwarnings("ignore")
D, SUB, WH, *names = sys.argv[1:]
rec = None
if WH != "-":
    import sherpa_onnx
    b = glob.glob(WH + "/*encoder.onnx")[0].replace("encoder.onnx", "")
    rec = sherpa_onnx.OfflineRecognizer.from_whisper(encoder=b + "encoder.onnx", decoder=b + "decoder.onnx", tokens=b + "tokens.txt", num_threads=1)
norm = lambda t: re.sub(r"[^a-z' ]", " ", t.lower()).split()
def asr(x16):
    x16 = np.pad(x16 / (np.abs(x16).max() + 1e-9) * .5, 8000).astype(np.float32)
    s = rec.create_stream(); s.accept_waveform(16000, x16); rec.decode_stream(s); return " ".join(norm(s.result.text))
def sisdr(r, e):
    r = r - r.mean(); e = e - e.mean(); a = (r @ e) / (r @ r); return 10 * np.log10(((a * r) ** 2).sum() / (((e - a * r) ** 2).sum() + 1e-20))
R = collections.defaultdict(lambda: collections.defaultdict(list)); cache = {}
for nm in names:
    from scipy.signal import butter, sosfilt
    ref, _ = sf.read(f"{D}/{nm}/speech.wav"); ref = sosfilt(butter(4, 62, "high", fs=48000, output="sos"), ref); T = json.load(open(f"{D}/{nm}/truth.json"))
    for f in sorted(glob.glob(f"{D}/{nm}/{SUB}/*.wav")):
        y, _ = sf.read(f); k = os.path.basename(f)[:-4]
        for i, e in enumerate(T["events"]):
            if e["type"] != "speech": continue
            a, b = int(e["start"] * 48000), int(e["end"] * 48000)
            r, h = resample_poly(ref[a:b], 1, 3), resample_poly(y[a:b], 1, 3)
            row = [stoi(r, h, 16000), stoi(r, h, 16000, extended=True), sisdr(r, h)]
            if rec:
                key = (nm, i)
                if key not in cache: cache[key] = asr(r)
                if len(cache[key].split()) > 2: row.append((cache[key], asr(h)))
            R[k][e["snr"]].append(row)
snrs = sorted({s for v in R.values() for s in v})
for name, ix in (("STOI", 0), ("ESTOI", 1), ("SI-SDR", 2)):
    print(f"\n{name:14}" + "".join(f"{s:>8.0f}" for s in snrs) + "     all")
    for k, v in R.items(): print(f"{k:14}" + "".join(f"{np.mean([r[ix] for r in v[s]]):8.3f}" for s in snrs) + f"{np.mean([r[ix] for s in snrs for r in v[s]]):8.3f}")
if rec:
    print(f"\n{'WER %':14}" + "".join(f"{s:>8.0f}" for s in snrs) + "     all")
    w = lambda rows: 100 * jiwer.wer([r[3][0] for r in rows if len(r) > 3], [r[3][1] or "-" for r in rows if len(r) > 3])
    for k, v in R.items(): print(f"{k:14}" + "".join(f"{w(v[s]):8.1f}" for s in snrs) + f"{w([r for s in snrs for r in v[s]]):8.1f}")
