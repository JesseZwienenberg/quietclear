"""Writes the untouched mix next to the result, both compared with a reference that went through the same rumble filter."""
import sys, soundfile as sf, os
from scipy.signal import butter, sosfilt
D, SUB, *names = sys.argv[1:]
f = butter(4, 62, "high", fs=48000, output="sos")
for n in names:
    os.makedirs(f"{D}/{n}/cmp", exist_ok=True)
    x, _ = sf.read(f"{D}/{n}/mix.wav"); sf.write(f"{D}/{n}/cmp/original.wav", sosfilt(f, x).astype("float32"), 48000, subtype="FLOAT")
    p = f"{D}/{n}/cmp/cleaned.wav"; os.path.lexists(p) and os.remove(p); os.symlink(os.path.abspath(f"{D}/{n}/{SUB}/result.wav"), p)
