#!/usr/bin/env python3
"""Is a saved file in step with the original, as long, and below -1 dBTP?  align.py SCENE_DIR FILE..."""
import subprocess, sys, json, tempfile, os
import numpy as np, soundfile as sf
from scipy.signal import resample_poly, correlate
d, *files = sys.argv[1:]; ref, SR = sf.read(f"{d}/speech.wav"); ev = [e for e in json.load(open(f"{d}/truth.json"))["events"] if e["type"] == "speech"]; bad = False
for f in files:
    w = tempfile.mktemp(".wav"); subprocess.check_call(["ffmpeg", "-y", "-v", "error", "-i", f, "-ar", "48000", "-ac", "1", "-c:a", "pcm_f32le", w]); y, _ = sf.read(w); os.unlink(w); off = []
    for e in ev:
        p, q = int(e["start"] * SR), int(e["end"] * SR); c = correlate(y[p:q], ref[p:q], "full", method="fft"); off.append((np.abs(c).argmax() - (q - p - 1)) / 48)
    n = SR * 10; tp = max(np.abs(resample_poly(y[max(0, i - 480):i + n + 480], 4, 1)).max() for i in range(0, len(y) - 960, n)); tp = 20 * np.log10(tp)
    dl = (len(y) - len(ref)) / 48; print(f"{os.path.basename(f)}: shift {np.median(off):+.2f} ms, length {dl:+.1f} ms, true peak {tp:.2f} dBTP"); bad |= abs(np.median(off)) > 30 or abs(dl) > 50 or tp > -1
sys.exit(int(bool(bad)))
