#!/usr/bin/env python3
"""A Dutch scene with known text, spoken by two open Piper voices. dutch.py DATA MODELS make | score SUBDIR"""
import sys, os, json, glob, re
import numpy as np, soundfile as sf
from scipy.signal import resample_poly
sys.path.insert(0, os.path.dirname(__file__))
D, M, what = sys.argv[1:4]
LINES = ["Heb je de sleutels van de schuur nog ergens gezien vandaag?", "Ik denk dat ze gisteren op de keukentafel lagen, naast de krant.", "Morgen om half negen komt de loodgieter voor de kraan in de badkamer.",
         "Zullen we vanavond gewoon soep eten, dan hoeven we niet meer naar de winkel.", "Ze zei dat het gesprek veel beter ging dan ze van tevoren had verwacht.", "Doe je de deur achter je dicht, het tocht hier verschrikkelijk.",
         "Volgens mij heeft de buurman zijn fiets weer voor ons raam gezet.", "Kun je het licht op de gang even uitdoen als je naar boven gaat?", "We moeten het verslag voor vrijdag inleveren, anders zijn we te laat.",
         "Opa vertelde weer hetzelfde verhaal over die lange winter in het noorden.", "Leg de telefoon maar op de plank, dan kan hij daar opladen.", "Ik heb de afspraak verzet naar donderdagmiddag om kwart over drie."]
if what == "make":
    import generate as g
    from piper import PiperVoice
    tts = [PiperVoice.load(glob.glob(f"{M}/vits-piper-{v}/*.onnx")[0]) for v in ("nl_BE-nathalie-medium", "nl_NL-ronnie-medium")]
    rng = np.random.default_rng(5); SR = 48000; n = 520 * SR; sp = np.zeros(n); ev = []; p = 9 * SR; ndb = -52
    for i, t in ((r * 12 + j, LINES[j]) for r in range(4) for j in range(12)):  # every sentence at every level
        a = list(tts[(i // 24 + i) % 2].synthesize(t)); r0 = a[0].sample_rate; k = np.gcd(SR, r0); x = resample_poly(np.concatenate([c.audio_float_array for c in a]), SR // k, r0 // k); x, r = g.active(x); sn = [10, 5, 0, -5][(i + i // 12) % 4]
        x = x * g.amp(ndb + sn) / r; sp[p:p + len(x)] += x; ev.append(dict(type="speech", start=p / SR, end=(p + len(x)) / SR, snr=float(sn), text=t)); p += len(x) + int(rng.uniform(1.5, 5) * SR)
    n = min(n, p + 5 * SR); sp = sp[:n]; ns = g.noise_bed("drift", n, rng) * g.amp(ndb); d = f"{D}/dutch"; os.makedirs(d, exist_ok=True)
    for k, x in (("mix", sp + ns), ("speech", sp), ("noise", ns), ("sounds", sp * 0)): sf.write(f"{d}/{k}.wav", x.astype(np.float32), SR, subtype="FLOAT")
    json.dump(dict(name="dutch", kind="drift", noise_db=ndb, events=ev, duration=n / SR), open(f"{d}/truth.json", "w")); np.save(f"{d}/speech_env.npy", np.sqrt(np.convolve(sp ** 2, np.ones(1440) / 1440, "same"))[::480]); print("dutch scene", n / SR, "s")
else:
    import sherpa_onnx, jiwer
    b = M + "/sherpa-onnx-whisper-base/base-"; R = sherpa_onnx.OfflineRecognizer.from_whisper(encoder=b + "encoder.int8.onnx", decoder=b + "decoder.int8.onnx", tokens=b + "tokens.txt", language="nl", num_threads=1)
    norm = lambda t: " ".join(re.sub(r"[^\w ]", " ", t.lower()).split()); T = json.load(open(f"{D}/dutch/truth.json")); res = {}
    F = [("clean speech", "speech.wav"), ("original", "mix.wav")] + [(a.split("/")[-1][:-4] if a.endswith(".wav") else a, a if a.endswith(".wav") else f"{a}/result.wav") for a in sys.argv[4:]]
    for k, f in F:
        y, _ = sf.read(f"{D}/dutch/{f}")
        for e in T["events"]:
            x = resample_poly(y[int(e["start"] * 48000):int(e["end"] * 48000)], 1, 3); x = np.pad(x / np.abs(x).max() * .5, 8000).astype(np.float32); s = R.create_stream(); s.accept_waveform(16000, x); R.decode_stream(s); res.setdefault(k, {}).setdefault(e["snr"], []).append((norm(e["text"]), norm(s.result.text) or "-"))
    for k, v in res.items(): print(f"{k:14}", " ".join(f"{s:+.0f}dB {100 * jiwer.wer([a for a, _ in v[s]], [b for _, b in v[s]]):5.1f}%" for s in sorted(v)), " all %.1f%%" % (100 * jiwer.wer([a for s in v for a, _ in v[s]], [b for s in v for _, b in v[s]])))
