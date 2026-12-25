#!/usr/bin/env python3
"""Acceptance numbers for finished files. usage: check.py DATA SUBDIR [--png] scene..."""
import json, subprocess, sys, os
import numpy as np, soundfile as sf, pyloudnorm as pyln
from scipy.signal import resample_poly, butter, sosfilt
from pystoi import stoi
import warnings; warnings.filterwarnings("ignore")
a = sys.argv[1:]; png = "--png" in a; a = [x for x in a if x != "--png"]; D, SUB, *names = a
SR = 48000; db = lambda v: 20 * np.log10(v + 1e-12)
def lufs(x):  # gated, K-weighted
    x = np.pad(x, (0, max(0, SR // 2 - len(x)))); return pyln.Meter(SR, block_size=min(.4, len(x) / SR * .9)).integrated_loudness(x)
def tp(x): return db(max(np.abs(resample_poly(x[max(0, i - 480):i + SR * 10 + 480], 4, 1)[1600:-1600]).max() for i in range(0, len(x), SR * 10)))
hp = lambda x: sosfilt(butter(4, 62, "high", fs=SR, output="sos"), x)
bad = 0
allq = []
for nm in names:
    T = json.load(open(f"{D}/{nm}/truth.json")); ref, _ = sf.read(f"{D}/{nm}/speech.wav"); mix, _ = sf.read(f"{D}/{nm}/mix.wav"); y, _ = sf.read(f"{D}/{nm}/{SUB}/result.wav")
    noise, _ = sf.read(f"{D}/{nm}/noise.wav"); snd, _ = sf.read(f"{D}/{nm}/sounds.wav")
    L, up, sbad = {}, [], []
    busy = np.zeros(len(y), bool)
    st = []
    for e in T["events"]:
        p, q = int(e["start"] * SR), int(e["end"] * SR); busy[max(0, p - SR):q + SR] = True
        if e["type"] == "speech":
            L.setdefault(e["snr"], []).append((lufs(y[p:q]), lufs(ref[p:q])))
            r = resample_poly(hp(ref[p:q]), 1, 3); s0, s1 = stoi(r, resample_poly(hp(mix[p:q]), 1, 3), 16000), stoi(r, resample_poly(y[p:q], 1, 3), 16000); st.append((e["snr"], s0, s1, round(e["start"])))
        if e["type"] == "bang": up.append(db(np.abs(y[p:q]).max()) - db(np.abs(mix[p:q]).max()))
        if e["type"] == "sound":
            w = lambda z: np.sqrt(np.convolve(z[p:q] ** 2, np.ones(4800) / 4800, "same"))[::480]
            c = np.corrcoef(db(w(hp(snd)) + 1e-5), db(w(y) + 1e-5))[0, 1]; sbad.append((e["snr"], round(float(lufs(y[p:q])), 1), round(float(c), 2)))
    # any 100 ms moment that was loud (peak over -6 dBFS) must not have become louder
    n = len(y) // 4800; pi, po = (np.abs(z[:n * 4800]).reshape(n, 4800).max(1) for z in (mix, y)); loud = pi > .5
    pw = np.array([np.abs(mix[max(0, i * 4800 - 2880):(i + 1) * 4800 + 2880]).max() for i in range(n)])  # same moment, give or take 60 ms
    more = db(po[loud]) - db(pw[loud]) if loud.any() else np.array([-99.])
    s = json.load(open(f"{D}/{nm}/{SUB}/segs.json")); quiet = np.zeros(len(y), bool)
    for g in s["segs"]:
        if g["type"] == 0: quiet[g["a"] * 480 + 9600:max(0, g["b"] * 480 - 9600)] = True
    rest = ~busy & quiet; f = lambda z: db(np.sqrt(np.mean(z[rest] ** 2)))
    lv = {k: round(float(np.mean([v[0] for v in L[k]])), 1) for k in sorted(L)}
    allq += [v[0] for k in L for v in L[k]]
    print(f"\n== {nm}: noise {db(np.sqrt(np.mean(noise ** 2))):.0f} dBFS -> silence {f(mix):.1f} to {f(y):.1f} dBFS   true peak {tp(y):.2f} dBTP")
    print("   speech LUFS after by SNR", lv, " each:", [round(float(v[0]), 1) for k in sorted(L) for v in L[k]])
    print("   bang peak change dB", np.round(up, 1), " loudest change of any loud moment", round(float(more.max()), 2))
    print("   sounds (snr, LUFS, envelope corr)", sbad)
    print("   STOI before -> after:", " ".join(f"{s:.0f}dB {np.mean([v[1] for v in st if v[0] == s]):.2f}->{np.mean([v[2] for v in st if v[0] == s]):.2f}" for s in sorted({v[0] for v in st})), " worse:", [(v[0], v[3], round(float(v[1]), 2), round(float(v[2] - v[1]), 3)) for v in st if v[2] < v[1] - .005])
    if png:
        import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
        t0, t1 = 0, min(135, len(y) / SR)
        fig, ax = plt.subplots(4, 1, figsize=(26, 15), sharex=True, gridspec_kw=dict(height_ratios=[1, 3, 3, 1.4]))
        s = json.load(open(f"{D}/{nm}/{SUB}/segs.json")); col = {0: "#445", 1: "#e80", 2: "#2a6"}
        for g in s["segs"]: ax[0].axvspan(g["a"] / 100, g["b"] / 100, color=col[g["type"]], alpha=.6)
        for e in T["events"]: ax[0].plot([e["start"], e["end"]], [.2 + (e["type"] != "speech") * .4] * 2, "k", lw=5); ax[0].text(e["start"], .75, e["type"][:7] + str(round(e.get("snr", e.get("peak", 0)))), fontsize=9, clip_on=True)
        for i, (z, v) in enumerate(((mix, (-130, -40)), (y, (-110, -20)))):
            z = z[:int(t1 * SR)]; ax[i + 1].specgram(z + 1e-9 * np.random.randn(len(z)), NFFT=2048, Fs=SR, noverlap=1024, vmin=v[0], vmax=v[1], cmap="magma"); ax[i + 1].set_ylim(0, 12000)
        ax[3].plot(np.arange(len(s["gT"])) / 100, s["gT"], lw=1); ax[3].set_ylabel("talk gain dB"); ax[0].set_xlim(t0, t1); plt.tight_layout(); plt.savefig(f"{D}/{nm}/{SUB}/view.png", dpi=55); plt.close()
print("\nSpread of speech loudness over all events: median %.1f LUFS, 5th-95th percentile %.1f .. %.1f" % (np.median(allq), *np.percentile(allq, [5, 95])))
