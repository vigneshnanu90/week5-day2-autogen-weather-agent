import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Globe } from './globe.js';
import { ACCENT, fromWmo, describeWmo, fromText, compass, uvBand } from './weather.js';

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

/* ============================ the Earth ============================ */
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.toneMapping = THREE.ACESFilmicToneMapping;

const globe = new Globe(renderer, canvas);
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
composer.addPass(new RenderPass(globe.scene, globe.camera));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.45, 0.55, 0.82));
composer.addPass(new OutputPass());

/** Centre the globe in the space left free by the weather card and the agent panel, and size it to fit. */
function layout() {
  const w = innerWidth, h = innerHeight, cam = globe.camera;
  renderer.setSize(w, h, false); composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h);
  const card = $('wx').getBoundingClientRect(), panel = document.querySelector('.panel').getBoundingClientRect();
  let cx, cy, size;
  if (w > 900) { cx = (card.right + panel.left) / 2; cy = h / 2; size = Math.min(panel.left - card.right, h) * 0.84; }
  else { cx = w / 2; cy = (card.bottom + panel.top) / 2; size = Math.min(w, panel.top - card.bottom) * 0.9; }
  const dx = w / 2 - cx, dy = h / 2 - cy;
  const fullH = h + 2 * Math.abs(dy);
  cam.aspect = w / h;
  cam.setViewOffset(w + 2 * Math.abs(dx), fullH, dx > 0 ? 2 * dx : 0, dy > 0 ? 2 * dy : 0, w, h);
  cam.updateProjectionMatrix();
  // distance at which the globe (plus its glow) spans `size` pixels
  const pxPerTan = fullH / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)));
  const tanA = Math.max(40, size) / 2 / pxPerTan;
  globe.setFitDistance((2 * 1.12) / Math.sin(Math.atan(tanA)));
}
addEventListener('resize', layout);
new ResizeObserver(layout).observe($('wx'));
layout();

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  globe.update(dt, clock.elapsedTime);
  composer.render(dt);
});

/* ============================ weather card ============================ */
const ICON = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  cloud: '<path d="M7.5 18h9.5a3.5 3.5 0 0 0 .4-6.98 5 5 0 0 0-9.6-1.1A4 4 0 0 0 7.5 18z"/>',
  partly: '<circle cx="8" cy="8" r="3"/><path d="M8 2.5v1.2M2.5 8h1.2M4.1 4.1l.9.9M11.9 4.1l-.9.9"/><path d="M9.5 19.5h8a3 3 0 0 0 .3-5.98 4.3 4.3 0 0 0-8.2-.9A3.4 3.4 0 0 0 9.5 19.5z"/>',
  rain: '<path d="M7.5 15h9.5a3.5 3.5 0 0 0 .4-6.98 5 5 0 0 0-9.6-1.1A4 4 0 0 0 7.5 15z"/><path d="M9 18l-1 2.5M13 18l-1 2.5M17 18l-1 2.5"/>',
  storm: '<path d="M7.5 15h9.5a3.5 3.5 0 0 0 .4-6.98 5 5 0 0 0-9.6-1.1A4 4 0 0 0 7.5 15z"/><path d="M13 15.5l-2.5 3.5h3l-2 3.5"/>',
  snow: '<path d="M7.5 15h9.5a3.5 3.5 0 0 0 .4-6.98 5 5 0 0 0-9.6-1.1A4 4 0 0 0 7.5 15z"/><path d="M9 18.5v.01M12.5 20.5v.01M16 18.5v.01M10.5 22v.01M14.5 22v.01" stroke-width="2.4"/>',
  fog: '<path d="M4 9h16M3 13h18M5 17h14M8 21h8"/>',
};
const ICON_FOR = { clear: 'sun', heat: 'sun', partly: 'partly', cloud: 'cloud', rain: 'rain', storm: 'storm', snow: 'snow', fog: 'fog' };
const svg = key => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ICON[ICON_FOR[key] || 'cloud']}</svg>`;

function showCard(state) {
  $('wxEmpty').classList.toggle('hidden', state !== 'empty');
  $('wxLoading').classList.toggle('hidden', state !== 'loading');
  $('wxBody').classList.toggle('hidden', state !== 'body');
}
function setAccent(key) {
  const c = ACCENT[key] || ACCENT.idle;
  document.documentElement.style.setProperty('--accent', c);
  globe.setAccent(c);
}
const localTime = (offset, d = new Date()) => new Date(d.getTime() + offset * 1000).toISOString().slice(11, 16);

async function geocode(place) {
  const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=${encodeURIComponent(place)}`);
  return (await r.json()).results?.[0] || null;
}
async function fetchWeather(loc) {
  const p = new URLSearchParams({
    latitude: loc.latitude, longitude: loc.longitude, timezone: 'auto', forecast_days: 4,
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_direction_10m,weather_code',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max,sunset',
  });
  const r = await fetch(`https://api.open-meteo.com/v1/forecast?${p}`);
  if (!r.ok) throw new Error('weather unavailable');
  return r.json();
}

let clockTimer = null, liveKey = null;
function renderWeather(loc, w) {
  const c = w.current, d = w.daily, off = w.utc_offset_seconds || 0;
  liveKey = fromWmo(c.weather_code, c.temperature_2m);
  setAccent(liveKey);
  $('wCity').textContent = loc.name;
  $('wRegion').textContent = [loc.admin1, loc.country].filter(Boolean).join(', ');
  const tick = () => { $('wTime').textContent = `Local time ${localTime(off)}`; };
  tick(); clearInterval(clockTimer); clockTimer = setInterval(tick, 20000);

  $('wIcon').innerHTML = svg(liveKey);
  $('wTemp').replaceChildren(document.createTextNode(Math.round(c.temperature_2m)), el('small', null, '°C'));
  $('wCond').textContent = describeWmo(c.weather_code);
  const sunset = d.sunset?.[0] ? ` · Sunset ${d.sunset[0].slice(11, 16)}` : '';
  $('wSummary').textContent = `Feels like ${Math.round(c.apparent_temperature)}° · Today ${Math.round(d.temperature_2m_max[0])}° / ${Math.round(d.temperature_2m_min[0])}°${sunset}`;

  $('wHum').textContent = `${c.relative_humidity_2m}%`;
  $('wWind').replaceChildren(document.createTextNode(`${Math.round(c.wind_speed_10m)} km/h`), el('small', null, compass(c.wind_direction_10m)));
  const rain = d.precipitation_probability_max?.[0];
  $('wRain').textContent = rain == null ? '–' : `${rain}%`;
  const uv = d.uv_index_max?.[0];
  $('wUv').replaceChildren(document.createTextNode(uv == null ? '–' : Math.round(uv)), el('small', null, uvBand(uv)));

  const days = $('wDays'); days.replaceChildren();
  for (let i = 1; i < d.time.length; i++) {
    const row = el('div', 'day');
    const name = new Date(`${d.time[i]}T12:00:00Z`).toLocaleDateString('en', { weekday: 'short', timeZone: 'UTC' });
    const ico = el('div', 'ico'); ico.innerHTML = svg(fromWmo(d.weather_code[i], d.temperature_2m_max[i]));
    const t = el('div', 't', `${Math.round(d.temperature_2m_max[i])}°`); t.append(el('span', null, `${Math.round(d.temperature_2m_min[i])}°`));
    const pr = d.precipitation_probability_max?.[i];
    row.append(el('div', null, name), ico, el('div', 'desc', `${describeWmo(d.weather_code[i])}${pr ? ` · ${pr}% rain` : ''}`), t);
    days.append(row);
  }
  showCard('body');
}

let journey = 0;
async function visit(place) {
  const id = ++journey;
  $('wxLoadingText').textContent = `Finding ${place}…`;
  showCard('loading');
  let loc = null;
  try { loc = await geocode(place); } catch { /* handled below */ }
  if (id !== journey) return;
  if (!loc) { $('wxLoadingText').textContent = `Couldn't find "${place}" on the map.`; $('wxLoading').querySelector('.spinner').classList.add('hidden'); return; }
  $('wxLoading').querySelector('.spinner').classList.remove('hidden');
  const flight = globe.flyTo(loc.latitude, loc.longitude);       // the Earth turns while the weather loads
  try {
    const w = await fetchWeather(loc);
    if (id === journey) renderWeather(loc, w);
  } catch {
    if (id === journey) { $('wxLoadingText').textContent = `Live weather for ${loc.name} is unavailable right now.`; }
  }
  await flight;
}

/* ============================ agent panel ============================ */
const SUGGEST = ['Chennai', 'Will it rain in Mumbai today?', 'Is Delhi facing a heatwave?', 'Snow in Shimla?', 'London weather right now', 'Any storm alerts in Tokyo?'];
SUGGEST.forEach(s => { const b = el('button', 'chip', s); b.type = 'button'; b.onclick = () => { $('q').value = s; ask(s); }; $('chips').append(b); });
$('reflect').addEventListener('change', e => {
  $('reflectState').textContent = e.target.checked ? 'on: agent writes the answer' : 'off: shows the raw tool output';
});
$('askForm').addEventListener('submit', e => { e.preventDefault(); const q = $('q').value.trim(); if (q) ask(q); });
fetch('/api/info').then(r => r.json()).then(i => { $('modelName').textContent = `AssistantAgent · ${i.model}`; }).catch(() => {});

let busy = false, steps = [];
function setBusy(b) { busy = b; $('go').disabled = b; $('go').textContent = b ? '…' : 'Ask'; globe.setScanning(b); }
function resetPanel() {
  $('empty').classList.add('hidden'); $('err').replaceChildren();
  ['tlWrap', 'ansWrap', 'srcWrap'].forEach(id => $(id).classList.add('hidden'));
  $('timeline').replaceChildren(); $('answer').replaceChildren(); $('sources').replaceChildren();
  steps = [];
}
function addStep(event, desc, code) {
  steps.forEach(s => { s.classList.remove('active'); s.classList.add('done'); });
  $('tlWrap').classList.remove('hidden');
  const li = el('li', 'active');
  li.append(el('span', 'dot'), el('div', 't', event), el('div', 'd', desc));
  if (code) li.append(el('code', 'call', code));
  $('timeline').append(li); steps.push(li);
}
const finishSteps = () => steps.forEach(s => { s.classList.remove('active'); s.classList.add('done'); });
const showError = msg => $('err').replaceChildren(el('div', 'error', msg));

function renderLines(lines) {
  $('ansWrap').classList.remove('hidden');
  const box = $('answer'); box.replaceChildren();
  lines.forEach((line, i) => {
    const card = el('div', 'line'); card.style.animationDelay = `${i * 120}ms`;
    const span = el('span', 'caret'); const txt = el('div', 'txt'); txt.append(span);
    card.append(el('div', 'n', String(i + 1).padStart(2, '0')), txt); box.append(card);
    let c = 0;
    setTimeout(function type() {
      c += 2; span.textContent = line.slice(0, c);
      if (c < line.length) setTimeout(type, 14); else span.classList.remove('caret');
    }, 200 + i * 360);
  });
  $('body').scrollTo({ top: 0, behavior: 'smooth' });
}
function renderRaw(content) {
  $('ansWrap').classList.remove('hidden');
  $('answer').replaceChildren(el('pre', 'raw', content),
    el('div', 'raw-note', 'This is the raw tool output. Turn reflect_on_tool_use back on and the agent writes 3 readable lines instead.'));
}
function renderSources(results) {
  if (!results.length) return;
  $('srcWrap').classList.remove('hidden');
  results.forEach((r, i) => {
    const a = el('a', 'src'); a.style.animationDelay = `${i * 60}ms`;
    if (/^https?:\/\//.test(r.url || '')) { a.href = r.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    a.append(el('div', 'h', r.title || 'Untitled'));
    const when = r.date ? new Date(r.date) : null;
    const meta = [r.source, when && !isNaN(when) ? when.toLocaleDateString([], { month: 'short', day: 'numeric' }) : ''].filter(Boolean).join(' · ');
    if (meta) a.append(el('div', 'm', meta));
    $('sources').append(a);
  });
}

function handle(ev) {
  switch (ev.type) {
    case 'tool_call':
      addStep('ToolCallRequestEvent', 'The agent chose to call its tool', ev.display);
      if (ev.args?.city) visit(ev.args.city);
      break;
    case 'tool_result':
      addStep('ToolCallExecutionEvent', ev.results.length ? `DuckDuckGo returned ${ev.results.length} result${ev.results.length > 1 ? 's' : ''}` : 'No headlines found for today');
      renderSources(ev.results);
      break;
    case 'answer':
      addStep('TextMessage', 'reflect_on_tool_use=True: the agent wrote its answer' + (ev.tokens ? ` · ${ev.tokens} tokens` : ''));
      renderLines(ev.lines);
      if (!liveKey) { const k = fromText(ev.raw); if (k) setAccent(k); }
      break;
    case 'raw':
      addStep('ToolCallSummaryMessage', 'reflect_on_tool_use=False: the raw tool output is passed straight through');
      renderRaw(ev.content);
      break;
    case 'error': showError(ev.message); break;
    case 'done': finishSteps(); break;
  }
}

async function ask(question) {
  if (busy) return;
  resetPanel(); setBusy(true); liveKey = null;
  addStep('Task', `"${question}"`);
  try {
    const res = await fetch('/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, reflect: $('reflect').checked }) });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(Array.isArray(j.detail) ? j.detail.map(d => d.msg).join('; ') : (j.detail || res.statusText));
    }
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) handle(JSON.parse(line)); }
    }
  } catch (e) { showError(`Request failed: ${e.message}`); }
  finally { finishSteps(); setBusy(false); }
}

// Preview a city without asking the agent: /?city=Chennai
const preview = new URLSearchParams(location.search).get('city');
if (preview) setTimeout(() => visit(preview), 400);
