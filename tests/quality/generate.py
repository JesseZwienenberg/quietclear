#!/usr/bin/env python3
"""Build test recordings with known ground truth. Nothing here is ever committed.

Speech, door and typing recordings come from the MS-SNSD corpus (Edinburgh speakers and
PTDB-TUG, open licences; Freesound CC0 noises). Isolated household sounds
come from ESC-50 (CC BY-NC, used for local testing only). Both are fetched from
GitHub on first use into test-data/cache. Noise beds are generated here or built
from MS-SNSD air-conditioner recordings.

usage: generate.py OUTDIR [--long HOURS]
"""
import csv, io, json, os, subprocess, sys, urllib.request
import numpy as np
import soundfile as sf
from scipy import signal as sg

SR = 48000
OUT = sys.argv[1]
CACHE = os.path.join(OUT, "cache"); os.makedirs(CACHE, exist_ok=True)
RAW = "https://raw.githubusercontent.com/"


def fetch(url):
    p = os.path.join(CACHE, url.replace(RAW, "").replace("/", "_"))
    if not os.path.exists(p):
        with urllib.request.urlopen(url, timeout=60) as r: d = r.read()
        open(p, "wb").write(d)
    return p


def load(url):
    x, sr = sf.read(fetch(url), dtype="float64")
    if x.ndim > 1: x = x.mean(1)
    g = np.gcd(sr, SR)
    return sg.resample_poly(x, SR // g, sr // g) if sr != SR else x


def rms(x): return np.sqrt(np.mean(x ** 2) + 1e-20)
def db(v): return 20 * np.log10(v + 1e-20)
def amp(d): return 10 ** (d / 20)


def active(x, win=960, rng=30):
    """Trim to active region and return the active RMS."""
    e = np.sqrt(np.convolve(x ** 2, np.ones(win) / win, "same"))
    on = e > e.max() * amp(-rng)
    i = np.flatnonzero(on)
    return x[i[0]:i[-1] + 1], np.sqrt(np.mean(x[on] ** 2))


def shaped(n, rng, slope_db_oct=-3.0, lo=40):
    X = np.fft.rfft(rng.standard_normal(n)); f = np.fft.rfftfreq(n, 1 / SR); f[0] = f[1]
    X *= amp(slope_db_oct * np.log2(np.maximum(f, lo) / 1000)); x = np.fft.irfft(X, n)
    return x / rms(x)


def noise_bed(kind, n, rng):
    """Unit RMS noise bed; the level is applied by the caller."""
    if kind == "steady":
        a = load(RAW + "microsoft/MS-SNSD/master/noise_test/AirConditioner_%d.wav" % rng.integers(1, 9))
        a = a / rms(a); f = SR // 2; out = np.zeros(n + 2 * f)
        # loop with equal-power crossfades, then add the band above 8 kHz that a phone would record
        p = 0
        w = np.sin(np.linspace(0, np.pi / 2, f))
        while p < n:
            s = a.copy(); s[:f] *= w; s[-f:] *= w[::-1]
            e = min(len(out), p + len(s)); out[p:e] += s[:e - p]; p += len(s) - f
        top = sg.sosfilt(sg.butter(4, 7000, "high", fs=SR, output="sos"), shaped(n, rng, -4))
        x = out[f:f + n] + 0.5 * top
    elif kind == "drift":
        a, b = shaped(n, rng, -2), shaped(n, rng, -6)
        t = np.arange(n) / SR
        m = 0.5 + 0.5 * np.sin(2 * np.pi * t / 95 + 1)
        x = (np.sqrt(m) * a + np.sqrt(1 - m) * b) * amp(4 * np.sin(2 * np.pi * t / 140))
    elif kind == "hum":
        t = np.arange(n) / SR; ph = 2 * np.pi * 50.03 * t
        h = sum(np.sin(k * ph + k) * g for k, g in ((1, 1), (2, .8), (3, .7), (4, .3), (5, .4), (6, .2), (7, .25), (9, .15), (11, .1), (13, .08)))
        x = shaped(n, rng, -3) + 1.6 * h
    else: raise ValueError(kind)
    return x / rms(x)


def esc(cat, k):
    rows = [r for r in csv.DictReader(open(fetch(RAW + "karolpiczak/ESC-50/master/meta/esc50.csv"))) if r["category"] == cat]
    return load(RAW + "karolpiczak/ESC-50/master/audio/" + rows[k % len(rows)]["filename"])


SOUNDS = ["door_wood_knock", "footsteps", "can_opening", "door_wood_creaks", "mouse_click", "pouring_water", "keyboard_typing", "drinking_sipping", "glass_breaking"]


def bang(rng):
    n = int(.45 * SR); t = np.arange(n) / SR
    b = shaped(n, rng, -4) * np.exp(-t / .05) + .8 * np.sin(2 * np.pi * 90 * t) * np.exp(-t / .09)
    b[:24] *= np.linspace(0, 1, 24)
    return b / np.abs(b).max()


def scene(name, kind, noise_db, seed, minutes=4.5, snrs=(20, 10, 5, 0, -5), sparse=False):
    """speech levels are given as SNR over the noise bed; sounds as SNR too."""
    rng = np.random.default_rng(seed)
    n = int(minutes * 60 * SR)
    speech, sounds, bangs = np.zeros(n), np.zeros(n), np.zeros(n)
    ev = []; p = int(9 * SR); k = 0; spk = seed * 37
    while True:
        what = ["speech", "speech", "sound", "speech", "mix", "sound", "speech", "whisperbang"][k % 8] if not sparse else ["sound", "sound", "speech", "sound", "sound", "whisperbang", "sound"][k % 7]; k += 1
        if what == "sound":
            s, a = active(esc(SOUNDS[rng.integers(len(SOUNDS))], int(rng.integers(40)))); s = s[:int(4 * SR)].copy()
            s[-480:] *= np.linspace(1, 0, 480)
            sn = float(rng.choice([10, 15, 20])); s *= amp(noise_db + sn) / a
            pk = np.abs(s).max()
            if pk > .7: s *= .7 / pk
            if p + len(s) + 3 * SR > n: break
            sounds[p:p + len(s)] += s; ev.append(dict(type="sound", start=p / SR, end=(p + len(s)) / SR, snr=sn)); p += len(s)
        else:
            sn = float(snrs[rng.integers(len(snrs))])
            if what == "whisperbang": sn = float(rng.choice([5, 10]))
            spk += 4
            u, a = active(load(RAW + "microsoft/MS-SNSD/master/clean_test/clnsp%d.wav" % (spk % 1100)))
            u = u[:int(12 * SR)] * amp(noise_db + sn) / a
            if np.abs(u).max() > .8: u *= .8 / np.abs(u).max()
            if p + len(u) + 3 * SR > n: break
            speech[p:p + len(u)] += u
            ev.append(dict(type="speech", start=p / SR, end=(p + len(u)) / SR, snr=sn, level=float(noise_db + sn), overlap=what == "mix"))
            if what == "mix":
                s, a = active(esc(SOUNDS[rng.integers(len(SOUNDS))], int(rng.integers(40)))); s = s[:int(2.5 * SR)] * amp(noise_db + sn - 3) / a
                q = p + len(u) // 3; e = min(q + len(s), n); sounds[q:e] += s[:e - q]
                ev.append(dict(type="overlap_sound", start=q / SR, end=e / SR, snr=sn - 3))
            p += len(u)
            if what == "whisperbang":
                b = bang(rng) * amp(float(rng.uniform(-14, -4))); q = p + int(.15 * SR)
                bangs[q:q + len(b)] += b; ev.append(dict(type="bang", start=q / SR, end=(q + len(b)) / SR, peak=float(np.abs(b).max()))); p = q + len(b)
        p += int(rng.uniform(.8, 2.0) * SR) if rng.random() < .55 and not sparse else int(rng.uniform(4, 11) * SR)
    noise = noise_bed(kind, n, rng) * amp(noise_db)
    mix = speech + sounds + bangs + noise + 0.002 * amp(noise_db + 40)  # small DC offset too
    mix = np.clip(mix, -1, 1)
    d = os.path.join(OUT, name); os.makedirs(d, exist_ok=True)
    for f, x in (("mix", mix), ("speech", speech), ("sounds", sounds + bangs), ("noise", noise)):
        sf.write(f"{d}/{f}.wav", x.astype(np.float32), SR, subtype="FLOAT")
    fine = np.sqrt(np.convolve(speech ** 2, np.ones(1440) / 1440, "same"))[::480]
    json.dump(dict(name=name, kind=kind, noise_db=noise_db, events=ev, duration=n / SR), open(f"{d}/truth.json", "w"), indent=1)
    np.save(f"{d}/speech_env.npy", fine)
    q = ["ffmpeg", "-y", "-v", "error", "-i", f"{d}/mix.wav"]
    subprocess.check_call(q + ["-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k", f"{d}/{name}.mp3"])
    subprocess.check_call(q + ["-c:a", "aac", "-b:a", "96k", f"{d}/{name}.m4a"])
    print(name, f"{n / SR:.0f}s", {t: sum(e["type"] == t for e in ev) for t in ("speech", "sound", "bang", "overlap_sound")})


if __name__ == "__main__":
    if "--long" in sys.argv:
        h = float(sys.argv[sys.argv.index("--long") + 1])
        a = os.path.join(OUT, "steady_quiet/mix.wav")
        # a real two-hour file: the scenes one after another, looped
        lst = os.path.join(OUT, "long.txt")
        names = ["steady_quiet", "drift_quiet", "hum_quiet", "steady_normal"]
        reps = int(np.ceil(h * 3600 / (4.5 * 60 * len(names))))
        open(lst, "w").write("".join(f"file '{os.path.abspath(OUT)}/{s}/mix.wav'\n" for _ in range(reps) for s in names))
        for ext, c in (("m4a", ["-c:a", "aac", "-b:a", "96k"]), ("mp3", ["-ar", "44100", "-c:a", "libmp3lame", "-b:a", "96k"])):
            subprocess.check_call(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", lst, "-t", str(h * 3600), "-ac", "1", *c, f"{OUT}/long.{ext}"])
        sys.exit()
    only = [a for a in sys.argv[2:] if not a.startswith("-")]
    if only:
        _s = scene
        def scene(name, *a, **k): return _s(name, *a, **k) if name in only else None
    # noise at -58 dBFS: speech at 0 dB SNR sits at -58 dBFS, i.e. barely audible at full phone volume
    scene("steady_quiet", "steady", -56, 1)
    scene("drift_quiet", "drift", -54, 2)
    scene("hum_quiet", "hum", -52, 3)
    scene("steady_normal", "steady", -42, 4)
    scene("drift_loud", "drift", -36, 5)
    scene("sparse_steady", "steady", -54, 6, sparse=True)
    scene("sparse_drift", "drift", -50, 7, sparse=True)
    scene("buried", "steady", -50, 8, snrs=(-10, -8, -5))
    if "clip" in only: scene("clip", "drift", -50, 9, minutes=1.7)  # short file for the browser tests
