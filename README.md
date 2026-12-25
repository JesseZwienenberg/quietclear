# Quietclear

A phone-first web app that cleans up long, noisy recordings. It finds the talking, makes it clear and brings it to one comfortable volume, keeps other sounds natural, and turns noise-only stretches into calm silence. Loud moments never get louder.

**App: https://jessezwienenberg.github.io/quietclear/**

Everything runs in the browser on your own device. There is no server, no account and no tracking, and the page's security policy does not let it connect to any other site.

## Use it

1. Open the app, tap **Choose a recording**, and pick an `.mp3` or `.m4a`.
2. Keep the page open and in front while it works. If it closes, open it again and it carries on.
3. Listen, switch between **Original** and **Clean**, and tap **Save clean recording**.

Home screen: on iPhone, tap Share, then **Add to Home Screen**. On Android, open the Chrome menu, then **Add to Home screen**. After the first load it works without internet.

## How it works

| Step | What happens |
| --- | --- |
| Read | [Mediabunny](https://mediabunny.dev) and WebCodecs decode only the stretch that is needed. A WebAssembly decoder steps in where the browser has none. |
| Look | Blocks of 30 s. Silero VAD listens twice: to the recording, and to a lightly cleaned copy with its level evened out. Other sounds are found by comparing each frequency band with the local noise. |
| Learn the noise | Averaged over frames that hold nothing else, per 10 s, so it follows noise that changes. Without such frames it falls back to minimum statistics. |
| Clean talking | DPDFNet-2 at 48 kHz, a trace of the untouched voice, some of the plain cleaned version, gentle EQ and de-essing. |
| Clean sounds | Log-spectral-amplitude noise reduction, smoothed forwards and backwards in time, with onsets protected. No speech model. |
| Loudness | One gain per phrase, about -16 LUFS. Bangs are kept at or below their own level. Then a look-ahead true-peak limiter. |
| Join | Each block carries half a second of overlap, which is faded into the next one. |
| Save | `.m4a` where the browser can encode AAC, otherwise `.mp3`. The encoder's start delay is measured and removed, and the peaks of the finished file are checked. |

Each block depends only on the audio, the analysis nearby and the settings. That is what makes parallel work, resuming, previews and correcting a single part possible.

## Measured results

Eight generated scenes of 4.5 minutes, 99 spoken passages, three kinds of noise (real air conditioning, drifting broadband, mains hum), speech from 20 dB above the noise to 10 dB below it, plus household sounds and bangs. The numbers come from the same code the app runs.

| Check | Result |
| --- | --- |
| Speech time detected as talking | 99.8% (100% down to -5 dB, 96.4% at -10 dB) |
| Detected talking that really is talking | 88%. When in doubt, it chooses talking |
| Speech loudness | median -17.8 LUFS, 95% of passages within 3 dB of that |
| True peak | -2.1 dBTP or lower before encoding, -1.9 dBTP or lower in the saved files checked |
| Bangs and other loud moments (peak above -6 dBFS) | none louder than in the original |
| Noise-only stretches | from -36…-56 dBFS down to about -68 dBFS |
| Household sounds | all 60 audible, at least 20 dB above the silence |
| Length, Silence set to Keep | within 42 ms |

Intelligibility by speech level relative to the noise (0 to 1, higher is better):

| | -10 dB | -8 | -5 | 0 | +5 | +10 | +20 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| STOI, original | 0.474 | 0.478 | 0.635 | 0.776 | 0.877 | 0.940 | 0.973 |
| STOI, cleaned | 0.562 | 0.612 | 0.788 | 0.893 | 0.944 | 0.960 | 0.972 |
| Extended STOI, original | 0.140 | 0.170 | 0.313 | 0.498 | 0.692 | 0.819 | 0.923 |
| Extended STOI, cleaned | 0.257 | 0.339 | 0.579 | 0.765 | 0.873 | 0.911 | 0.949 |
| Word errors, original (%) | 100 | 100 | 69.8 | 28.3 | 8.4 | 7.5 | 1.2 |
| Word errors, cleaned (%) | 91.4 | 83.1 | 58.0 | 22.4 | 6.6 | 2.5 | 0.0 |

- At +20 dB there is hardly any noise to remove. STOI is level there, and single passages can lose up to 0.02 because spiky voices are rounded off to reach the target loudness.
- SI-SDR improves up to +5 dB and falls above that (10 dB: 11.7 to 10.2). It counts the intended EQ and levelling as errors.
- Word errors use Whisper base.en against its own transcript of the clean speech.
- **Dutch:** 48 passages from two synthetic voices. All speech was detected and STOI improves, but Whisper base made about as many errors after cleaning (49%) as before (50%), and somewhat more at +5 dB (34% against 26%). The recogniser is weak here: it gets 18% wrong on perfectly clean speech.

### Models compared

Same passages, speech stage only (average over all levels):

| Candidate | STOI | Ext. STOI | SI-SDR | Word errors | Time per 10 ms, WebAssembly, one thread |
| --- | --- | --- | --- | --- | --- |
| Original | 0.785 | 0.569 | -1.6 | 33.5% | |
| Noise profile only | 0.808 | 0.627 | 2.0 | 33.5% | |
| DeepFilterNet3 | 0.854 | 0.725 | 2.1 | 35.9% | 0.4 ms |
| **DPDFNet-2 48 kHz** | 0.871 | 0.748 | 2.7 | 31.7% | 3.2 ms |
| **DPDFNet-2 + 20% noise-profile version** | 0.873 | 0.742 | 2.7 | 31.1% | |
| Noise reduction before DPDFNet-2 | 0.858 | 0.727 | 2.7 | not run | |
| Noise reduction before DeepFilterNet3 | 0.837 | 0.697 | 2.1 | not run | |

### Decisions

- **DPDFNet-2** gives the best quality and is fast enough. The published ONNX file handles 10 ms per call. `tools/export_dpdfnet_block.py` lays the same weights out for one second per call, which is 2.3 times faster and gives the same output.
- **DPDFNet-8 at 48 kHz was not compared.** Its file could not be reached from the build environment. It needs three times the computation.
- **No noise reduction before the model.** It made every score worse.
- **A trace of the untouched voice** (6%, below 4 kHz) stays in. In the first Dutch check it saved words the model removed. In the finished chain that gain was not visible, but it did no harm.
- **Listening to a cleaned copy** raised detection on the most deeply buried scene from about 52% to 98%.
- **Stereo becomes mono.** If the channels cancel or one is dead, the better one is used.
- **"Loud"** is the default talking volume, because that is the -16 LUFS setting.
- **WebAssembly, one thread per worker, two or three workers.** This needs no special server headers. WebGPU was not used: the model is mostly small recurrent steps, which suit it badly.
- **Shorten** affects the saved file only, so the timeline stays in step with the original.
- One recording is kept at a time. Its working files go when you pick another.

## Limits

- Words buried too deep stay unclear. The app never makes speech up.
- Speech-like sounds, such as a creaking door, can be taken for talking and lifted. Tap the part and change its type.
- Detecting talking also picks up faint voices in the background noise itself.
- Private windows have no file storage, so the app asks for a normal window.
- A two-hour recording needs about 900 MB of free space while it is being cleaned.
- Without WebCodecs, only AAC-LC and MP3 can be read.

## Tests

**Two hours, phone-size Chromium, two workers on a two-core server:** finished. The browser was closed completely after 120 of 240 blocks, and the job carried on from there. The tab peaked at 739 MB and stayed level over the whole run, the saved file is 24 ms longer than the original, and no working files were left behind. It took 54 minutes while other tests ran on the same two cores.

**Speed:** the 1.7-minute test clip took 0.15 to 0.26 times its own length on an Apple M1 build machine (WebKit, two workers).

GitHub Actions runs the whole flow in Chromium, WebKit, Safari on macOS and Safari on a simulated iPhone, on every push. That covers `.m4a` and `.mp3` from pick to save, resuming after a reload, the trial minute, the settings, correcting a part, airplane mode, and a check that nothing but the app's own files is requested. The file picker and share sheet are system screens that a test cannot press.

```sh
npm ci --ignore-scripts && npm run build && npm run preview
pip install numpy scipy soundfile pystoi pyloudnorm jiwer sherpa-onnx matplotlib
python tests/quality/generate.py test-data            # test recordings, never committed
node tests/quality/detect.js test-data steady_quiet   # detection
node tests/quality/process.js test-data out steady_quiet && python tests/quality/check.py test-data out --png steady_quiet
npx playwright test                                   # needs: generate.py test-data clip
node tests/e2e/long.mjs test-data/long.m4a            # needs: generate.py test-data --long 2
```

Audio formats are in `.gitignore`, and the deploy stops if an audio file is ever committed.

## Licences

The app is MIT. Hosted with it, full texts in [`licenses/`](licenses):

| Part | Licence |
| --- | --- |
| [DPDFNet](https://github.com/ceva-ip/DPDFNet) (Ceva), weights unchanged, graph re-laid out | Apache-2.0 |
| [Silero VAD](https://github.com/snakers4/silero-vad) | MIT |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) | MIT |
| [Mediabunny](https://github.com/Vanilagy/mediabunny) and its MP3 encoder extension | MPL-2.0 |
| [LAME](https://lame.sourceforge.io/), inside that extension | LGPL |
| [Symphonia](https://github.com/pdeljanov/Symphonia), in `public/wasm`, source in `wasm/decoder` | MPL-2.0 |
| [Atkinson Hyperlegible Next](https://www.brailleinstitute.org/freefont/) | OFL-1.1 |

Used only for testing and not included: MS-SNSD speech and noise, ESC-50 sounds (CC BY-NC), Whisper, Piper voices, DeepFilterNet3.
