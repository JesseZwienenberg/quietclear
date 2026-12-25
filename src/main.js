import '@fontsource-variable/atkinson-hyperlegible-next/index.css';
import './style.css';
import { Job, saved } from './engine/job.js';
import { Listen } from './ui/listen.js';
import { Timeline } from './ui/timeline.js';
import { SR, HOP, T_SIL, T_SND, T_TALK } from './core/const.js';

const base = new URL('./', document.baseURI).href, $ = (s) => document.querySelector(s);
const clock = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, q = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${q}` : `${m}:${q}`; };
const span = (s) => (s < 50 ? 'less than a minute' : s < 90 ? 'about 1 minute' : s < 3600 ? `about ${Math.round(s / 60)} minutes` : `about ${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`);
const TYPES = [[T_TALK, 'Talking'], [T_SND, 'Sounds'], [T_SIL, 'Silence']];
const seg = (id, label, opts, note = '') => `<fieldset class="pick" id="${id}"><legend>${label}</legend><div class="opts">${opts.map(([v, t]) => `<label><input type="radio" name="${id}" value="${v}"><span>${t}</span></label>`).join('')}</div>${note ? `<p class="note">${note}</p>` : ''}</fieldset>`;
const swatch = (t) => `<i class="sw s${t}" aria-hidden="true"></i>`;

$('#app').innerHTML = `
<header><b>Quietclear</b><button id="new" class="text" hidden>New recording</button></header>
<main>
<section id="home">
  <h1>Hear what was said.</h1>
  <p class="lead">Pick a noisy recording. The noise goes down, quiet voices come up, and loud moments stay as they were.</p>
  <button id="choose" class="main">Choose a recording</button>
  <button id="trial" class="second">Try 1 minute first</button>
  <p class="note">Everything happens on this device. Your recording is never sent anywhere.</p>
  <ul class="what">
    <li>${swatch(T_TALK)}<span><b>Talking</b> is made clear and brought to one comfortable volume.</span></li>
    <li>${swatch(T_SND)}<span><b>Sounds</b> such as doors and footsteps stay natural, without the noise.</span></li>
    <li>${swatch(T_SIL)}<span><b>Silence</b> becomes calm and quiet.</span></li>
  </ul>
  <p class="note" id="offline"></p>
  <p class="note" id="install" hidden></p>
</section>
<section id="fault" hidden role="alert"><h2 id="fault-title"></h2><p id="fault-text"></p><button id="fault-go" class="main"></button><button id="fault-new" class="second">Choose another recording</button></section>
<section id="work" hidden>
  <h2 id="name"></h2>
  <div id="progress"><div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-label="Progress"><i></i></div><p id="status" aria-live="polite"></p><p class="note" id="keep">Keep this page open and in front. If it closes, it carries on where it stopped.</p></div>
  <div id="view" hidden>
    <div class="tl"><canvas id="tl" tabindex="0" role="slider" aria-label="Position in the recording" aria-valuemin="0"></canvas>
      <div class="tlrow"><span id="t0"></span><span class="legend">${TYPES.map(([t, n]) => `<span>${swatch(t)}${n}</span>`).join('')}</span><span id="t1"></span></div>
      <button id="fit" class="text" hidden>Show whole recording</button></div>
    <div id="preview" hidden><p id="pv-text"></p><div class="row"><button id="pv-use" class="second"></button><button id="pv-undo" class="text">Undo</button></div></div>
    <div class="ab" role="radiogroup" aria-label="What you hear"><label><input type="radio" name="ab" value="before"><span>Original</span></label><label><input type="radio" name="ab" value="after" checked><span>Clean</span></label></div>
    <p class="note mid" id="pending" hidden>This part is not finished yet, so you hear the original.</p>
    <div class="play"><button id="back" class="round" aria-label="Back 10 seconds">−10 s</button><button id="pp" class="round big" aria-label="Play"><svg viewBox="0 0 24 24" aria-hidden="true"><path id="ppi" d="M7 4.5v15l12.5-7.5z"/></svg></button><button id="fwd" class="round" aria-label="Forward 10 seconds">+10 s</button></div>
    <p id="time" class="mid"></p>
    <div class="chips"><button id="talk" class="chip">Next talking part</button><button id="skip" class="chip" aria-pressed="false">Skip silence</button><button id="speed" class="chip" aria-label="Playback speed">1×</button><button id="match" class="chip" aria-pressed="true">Same loudness</button></div>
    <div id="part">${seg('type', '<span id="part-name"></span>', TYPES, '')}</div>
    <div id="set"><h3>Adjust</h3>
      ${seg('noise', 'Noise removal', [[0, 'Gentle'], [1, 'Balanced'], [2, 'Strong']])}
      ${seg('vol', 'Talking volume', [[0, 'Normal'], [1, 'Loud'], [2, 'Extra loud']])}
      ${seg('sounds', 'Other sounds', [[0, 'Keep'], [1, 'Quieter'], [2, 'Remove']])}
      ${seg('silence', 'Silence', [[0, 'Keep'], [1, 'Shorten']], 'Shorten cuts long silences to one second in the saved file.')}
    </div>
  </div>
</section>
</main>
<footer id="foot" hidden><p id="saved" class="note" aria-live="polite" hidden></p><button id="save" class="main"></button></footer>
<input id="file" type="file" accept=".mp3,.m4a,.m4b,.aac,.wav,.mp4,audio/*" hidden>`;

const job = new Job(base), ear = new Listen(), show = (id, on) => { $(id).hidden = !on; };
let wantTrial = false, draft = null, sel = null, lock = null, tick = {}, saving = false;
const tl = new Timeline($('#tl'), { tap(s) { pickPart(s); ear.seek(s); ear.play(s); }, view() { show('#fit', tl.zoomed); times(); } });

// --- pick a file ---
const ask = (trial) => { wantTrial = trial; $('#file').value = ''; $('#file').click(); };
$('#choose').onclick = () => ask(false); $('#trial').onclick = () => ask(true); $('#fault-new').onclick = () => { leave(); ask(false); };
$('#file').onchange = () => { const f = $('#file').files[0]; if (f) begin(() => job.start(f, wantTrial)); };
$('#new').onclick = () => { if (job.stage === 'done' || confirm('Stop and choose another recording? The work so far on this one is removed.')) leave(); };
async function begin(fn) {
  show('#home', false); show('#fault', false); show('#work', true); show('#view', false); show('#new', true); show('#foot', false); show('#progress', true); tick = {}; draft = null; sel = null; ear.attach(null); status();
  awake(); try { await fn(); } catch (e) { fault(e); }
}
function leave() { ear.stop(); job.close(); job.stage = 'idle'; job.info = null; try { localStorage.removeItem('quietclear.job'); } catch { /* fine */ } Job.sweep(null); show('#work', false); show('#fault', false); show('#foot', false); show('#new', false); show('#home', true); sleep(); }

// --- keep the screen on while working ---
async function awake() { try { if (!lock && document.visibilityState === 'visible') { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => (lock = null)); } } catch { /* not offered here */ } }
function sleep() { lock?.release().catch(() => {}); lock = null; }
const working = () => ['copy', 'look', 'find', 'work', 'export'].includes(job.stage);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && working()) awake(); });

// --- job events ---
job.addEventListener('stage', () => { if (job.stage === 'error') return fault(job.error); if (working()) awake(); else sleep(); tick = {}; status(); if (job.stage === 'done') { tl.dirty = true; if (job.trial) { tl.full(); if (!ear.playing) ear.attach(job); } tl.draw(); } });
job.addEventListener('open', () => { show('#view', true); tl.size(); tl.set(job); ear.attach(job); $('#name').textContent = job.name; controls(); times(); pickPart(0); });
job.addEventListener('map', () => { tl.dirty = true; tl.draw(); if (!sel) pickPart(ear.now()); else partRow(); });
job.addEventListener('block', () => { tl.dirty = true; tl.draw(); });
job.addEventListener('tick', (e) => { tick = { ...tick, ...e.detail }; status(); });

function status() {
  const s = job.stage, t = tick; let p = 0, m = '';
  if (s === 'copy') { p = (t.copy || 0) * 0.02; m = 'Reading the recording…'; }
  else if (s === 'look') { p = 0.02; m = 'Taking a first look…'; }
  else if (s === 'find') { p = 0.02 + (t.find || 0) * 0.1; m = 'Looking for a minute with talking…'; }
  else if (s === 'work') { p = 0.03 + (t.share || 0) * 0.94; m = t.seconds == null ? 'Cleaning. Working out how long it takes…' : `Cleaning. ${span(t.seconds)[0].toUpperCase() + span(t.seconds).slice(1)} to go.`; if (t.listen) m += ' You can already listen to the bright parts.'; }
  else if (s === 'export') { p = 0.97 + (t.export || 0) * 0.03; m = 'Putting the file together…'; }
  const on = working(); show('#progress', on || s === 'idle'); const pc = Math.round(p * 100); $('.bar i').style.width = `${Math.max(2, pc)}%`; $('.bar').setAttribute('aria-valuenow', pc);
  if ($('#status').textContent !== m) $('#status').textContent = m;
  $('#save').disabled = !(s === 'done' && (job.trial || job.result)) || saving; show('#foot', !!job.info && s !== 'error');
  $('#save').textContent = saving ? 'Opening…' : s === 'done' ? (job.trial ? 'Clean the whole recording' : 'Save clean recording') : `Save when finished (${pc}%)`;
}

// --- errors: what happened, and what to do ---
const mb = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
function fault(e) {
  const k = String(e?.message || ''), full = k === 'NO_SPACE' || e?.name === 'QuotaExceededError'; ear.stop(); sleep();
  let t = 'Something went wrong', d = 'The work so far is kept. Try again, and it carries on from there.', b = 'Try again', go = () => begin(() => job.resume(saved()));
  if (full) { t = 'Not enough free space'; d = `This recording needs ${e.need ? `about ${mb(e.need)}` : 'more space'} while it is being cleaned${e.free ? `, and the browser has ${mb(Math.max(0, e.free))} available` : ''}. Free up some space on your phone, then try again.`; b = e.need ? 'Choose a recording' : 'Try again'; if (e.need) go = () => ask(wantTrial); }
  else if (k === 'NOT_AUDIO') { t = 'This file could not be read as a recording'; d = 'It may be damaged, or not an audio file. Check that it plays on your phone, or choose an .mp3 or .m4a file.'; b = 'Choose a recording'; go = () => ask(wantTrial); }
  else if (k === 'UNSUPPORTED_CODEC') { t = 'This phone cannot open this kind of file'; d = 'Update your phone to the newest version, or save the recording as .mp3 or .m4a in another app and choose it again.'; b = 'Choose a recording'; go = () => ask(wantTrial); }
  else if (k === 'TOO_SHORT') { t = 'This recording is too short'; d = 'It holds less than half a second of sound. Choose a longer one.'; b = 'Choose a recording'; go = () => ask(wantTrial); }
  else if (k === 'NO_STORAGE') { t = 'No room to work in a private window'; d = 'Private browsing does not let the app keep its working files. Open this page in a normal window and choose the recording again.'; b = 'Reload'; go = () => location.reload(); }
  else if (k === 'GONE') { t = 'The recording is no longer here'; d = 'The browser cleared its working files, so this one has to start again.'; b = 'Choose a recording'; go = () => ask(false); }
  $('#fault-title').textContent = t; $('#fault-text').textContent = d; $('#fault-go').textContent = b; $('#fault-go').onclick = go; $('#fault-new').hidden = b !== 'Try again';
  show('#work', false); show('#home', false); show('#foot', false); show('#fault', true); show('#new', true);
}

// --- listening ---
const PLAY = 'M7 4.5v15l12.5-7.5z', PAUSE = 'M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z', SPEEDS = [1, 1.25, 1.5, 2, 0.75];
$('#pp').onclick = () => (ear.playing ? ear.pause() : ear.play());
$('#back').onclick = () => { ear.seek(ear.now() - 10 * SR); pickPart(ear.pos); }; $('#fwd').onclick = () => { ear.seek(ear.now() + 10 * SR); pickPart(ear.pos); };
$('#talk').onclick = () => { const p = ear.nextTalk(); if (p == null) return flash('No more talking after this point.'); pickPart(p); ear.play(p); };
$('#skip').onclick = () => ear.setSkip(!ear.skip); $('#match').onclick = () => ear.setMatch(!ear.match);
$('#speed').onclick = () => ear.setSpeed(SPEEDS[(SPEEDS.indexOf(ear.speed) + 1) % SPEEDS.length]);
document.querySelectorAll('[name=ab]').forEach((r) => (r.onchange = () => ear.setMode(r.value)));
ear.addEventListener('change', () => {
  $('#ppi').setAttribute('d', ear.playing ? PAUSE : PLAY); $('#pp').setAttribute('aria-label', ear.playing ? 'Pause' : 'Play'); $('#skip').setAttribute('aria-pressed', ear.skip); $('#match').setAttribute('aria-pressed', ear.match); $('#speed').textContent = `${ear.speed}×`; $('#speed').setAttribute('aria-label', `Playback speed ${ear.speed}`);
  document.querySelector(`[name=ab][value=${ear.mode}]`).checked = true; show('#pending', ear.pending && ear.playing && ear.mode === 'after'); times(); tl.draw(ear.now()); if (ear.playing) loop();
});
let looping = false; function loop() { if (looping) return; looping = true; let n = 0; const f = () => { if (!ear.playing) { looping = false; return; } if (n++ % 3 === 0) { const p = ear.now(); tl.follow(p); tl.draw(p); times(); } requestAnimationFrame(f); }; f(); }
function times() {
  if (!job.info) return; const p = ear.now(), [a, b] = job.range(); $('#time').textContent = `${clock(p / SR)} of ${clock(job.info.samples / SR)}`; $('#t0').textContent = clock((tl.a * HOP) / SR); $('#t1').textContent = clock((tl.b * HOP) / SR);
  const c = $('#tl'); c.setAttribute('aria-valuemax', Math.round(b / SR)); c.setAttribute('aria-valuenow', Math.round(p / SR)); c.setAttribute('aria-valuetext', clock(p / SR)); job.focus = Math.floor(p / HOP / 3000);
  if (sel && ear.playing && (p < sel.a * HOP || p >= sel.b * HOP)) pickPart(p);
}
$('#tl').onkeydown = (e) => { const d = { ArrowRight: 5, ArrowLeft: -5, PageUp: 60, PageDown: -60 }[e.key]; if (d) { e.preventDefault(); ear.seek(ear.now() + d * SR); pickPart(ear.pos); } else if (e.key === ' ') { e.preventDefault(); $('#pp').click(); } else if (e.key === '+' || e.key === '=') tl.zoom(1.5); else if (e.key === '-') tl.zoom(1 / 1.5); };
$('#fit').onclick = () => { tl.full(); tl.draw(); show('#fit', false); times(); };

// --- correct a part ---
function pickPart(s) { const f = s / HOP; sel = job.segments().find((g) => f >= g.a && f < g.b) || null; partRow(); tl.draw(ear.now(), sel); }
function partRow() { if (sel) { const m = (sel.a + sel.b) / 2; sel = job.segments().find((g) => m >= g.a && m < g.b) || sel; } show('#part', !!sel); if (!sel) return; $('#part-name').textContent = `This part, ${clock(sel.a / 100)} to ${clock(sel.b / 100)}, is`; const r = document.querySelector(`[name=type][value="${sel.type}"]`); if (r) r.checked = true; }
document.querySelectorAll('[name=type]').forEach((r) => (r.onchange = () => { if (sel && +r.value !== sel.type) { const s = sel; sel = { ...s, type: +r.value }; job.retype(s, +r.value); pickPart((s.a + s.b) / 2 * HOP); } }));

// --- settings with a quick preview ---
const MAP = { noise: 'noise', vol: 'talk', sounds: 'sounds' };
function controls() { for (const [id, k] of Object.entries(MAP)) document.querySelector(`[name=${id}][value="${job.set[k]}"]`).checked = true; document.querySelector(`[name=silence][value="${+job.cut}"]`).checked = true; show('#preview', false); draft = null; tl.pre = null; }
for (const id of Object.keys(MAP)) document.querySelectorAll(`[name=${id}]`).forEach((r) => (r.onchange = change));
document.querySelectorAll('[name=silence]').forEach((r) => (r.onchange = () => job.setCut(r.value === '1')));
async function change() {
  const set = Object.fromEntries(Object.entries(MAP).map(([id, k]) => [k, +document.querySelector(`[name=${id}]:checked`).value]));
  if (Object.keys(set).every((k) => set[k] === job.set[k])) { job.preview = null; return controls(), tl.draw(ear.now(), sel, null); }
  draft = set; const at = ear.now(), was = ear.playing; show('#preview', true); $('#pv-use').textContent = job.trial ? 'Use this' : 'Use for the whole recording'; $('#pv-text').textContent = 'Making a short preview…'; $('#pv-use').disabled = false;
  try {
    const p = await job.makePreview(at, set); if (!p || draft !== set) return; tl.draw(at, sel, p); $('#pv-text').textContent = `Preview from ${clock(p.from / SR)} to ${clock((p.from + p.data.length) / SR)}. The rest still has the old setting.`; if (was) ear.play(Math.max(p.from, at));
  } catch (e) { $('#pv-text').textContent = e.message === 'NOT_YET' ? 'No preview here yet: this part has not been looked at. You can still use the setting.' : 'The preview did not work this time. You can still use the setting.'; if (e.message !== 'NOT_YET') console.warn(e); }
}
$('#pv-use').onclick = () => { const s = draft; if (!s) return; const p = ear.now(), on = ear.playing; job.apply(s); controls(); tl.draw(p, sel, null); if (on) ear.play(p); };
$('#pv-undo').onclick = () => { job.preview = null; controls(); tl.draw(ear.now(), sel, null); if (ear.playing) ear.play(ear.now()); };

// --- save ---
function flash(t) { $('#saved').textContent = t; show('#saved', true); clearTimeout(flash.t); flash.t = setTimeout(() => show('#saved', false), 6000); }
$('#save').onclick = async () => {
  if (job.trial) { ear.stop(); await job.wholeFile(); tl.full(); tl.draw(); controls(); times(); return; }
  saving = true; status();
  try {
    const f = await job.file(), touch = matchMedia('(pointer: coarse)').matches;
    if (touch && navigator.canShare?.({ files: [f] })) { try { await navigator.share({ files: [f] }); flash('Done. The cleaned recording stays here until you choose a new one.'); return; } catch (e) { if (e.name === 'AbortError') return; } }
    const a = document.createElement('a'), u = URL.createObjectURL(f); a.href = u; a.download = f.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 120000); flash(`Saved to your downloads as “${f.name}”.`);
  } catch (e) { console.warn(e); flash('Saving did not work. Try once more.'); } finally { saving = false; status(); }
};

// --- offline and home screen ---
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('./sw.js').catch(() => {}); $('#offline').textContent = navigator.serviceWorker.controller ? 'Ready to use without internet.' : 'Getting ready for use without internet…';
  navigator.serviceWorker.ready.then(() => ($('#offline').textContent = 'Ready to use without internet.'));
}
const ios = /iPhone|iPad/.test(navigator.userAgent), alone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (ios && !alone) { $('#install').textContent = 'To keep it on your home screen: tap Share, then Add to Home Screen.'; show('#install', true); }
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); const b = document.createElement('button'); b.className = 'text'; b.textContent = 'Add to home screen'; b.onclick = () => e.prompt(); $('#install').replaceChildren(b); show('#install', true); });

// --- carry on after the page was closed ---
const m = saved();
if (m && m.info && m.stage !== 'idle') begin(() => job.resume(m)); else Job.sweep(null);
window.quietclear = { job, ear, tl }; // for the automated tests
