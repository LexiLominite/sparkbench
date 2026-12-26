'use strict';
/* SparkBench viewer. Reads the published snapshot (data.json, summary.json, workloads.json); never contacts a model server. */

// ---------------------------------------------------------------- utilities
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
function rich(value) {
  return esc(value).replace(/\*\*([^\n]+?)\*\*|`([^`\n]+)`|==([^\n]+?)==/g, (_, bold, code, mark) => {
    if (bold !== undefined) return `<strong>${bold}</strong>`;
    if (code !== undefined) return `<code class="inline-code">${code}</code>`;
    return `<mark class="metric-pill">${mark}</mark>`;
  });
}
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const fmt = (v, d = 1) => isNum(v) ? v.toLocaleString('en', {minimumFractionDigits: d, maximumFractionDigits: d}) : '—';
const fmtInt = v => isNum(v) ? Math.round(v).toLocaleString('en') : '—';
const val = (v, unit = '', d = 1) => v == null ? 'Not recorded' : `${fmt(v, d)}${unit ? ' ' + unit : ''}`;
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : '';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// "11 October 2026", or with month: 'short' "11 Oct"; built by hand so every browser prints the same thing.
const dayLabel = (iso, opts = {day: 'numeric', month: 'long', year: 'numeric'}) => {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? iso + 'T12:00:00Z' : iso), month = MONTHS[d.getUTCMonth()];
  return [opts.day ? d.getUTCDate() : '', opts.month === 'short' ? month.slice(0, 3) : month, opts.year ? d.getUTCFullYear() : ''].filter(Boolean).join(' ');
};

// ---------------------------------------------------------------- constants and state
const WORKLOADS = ['writing', 'coding', 'chat'];
const RACE_MODES = ['frontier', 'hard10', 'coding', 'writing', 'chat'];
const RACE_LABELS = {frontier: 'Frontier 2026', hard10: 'Hard-10 Finish', coding: 'Coding', writing: 'Writing', chat: 'Chat'};
const METRICS = {
  decode_tps: {label: 'Output speed', unit: 'tok/s', digits: 1, low: false},
  ttft_s: {label: 'First token', unit: 's', digits: 3, low: true},
  prefill_tps: {label: 'Prompt speed', unit: 'tok/s', digits: 0, low: false},
  end_to_end_tps: {label: 'End-to-end speed', unit: 'tok/s', digits: 1, low: false},
};
const metricKeys = Object.keys(METRICS);
const COOKIE = 'sparkbench_preferences_v1';
const ENGINE_SLOT = {TensorFold: 1, 'oMLX / Splash-M1': 1, Ollama: 2, vLLM: 3};
const STUDY_PROTOCOL = 'tensorfold-quant-study-20261011';
const SOURCE_LABELS = {
  'sparkbench-workloads-v1': '30 Sep suite',
  'tensorfold-supplementary-20260929': '29 Sep archive',
  [STUDY_PROTOCOL]: '11 Oct study',
};
const TAPE_TOKENS = 512;
const HARD10_SPEEDUP = 60; // 60x time-lapse so an 863 s real reasoning run finishes in ~14 s
const RACE_DEFAULTS = [
  ['Qwen3.8-Flash-Next', 'TensorFold'], ['gemma4:26b', 'Ollama'], ['Qwen3.8-27B-NVFP4', 'TensorFold'],
  ['gpt-oss:120b-a5.1b-mxfp4', 'Ollama'],
  ['nvidia_NVIDIA-Nemotron-3-Super-120B-A12B-NVFP4', 'vLLM'], ['Qwen3.8-27B-BF16', 'vLLM'],
];
const GB10_BANDWIDTH = 273e9; // bytes per second, NVIDIA's published DGX Spark memory bandwidth

const defaultState = () => ({
  workload: 'writing', query: '', engine: 'all', format: 'all', quant: '', sort: 'latest', group: true, view: 'all',
  scope: 'all', metric: 'decode_tps', showLatency: true, minParams: '', maxParams: '', maxActive: '', maxDisk: '',
  includeUnmeasured: true, includeUnknown: true, remember: true, theme: 'dark', axis: 'disk', race: 'frontier',
});
let DATA, SUM, WORK, models = [], state = defaultState(), selected = new Set(), toastTimer, preferencesRestored = false;
const openPanels = new Map();

// ---------------------------------------------------------------- DOM morphing keeps focus, scroll and open panels across re-renders
function nodeKey(n) {
  if (n.nodeType !== 1) return null;
  if (n.id) return 'id:' + n.id;
  if (n.dataset.row) return 'row:' + n.dataset.row;
  if (n.tagName === 'DETAILS') return 'details:' + (n.closest('[data-row]')?.dataset.row || 'page') + ':' + n.querySelector('summary')?.textContent;
  return null;
}
function morphNode(old, fresh) {
  if (old.nodeType !== fresh.nodeType || old.nodeName !== fresh.nodeName) { old.replaceWith(fresh); return fresh; }
  if (old.nodeType !== 1) { if (old.nodeValue !== fresh.nodeValue) old.nodeValue = fresh.nodeValue; return old; }
  if (old.id === 'results' && !fresh.childNodes.length) return old;
  const freshValue = fresh.value, isDetails = old.tagName === 'DETAILS', isCanvas = old.tagName === 'CANVAS';
  for (const a of [...old.attributes]) if (!fresh.hasAttribute(a.name) && !(isDetails && a.name === 'open') && !(isCanvas && (a.name === 'width' || a.name === 'height'))) old.removeAttribute(a.name);
  for (const a of [...fresh.attributes]) if (!(isDetails && a.name === 'open') && old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
  if (old.tagName === 'INPUT') { if (old !== document.activeElement && old.value !== fresh.value) old.value = fresh.value; old.checked = fresh.checked; }
  if (old.tagName === 'OPTION') old.selected = fresh.selected;
  if (isCanvas) return old;
  const originals = [...old.childNodes], used = new Set();
  const keyed = new Map(originals.map(n => [nodeKey(n), n]).filter(([k]) => k));
  let cursor = old.firstChild;
  for (const wanted of [...fresh.childNodes]) {
    const key = nodeKey(wanted);
    let match = key ? keyed.get(key) : null;
    if (match && used.has(match)) match = null;
    if (!match) match = originals.find(n => !used.has(n) && !nodeKey(n) && n.nodeName === wanted.nodeName && n.nodeType === wanted.nodeType);
    if (match) {
      used.add(match);
      if (match !== cursor) old.insertBefore(match, cursor);
      match = morphNode(match, wanted);
      cursor = match.nextSibling;
    } else {
      old.insertBefore(wanted, cursor);
      if (wanted.nodeType === 1 && wanted.tagName === 'DETAILS' && openPanels.has(nodeKey(wanted))) wanted.open = openPanels.get(nodeKey(wanted));
    }
  }
  for (const n of originals) if (!used.has(n) && n.parentNode === old) old.removeChild(n);
  if (old.tagName === 'SELECT' && old !== document.activeElement) old.value = freshValue;
  return old;
}
function patch(selector, html) {
  const el = $(selector);
  if (!el) return;
  el.querySelectorAll('details').forEach(d => openPanels.set(nodeKey(d), d.open));
  const temp = el.cloneNode(false);
  temp.innerHTML = html;
  morphNode(el, temp);
  el.querySelectorAll('details').forEach(d => { if (openPanels.has(nodeKey(d))) d.open = openPanels.get(nodeKey(d)); });
}
function content(html) { patch('#content', html); }

// ---------------------------------------------------------------- preferences (first-party cookie, opt-out)
function persistPreferences() {
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  // Opting out keeps only the opt-out itself, so the choice survives a reload.
  if (!state.remember) { document.cookie = COOKIE + '=' + encodeURIComponent(JSON.stringify({v: 1, state: {remember: false}})) + '; Max-Age=15552000; Path=/; SameSite=Lax' + secure; return; }
  const saved = {v: 1, sortVersion: 1, raceVersion: 1, state: {...state}, selected: [...selected].slice(0, 8)};
  let encoded = encodeURIComponent(JSON.stringify(saved));
  while (encoded.length > 3600 && (saved.state.query.length || saved.state.quant.length)) {
    const k = saved.state.query.length >= saved.state.quant.length ? 'query' : 'quant';
    const chars = Array.from(saved.state[k]);
    saved.state[k] = chars.slice(0, Math.floor(chars.length * .8)).join('');
    encoded = encodeURIComponent(JSON.stringify(saved));
  }
  document.cookie = COOKIE + '=' + encoded + '; Max-Age=15552000; Path=/; SameSite=Lax' + secure;
}
function restorePreferences() {
  if (preferencesRestored) return;
  preferencesRestored = true;
  try {
    const entry = document.cookie.split('; ').find(c => c.startsWith(COOKIE + '='));
    if (!entry) return;
    const saved = JSON.parse(decodeURIComponent(entry.slice(COOKIE.length + 1)));
    if (saved.v !== 1 || !saved.state) return;
    if (saved.state.remember === false) { state.remember = false; return; }
    if (saved.state.remember !== true) return;
    const stored = saved.state, base = defaultState();
    for (const k of Object.keys(base)) {
      if (typeof base[k] === 'boolean') { if (typeof stored[k] === 'boolean') state[k] = stored[k]; }
      else if (typeof stored[k] === 'string' && stored[k].length < 250) state[k] = stored[k];
    }
    const allowed = {
      workload: WORKLOADS, view: ['all', 'single'], scope: ['all', 'selected'], metric: metricKeys,
      sort: ['latest', 'speed', 'smallest', 'ttft', 'memory', 'name', 'params', 'active', 'disk'], theme: ['dark', 'light'], axis: ['disk', 'params'], race: RACE_MODES,
      engine: ['all', ...new Set(models.map(m => m.engine))], format: ['all', ...new Set(models.map(formatOf))],
    };
    for (const [k, values] of Object.entries(allowed)) if (!values.includes(state[k])) state[k] = base[k];
    // Old cookies also saved the old implicit "speed" order and old default race mode.
    if (!saved.sortVersion && state.sort === 'speed') state.sort = base.sort;
    if (!saved.raceVersion) state.race = base.race;
    for (const k of ['minParams', 'maxParams', 'maxActive', 'maxDisk']) if (state[k] !== '' && (!Number.isFinite(Number(state[k])) || Number(state[k]) < 0)) state[k] = '';
    selected = new Set([...new Set((Array.isArray(saved.selected) ? saved.selected : []).filter(id => models.some(m => m.id === id)))].slice(0, 8));
  } catch {
    state = defaultState();
    selected.clear();
    document.cookie = COOKIE + '=; Max-Age=0; Path=/; SameSite=Lax';
  }
}
function currentPath() { return (location.hash.slice(1) || 'models').split('?')[0]; }
function replaceURL() {
  const path = currentPath(), q = new URLSearchParams();
  q.set('workload', state.workload);
  if (path === 'models') { q.set('view', state.view); q.set('scope', state.scope); }
  if (path === 'compare') q.set('models', [...selected].join(','));
  history.replaceState(null, '', '#' + path + '?' + q);
}
function updateInPlace() {
  const x = window.scrollX, y = window.scrollY;
  render(true);
  replaceURL();
  persistPreferences();
  window.scrollTo(x, y);
}

// ---------------------------------------------------------------- theme
function applyTheme() {
  const root = document.documentElement, light = state.theme === 'light';
  root.dataset.theme = light ? 'light' : 'dark';
  $$('meta[name="theme-color"]').forEach(meta => { meta.content = light ? '#f4f1ea' : '#02161a'; });
  const button = $('#theme-toggle');
  const icon = light ? '<circle cx="10" cy="10" r="3.6"/><path d="M10 1.8v2.4M10 15.8v2.4M1.8 10h2.4M15.8 10h2.4M4.2 4.2l1.7 1.7M14.1 14.1l1.7 1.7M4.2 15.8l1.7-1.7M14.1 5.9l1.7-1.7"/>' : '<path d="M15.5 12.6A6.5 6.5 0 0 1 7.4 4.5a6.5 6.5 0 1 0 8.1 8.1z" class="fill"/>';
  button.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true">${icon}</svg><span>${light ? 'Paper' : 'Console'}</span>`;
  button.setAttribute('aria-label', `Theme: ${light ? 'paper' : 'console'}. Switch to ${light ? 'console' : 'paper'}`);
  Race.recolor();
}

// ---------------------------------------------------------------- data model
function notify(s) { $('#toast').textContent = s; $('#toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').hidden = true, 3600); }
function rawModel(s) { return DATA.runs.flatMap(r => r.models || []).find(m => m.name === s.model && m.engine === s.engine); }
function median(a) { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y); return b.length % 2 ? b[(b.length - 1) / 2] : (b[b.length / 2 - 1] + b[b.length / 2]) / 2; }
function numberB(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? (v >= 1e6 ? v / 1e9 : v) : null;
  const match = String(v ?? '').trim().match(/^([0-9,.]+)\s*([BMK])?$/i);
  if (!match) return null;
  const n = Number(match[1].replaceAll(',', '')), unit = match[2]?.toUpperCase();
  return Number.isFinite(n) ? n * (unit === 'M' ? .001 : unit === 'K' ? .000001 : unit === 'B' ? 1 : n >= 1e6 ? 1e-9 : 1) : null;
}
function displayParameters(v) { const n = Number(v); return Number.isFinite(n) && n >= 1e6 ? `${fmt(n / (n >= 1e9 ? 1e9 : 1e6), 2)}${n >= 1e9 ? 'B' : 'M'}` : v; }
function validNumber(v) { return isNum(v) ? v : null; }
function formatOf(m) { return m.format || m.raw?.format || 'Unknown'; }
function engineSlot(engine) { return ENGINE_SLOT[engine] || 0; }
function groupKey(m) { return `${m.engine}:${m.raw?.digest || m.manifest_digest || m.config?.checkpoint?.revision || m.id}`; }
function representative(list) { return list.find(m => !m.model.includes(':') || !['default', 'coder', 'vision', 'reasoning', 'fast', 'agent'].includes(m.model.split(':')[0])) || list[0]; }
// Active parameters: recorded where known, read from MoE tag names such as "a5.1b" or "A12B", and equal to the total for
// checkpoints known to be dense (TensorFold reports Qwen3.8 27B as "Qwen3.8 dense"). Everything else stays unknown.
const DENSE = [/qwen3\.8[-_:]?27b/i, /^qwen3:0\.6b/i];
function activeFromName(name) { const x = String(name).match(/[-_:]a(\d+(?:\.\d+)?)b(?![a-z])/i); return x ? Number(x[1]) : null; }
function normalise(m) {
  const raw = m.raw, totalB = numberB(m.parameter_size || raw?.parameters), recorded = numberB(m.active_parameters || raw?.active_parameters);
  const named = recorded == null ? activeFromName(m.model) : null, dense = recorded == null && named == null && (m.config ? !m.active_parameters : DENSE.some(r => r.test(m.model)));
  return {
    ...m, kind: m.kind || raw?.kind || 'generation', quant: m.quantization_metadata || raw?.quantization || 'Unknown',
    params: displayParameters(m.parameter_size || raw?.parameters || 'Unknown'),
    totalB, activeB: recorded ?? named ?? (dense ? totalB : null), activeBasis: recorded != null ? 'recorded' : named != null ? 'tag name' : dense ? 'dense' : null, dense,
    active: displayParameters(m.active_parameters || raw?.active_parameters || null) || (named != null ? named + 'B' : null), diskGiB: validNumber(m.tag_disk_gib),
    name: m.display_name || m.model,
  };
}
function buildModels() {
  const base = SUM.models.map((m, i) => { const raw = rawModel(m); return normalise({...m, id: raw?.id || String(i), raw}); });
  const added = (WORK.configurations || []).map(c => normalise({...c, raw: null, config: c}));
  const studied = (WORK.study_setups || []).map(c => normalise({...c, status: 'ok', writing_baseline: false}));
  models = [...base, ...added.filter(c => !base.some(b => b.id === c.id)), ...studied];
  for (const model of models) {
    const dates = WORKLOADS.flatMap(w => measurements(model, w).map(r => r.provenance?.measured_at));
    model.measuredOn = [model.measured_at, ...dates].filter(Boolean).map(date => date.slice(0, 10)).sort().at(-1) || '';
  }
}
function profileFor(m) {
  if (m.config) return {};
  const p = SUM.protocol.engine_profiles || {};
  if (m.status === 'unavailable') return {version: m.raw?.metadata?.compatibility?.version || (m.engine === 'TensorFold' ? p.TensorFold?.version : p.additional_vLLM_and_Qwen_BF16?.version)};
  if (m.engine === 'TensorFold') return p.TensorFold || {};
  if (m.engine === 'Ollama') return p.Ollama || {};
  if (m.model === 'Qwen3.8-27B-Uncensored') return p.existing_FP8_vLLM || {};
  return p.additional_vLLM_and_Qwen_BF16 || {};
}
function latestAttempt(m, w = state.workload) {
  return (WORK.results || []).filter(r => r.workload === w && (r.model_id === m.id || r.model_name === m.model) && r.engine === m.engine)
    .sort((a, b) => String(b.provenance?.measured_at || '').localeCompare(String(a.provenance?.measured_at || '')))[0];
}
function writingMeasurement(m) {
  const base = SUM.protocol || {}, profile = profileFor(m), server = m.raw?.metadata?.server || {};
  const observed = (m.raw?.history || []).filter(h => h.status === 'ok').sort((a, b) => String(b.observed_utc || '').localeCompare(String(a.observed_utc || '')))[0]?.observed_utc;
  return {
    workload: 'writing', trial_count: m.trial_count, metrics: Object.fromEntries(metricKeys.map(k => [k, m[k] || {median: null}])),
    protocol: {
      id: 'sparkbench-essay-v1', prompt_family: 'Shared essay prompt',
      sampling: 'Temperature ' + (server.temperature ?? base.temperature) + '; thinking requested ' + ((server.thinking ?? base.thinking) === false ? 'off' : 'on') + '; concurrency ' + (server.request_concurrency ?? base.concurrency),
      context_tokens: server.context_tokens ?? profile.maximum_context ?? profile.requested_context ?? base.context_tokens,
      temperature: server.temperature ?? base.temperature, seed: server.seed_sent ?? base.seed, thinking: server.thinking ?? base.thinking,
      concurrency: server.request_concurrency ?? base.concurrency, timing_basis: m.decode_measurement, notes: [],
    },
    provenance: {source: 'SparkBench three-trial baseline', measured_at: observed},
  };
}
function measurements(m, w = state.workload) {
  if (m.study_id) return [];
  if (w === 'writing') return m.status === 'ok' && m.kind === 'generation' && m.writing_baseline !== false ? [writingMeasurement(m)] : [];
  return (WORK.results || []).filter(r => r.status === 'ok' && r.workload === w && (r.model_id === m.id || r.model_name === m.model) && (!r.engine || r.engine === m.engine));
}
function measurement(m, w = state.workload) {
  return measurements(m, w).slice().sort((a, b) => Number(b.preferred === true) - Number(a.preferred === true) || String(b.provenance?.measured_at || '').localeCompare(String(a.provenance?.measured_at || '')))[0] || null;
}
function metricOf(m, w = state.workload, k = state.metric) { return measurement(m, w)?.metrics?.[k]?.median ?? null; }
function hasMetric(m, w) { return metricOf(m, w) != null; }
function sourceLabel(r, w) {
  if (!r) return 'Not measured';
  if (w === 'writing') return 'Writing baseline';
  return SOURCE_LABELS[r.protocol?.id] || (r.preferred ? 'Dedicated run' : 'Archived run');
}
function selectedGroup(m) { return (m.aliases || [m]).some(a => selected.has(a.id)); }
function visibleWorkloads() { return state.view === 'all' ? WORKLOADS : [state.workload]; }
function matchesQuery(m) { const q = state.query.trim().toLowerCase(); return !q || `${m.model} ${m.name} ${m.engine} ${m.quant} ${m.params}`.toLowerCase().includes(q); }
function byLatest(a, b) {
  return b.measuredOn.localeCompare(a.measuredOn) || (b.totalB ?? -1) - (a.totalB ?? -1) || a.name.localeCompare(b.name);
}
function latestSetups() {
  const groups = new Map();
  models.filter(m => m.kind === 'generation' && m.measuredOn).sort(byLatest).forEach(m => {
    const key = groupKey(m);
    if (!groups.has(key)) groups.set(key, m);
  });
  const dated = [...groups.values()];
  const newest = dated.filter(m => m.measuredOn === dated[0]?.measuredOn);
  return (newest.length > 1 ? newest : dated.slice(0, 2)).slice(0, 8);
}
function groups() {
  const arr = models.filter(m => m.kind === 'generation' && (state.scope !== 'selected' || selected.has(m.id)));
  if (!state.group) return arr.map(m => ({...m, aliases: [m]}));
  const map = new Map();
  for (const m of arr) { const key = groupKey(m); if (!map.has(key)) map.set(key, []); map.get(key).push(m); }
  return [...map.values()].map(a => {
    const matched = a.filter(matchesQuery), measured = matched.filter(m => state.includeUnmeasured || visibleWorkloads().some(w => hasMetric(m, w)));
    const eligible = measured.length ? measured : matched.length ? matched : a;
    const exact = eligible.find(m => m.model.toLowerCase() === state.query.trim().toLowerCase());
    const measuredOn = eligible.slice().sort(byLatest)[0].measuredOn;
    return {...(exact || representative(eligible)), measuredOn, aliases: a};
  });
}
function sizePass(value, min, max) {
  if (min === '' && max === '') return true;
  if (value == null) return state.includeUnknown;
  return (min === '' || value >= Number(min)) && (max === '' || value <= Number(max));
}
function filterModels() {
  const q = state.query.trim().toLowerCase(), quant = state.quant.toLowerCase();
  const a = groups().filter(m => (state.engine === 'all' || m.engine === state.engine) && (state.format === 'all' || formatOf(m) === state.format)
    && (!q || m.aliases.some(x => `${x.model} ${x.name} ${x.engine} ${x.quant} ${x.params}`.toLowerCase().includes(q)))
    && (!quant || m.quant.toLowerCase().includes(quant)) && (state.includeUnknown || (m.totalB != null && m.diskGiB != null))
    && sizePass(m.totalB, state.minParams, state.maxParams) && sizePass(m.activeB, '', state.maxActive) && sizePass(m.diskGiB, '', state.maxDisk)
    && (state.includeUnmeasured || m.study_id || visibleWorkloads().some(w => hasMetric(m, w))));
  if (state.sort === 'latest') return a.sort(byLatest);
  const sortValue = m => state.sort === 'params' ? m.totalB : state.sort === 'active' ? m.activeB : state.sort === 'disk' ? m.diskGiB
    : ['memory', 'smallest'].includes(state.sort) ? (state.sort === 'smallest' ? m.diskGiB : validNumber(m.loaded_allocated_gib))
    : metricOf(m, state.workload, state.sort === 'ttft' ? 'ttft_s' : state.metric);
  const ascending = ['ttft', 'memory', 'smallest'].includes(state.sort) || (state.sort === 'speed' && METRICS[state.metric].low);
  return a.sort((x, y) => {
    if (state.sort === 'name') return x.model.localeCompare(y.model);
    const p = sortValue(x), q2 = sortValue(y);
    return (p == null) - (q2 == null) || (ascending ? (p ?? 0) - (q2 ?? 0) : (q2 ?? 0) - (p ?? 0)) || x.model.localeCompare(y.model);
  });
}
function modelURL(m, w = state.workload) { return `#model/${encodeURIComponent(m.id)}?workload=${w}`; }
function concurrencyFor(m) { return (WORK.concurrency || []).filter(c => c.model_id === m.id); }
function checksFor(m) { return (WORK.checks || []).filter(c => c.model_id === m.id); }
function longContextFor(m) { return (WORK.long_context || []).filter(r => r.model_id === m.id || (!r.model_id && r.model_name === m.model)); }
function studyById(id) { return (WORK.studies || []).find(s => s.id === id); }
function modelById(id) { return models.find(m => m.id === id); }
function engineLabel(m) { return `<span class="engine"><span class="engine-dot s${engineSlot(m.engine)}" aria-hidden="true"></span>${esc(m.engine)}</span>`; }
function sizeLine(m) { return `${esc(m.params)} total${m.active ? ', ' + esc(m.active) + ' active' : m.dense ? ', dense' : ''}, ${esc(m.quant)}`; }
function statusTag(m) {
  if (m.status === 'incomplete') return '<span class="tag warn">Incomplete</span>';
  if (m.status === 'unavailable') return '<span class="tag warn">Unavailable</span>';
  if (m.config) return `<span class="tag new">New ${esc(dayLabel(m.config.added_utc, {day: 'numeric', month: 'short'}))}</span>`;
  return '';
}

// ---------------------------------------------------------------- shared controls
function workloadSegments(id, includeAll) {
  const pressed = w => w === 'all' ? state.view === 'all' : (includeAll ? state.view === 'single' && state.workload === w : state.workload === w);
  const options = [...(includeAll ? [['all', 'All workloads']] : []), ...WORKLOADS.map(w => [w, cap(w)])];
  return `<div class="segmented" role="group" aria-label="Workload" id="${id}">${options.map(([k, label]) => `<button type="button" data-workload-pick="${k}" data-scope-all="${includeAll ? 1 : 0}" aria-pressed="${pressed(k)}">${label}</button>`).join('')}</div>`;
}
function bindWorkloadButtons() {
  $$('[data-workload-pick]').forEach(b => b.onclick = () => {
    const k = b.dataset.workloadPick;
    if (k === 'all') state.view = 'all';
    else { state.workload = k; if (b.dataset.scopeAll === '1') state.view = 'single'; }
    updateInPlace();
  });
}
function protocolNote() {
  return `<p class="small muted">Writing, coding and chat use different prompts and protocols, and engines time generation differently. Each number stands alone; there is no combined score. <a href="#method">How these are measured</a>.</p>`;
}

// ---------------------------------------------------------------- views: leaderboard
function raceLanes() {
  const w = state.race;
  if (w === 'frontier' || w === 'hard10') {
    const frontier = models.filter(m => m.hero_metrics && (w === 'hard10' ? m.hero_metrics.hard10_s != null : m.hero_metrics.decode_tps != null));
    if (w === 'frontier') {
      const tf = models.find(m => m.model === 'Qwen3.8-Flash-Next' && m.engine === 'TensorFold' && metricOf(m, 'coding', 'decode_tps') != null);
      const all = tf ? [...frontier, tf] : frontier;
      return {mine: false, lanes: all.sort((a, b) => (b.hero_metrics?.decode_tps ?? metricOf(b, 'coding', 'decode_tps')) - (a.hero_metrics?.decode_tps ?? metricOf(a, 'coding', 'decode_tps'))).slice(0, 8)};
    }
    return {mine: false, lanes: frontier.sort((a, b) => a.hero_metrics.hard10_s - b.hero_metrics.hard10_s).slice(0, 8)};
  }
  const usable = m => m.kind === 'generation' && metricOf(m, w, 'decode_tps') != null;
  const picked = models.filter(m => selected.has(m.id) && usable(m));
  const lanes = picked.length >= 2 ? picked : RACE_DEFAULTS.map(([name, engine]) => models.find(m => m.model === name && m.engine === engine)).filter(m => m && usable(m));
  return {mine: picked.length >= 2, lanes: lanes.sort((a, b) => metricOf(b, w, 'decode_tps') - metricOf(a, w, 'decode_tps')).slice(0, 8)};
}
function heroHTML() {
  const w = state.race, {mine, lanes} = raceLanes(), isHard10 = w === 'hard10', isFrontier = w === 'frontier';
  const laneHTML = lanes.map((m, i) => {
    const hm = m.hero_metrics;
    const href = m.study_id ? `#study/${esc(m.study_id)}` : modelURL(m, isFrontier || isHard10 ? 'coding' : w);
    const quantShort = m.quant.replace(/\s*\(.*\)$/, '');
    if (isHard10 && hm) {
      const secs = hm.hard10_s, tps = hm.decode_tps;
      return `<div class="lane" data-row="lane-${esc(m.id)}" data-lane="${esc(m.id)}" data-mode="hard10" data-duration="${secs}" data-tps="${tps}" data-score="${esc(hm.hard10_score || '')}" data-ttft="0" data-seed="${i + 1}">
        <div class="lane-name"><a href="${href}">${esc(m.name)}</a><div class="lane-sub"><span class="lane-engine"><span class="engine-dot s${engineSlot(m.engine)}" aria-hidden="true"></span>${esc(m.engine)}, ${esc(quantShort)}</span>${hm.role ? `<span class="lane-role">${esc(hm.role)}</span>` : ''}</div>${hm.score_line ? `<div class="lane-score">${esc(hm.score_line)}</div>` : ''}</div>
        <div class="tape-cell" aria-hidden="true"><canvas class="tape"></canvas></div>
        <div class="lane-read" aria-hidden="true"><b>${fmtInt(secs)} s</b><span>${esc(hm.hard10_score)} · ${fmt(tps, 1)} t/s</span></div>
        <span class="sr-only">${esc(m.name)}: solved ${esc(hm.hard10_score)} on Hard-10 in ${fmtInt(secs)} seconds at ${fmt(tps, 1)} tokens per second.</span>
      </div>`;
    }
    const r = hm ? null : measurement(m, isFrontier ? 'coding' : w);
    const tps = hm?.decode_tps ?? r.metrics.decode_tps.median, ttft = hm?.ttft_s ?? r.metrics.ttft_s?.median ?? 0, total = ttft + TAPE_TOKENS / tps;
    const role = hm?.role || (isFrontier ? 'MLX LONG-CTX' : '');
    const scoreLine = hm?.score_line || (isFrontier ? [m.active_b ? `${fmt(m.active_b, 0)}B active` : '', m.diskGiB ? `${fmt(m.diskGiB, 1)} GiB` : '', 'Coding, writing & long-prompt measured'].filter(Boolean).join(' · ') : '');
    return `<div class="lane" data-row="lane-${esc(m.id)}" data-lane="${esc(m.id)}" data-mode="tokens" data-tps="${tps}" data-ttft="${ttft}" data-seed="${i + 1}">
      <div class="lane-name"><a href="${href}">${esc(m.name)}</a><div class="lane-sub"><span class="lane-engine"><span class="engine-dot s${engineSlot(m.engine)}" aria-hidden="true"></span>${esc(m.engine)}, ${esc(quantShort)}</span>${role ? `<span class="lane-role">${esc(role)}</span>` : ''}</div>${scoreLine ? `<div class="lane-score">${esc(scoreLine)}</div>` : ''}</div>
      <div class="tape-cell" aria-hidden="true"><canvas class="tape"></canvas></div>
      <div class="lane-read" aria-hidden="true"><b>${fmt(total, 1)} s</b><span>${fmt(tps, 1)} tok/s</span></div>
      <span class="sr-only">${esc(m.name)} on ${esc(m.engine)}: ${fmt(tps, 1)} tokens per second after a first token at ${fmt(ttft, 2)} seconds, so ${TAPE_TOKENS} tokens take about ${fmt(total, 1)} seconds.</span>
    </div>`;
  }).join('');
  const title = isHard10 ? 'Speed vs. real task finish.' : isFrontier ? 'Frontier local models, timed & audited.' : 'How fast does it type?';
  const lede = isHard10
    ? 'Actual wall-clock time to complete all 10 zero-tool Hard-10 reasoning problems (60× time-lapse). Raw tok/s lies when uncensored models waste +43% extra thinking tokens.'
    : isFrontier
      ? 'Deployable Dec 2026 models across NVIDIA DGX Spark (128 GB) and Apple M1 Max (32 GB) — pairing real-time decode speed with eye-audited reasoning, security audit, and coding scores.'
      : `Local models on one NVIDIA DGX Spark, timed token by token. Each lane waits for its measured first token, then types a ${TAPE_TOKENS}-token answer at its median ${w} speed.`;
  const headLeft = isHard10 ? `${lanes.length} frontier models, 10-task hard reasoning wall-clock` : `${lanes.length} channels, ${TAPE_TOKENS}-token answer, ${RACE_LABELS[w] || w}`;
  const headRight = isHard10 ? `Time base <b>${HARD10_SPEEDUP}× time-lapse</b>` : 'Time base <b>real time</b>';
  const foot = mine ? 'Racing your selected setups. Clear the selection to see the default line-up.'
    : isHard10 ? 'Click any model to inspect raw-audited transcripts, thinking bloat ratios, and per-task latencies. Uncensored Heretic runs at 74.2 tok/s yet finishes 5.5 min slower than Official (73.9 tok/s).'
    : isFrontier ? 'Deployable 30B–95B frontier line-up (no toy 0.6B models). Switch to Hard-10 Finish to compare real end-to-end wall time, or select any setups below to race your own.'
    : 'Deployable 26B–120B DGX Spark setups (no toy 0.6B models). Select any setups in the leaderboard below to race your own.';
  return `<section class="hero" aria-labelledby="hero-title">
    <div class="hero-top">
      <div>
        <h1 class="display" id="hero-title">${title}</h1>
        <p class="lede">${lede}</p>
      </div>
      <div class="hero-controls"><div class="segmented" role="group" aria-label="Race mode" id="hero-workload">${RACE_MODES.map(k => `<button type="button" data-race="${k}" aria-pressed="${state.race === k}">${esc(RACE_LABELS[k])}</button>`).join('')}</div></div>
    </div>
    <div class="scope hud"><div class="scope-head" aria-hidden="true"><span>${headLeft}</span><span>${headRight}</span></div>
    <div class="race" id="race" role="group" aria-label="${headLeft}">${laneHTML || '<div class="empty"><p>No setup has a measured output speed for this workload.</p></div>'}</div>
    <div class="race-foot">
      <p>${foot}</p>
      <div class="actions"><span class="tabular" id="race-clock" aria-hidden="true"></span><button class="quiet" type="button" id="race-replay">Replay</button></div>
    </div></div>
    ${latestHTML()}
  </section>`;
}
function latestHTML() {
  const s = (WORK.studies || []).slice().sort((a, b) => b.date.localeCompare(a.date) || (b.order || 0) - (a.order || 0))[0];
  if (!s) return '';
  return `<div class="latest hud"><span class="latest-date">${esc(dayLabel(s.date, {day: 'numeric', month: 'long'}))}</span><p><strong>${esc(s.title)}.</strong> ${rich(s.answer)}</p><a class="button" href="#study/${esc(s.id)}">Read the study</a></div>`;
}
function cellMetric(m, w, max = 1) {
  const r = measurement(m, w), meta = METRICS[state.metric], v = r?.metrics?.[state.metric]?.median, attempt = latestAttempt(m, w);
  if (v == null) {
    const why = m.study_id ? 'Study only' : r ? 'Not recorded' : (attempt?.status === 'unavailable' || attempt?.status === 'error' || m.status === 'unavailable' || m.status === 'incomplete') ? 'Unavailable' : 'Not measured';
    return `<span class="cell-empty">${why}</span>`;
  }
  const notes = [];
  if (state.showLatency && state.metric !== 'ttft_s' && r.metrics?.ttft_s?.median != null) notes.push(`first token ${fmt(r.metrics.ttft_s.median, 2)} s`);
  notes.push(sourceLabel(r, w) + (r.trial_count ? `, ${r.trial_count} trials` : ''));
  return `<div class="speed">${fmt(v, meta.digits)}</div>${meta.low ? '' : `<div class="speed-bar" aria-hidden="true"><span style="width:${Math.max(2, v / max * 100)}%"></span></div>`}<div class="cell-note">${notes.join('<br>')}</div>`;
}
function row(m, maxima, index, newest) {
  const n = m.aliases.length, sortedW = state.sort === 'speed' ? state.workload : null;
  return `<tr data-row="${esc(m.id)}">
    <td class="select"><input type="checkbox" data-select="${esc(m.id)}" aria-label="Select ${esc(m.name)} on ${esc(m.engine)}" ${selectedGroup(m) ? 'checked' : ''}></td>
    <td class="rank num">${index + 1}</td>
    <td class="model-cell"><a class="model-name" href="${modelURL(m)}">${esc(m.name)}</a> ${m.measuredOn && m.measuredOn === newest ? '<span class="tag new latest-badge">Latest</span>' : statusTag(m)}<div class="model-sub">${sizeLine(m)}</div>${m.measuredOn ? `<div class="model-sub">Measured <time datetime="${esc(m.measuredOn)}">${esc(dayLabel(m.measuredOn, {day: 'numeric', month: 'short', year: 'numeric'}))}</time>${m.study_id ? ` · <a href="#study/${esc(m.study_id)}">Study results</a>` : ''}</div>` : ''}${n > 1 ? `<details class="aliases"><summary>${n} tags share these weights</summary><div>${m.aliases.map(a => `<a href="${modelURL(a)}">${esc(a.model)}</a>`).join('')}</div></details>` : ''}</td>
    <td class="engine-cell">${engineLabel(m)}<div class="model-sub">${esc(formatOf(m))}</div></td>
    ${visibleWorkloads().map((w, i, all) => `<td class="num workload-cell${w === sortedW ? ' sorted' : ''} ${all.length > 1 ? 'wcol-' + i : 'wcol-single'}" data-label="${cap(w)}">${cellMetric(m, w, maxima[w])}</td>`).join('')}
    <td class="right num weights-cell" data-label="GiB on disk">${m.diskGiB == null ? '<span class="cell-empty">Not recorded</span>' : fmt(m.diskGiB)}</td>
  </tr>`;
}
function renderResults() {
  const arr = filterModels(), ws = visibleWorkloads(), meta = METRICS[state.metric];
  const newest = latestSetups()[0]?.measuredOn;
  const maxima = Object.fromEntries(ws.map(w => [w, Math.max(1, ...arr.map(m => metricOf(m, w) || 0))]));
  const head = w => `<th class="right workload-heading"><button type="button" class="th-sort${meta.low ? ' ascending' : ''}" data-sort-workload="${w}" aria-pressed="${state.sort === 'speed' && state.workload === w}"><span class="th-name">${cap(w)}</span><span class="th-unit">${meta.label}, ${meta.unit}</span></button></th>`;
  const emptyMine = state.scope === 'selected' && !selected.size;
  patch('#results', `<p class="coverage"><span><b>${arr.length}</b> ${state.group ? 'setups' : 'tags'} shown</span>${ws.map(w => `<span>${cap(w)} <b>${arr.filter(m => hasMetric(m, w)).length}</b> measured</span>`).join('')}</p>
    <div class="table-scroll" id="model-table-wrap"><table>
      <caption class="sr-only">Model measurements by workload, ${meta.label}</caption>
      <thead><tr><th aria-label="Select"></th><th aria-label="Position">#</th><th>Model</th><th>Engine</th>${ws.map(head).join('')}<th class="right"><button type="button" class="th-sort${state.sort === 'smallest' ? ' ascending' : ''}" id="sort-weights" aria-pressed="${['disk', 'smallest'].includes(state.sort)}"><span class="th-name">Weights</span><span class="th-unit">GiB on disk</span></button></th></tr></thead>
      <tbody>${arr.length ? arr.map((m, i) => row(m, maxima, i, newest)).join('') : `<tr><td class="empty-cell" colspan="${5 + ws.length}"><div class="empty"><h3>${emptyMine ? 'Select setups to focus this table' : 'No setups match these filters'}</h3><p>${emptyMine ? 'Switch to all setups and tick the ones you want.' : 'Clear the size limits or pick another engine. Setups with unknown sizes stay visible while "Include unknown sizes" is on.'}</p><button class="quiet" type="button" id="reset-filters">${emptyMine ? 'Show all setups' : 'Reset filters'}</button></div></td></tr>`}</tbody>
    </table></div>
    <div class="table-foot"><span>${state.group ? 'Tags that share an engine and checkpoint are grouped; open a group to see each tag.' : 'Every tag is listed with its own measurements.'}</span><span>${state.sort === 'speed' || state.sort === 'ttft' ? `Sorted by ${state.workload} ${state.sort === 'ttft' ? 'first-token time' : meta.label.toLowerCase()}.` : ''} Unknown sizes stay unknown, never zero.</span></div>`);
  $$('[data-select]').forEach(b => b.onchange = () => {
    const m = arr.find(x => x.id === b.dataset.select);
    if (!b.checked && (m?.aliases?.length || 0) > 1) { m.aliases.forEach(a => selected.delete(a.id)); updateInPlace(); }
    else toggleSelection(b.dataset.select, b.checked);
  });
  $$('[data-sort-workload]').forEach(b => b.onclick = () => { state.workload = b.dataset.sortWorkload; state.sort = 'speed'; updateInPlace(); });
  $('#sort-weights').onclick = () => { state.sort = state.sort === 'disk' ? 'smallest' : 'disk'; updateInPlace(); };
  const reset = $('#reset-filters');
  if (reset) reset.onclick = () => { resetFilters(); updateInPlace(); };
  updateTray();
}
function activeFilterCount() {
  return ['engine', 'format'].filter(k => state[k] !== 'all').length + ['quant', 'minParams', 'maxParams', 'maxActive', 'maxDisk'].filter(k => state[k] !== '').length
    + Number(!state.includeUnmeasured) + Number(!state.includeUnknown);
}
function resetFilters() {
  for (const k of ['query', 'engine', 'format', 'quant', 'minParams', 'maxParams', 'maxActive', 'maxDisk', 'includeUnmeasured', 'includeUnknown']) state[k] = defaultState()[k];
  state.scope = 'all';
}
function embeddingTable() {
  const a = models.filter(m => m.kind === 'embedding');
  return `<p class="small muted">Embedding throughput counts input tokens per wall-clock second. It says nothing about text generation or retrieval quality.</p><div class="table-scroll"><table><thead><tr><th>Model</th><th>Engine</th><th class="right">Input tok/s</th><th class="right">Wall time</th><th class="right">Dimensions</th></tr></thead><tbody>${a.map(m => `<tr><td><a href="${modelURL(m)}">${esc(m.model)}</a></td><td>${engineLabel(m)}</td><td class="right num">${fmt(m.input_tps_wall?.median)}</td><td class="right num">${fmt(m.wall_s?.median, 3)} s</td><td class="right">${esc(m.dimensions?.join(', ') || '—')}</td></tr>`).join('')}</tbody></table></div>`;
}
function renderLeaderboard() {
  const engines = [...new Set(models.map(m => m.engine))], formats = [...new Set(models.map(formatOf))];
  const generation = models.filter(m => m.kind === 'generation');
  const quickSorts = [['latest', 'Latest tested'], ['speed', 'Fastest'], ['smallest', 'Smallest']];
  const sorts = [...quickSorts, ['ttft', 'Fastest first token'], ['params', 'Most total parameters'], ['active', 'Most active parameters'], ['disk', 'Largest weights'], ['memory', 'Smallest loaded allocation'], ['name', 'Name']];
  const latest = latestSetups();
  content(`<div class="board-layout"><div class="board-hero">${heroHTML()}</div><div class="board-main">
  <section class="section" aria-labelledby="board-title">
    <div class="section-head"><div><h2 id="board-title">Leaderboard</h2><p>${generation.length} engine setups across ${engines.join(', ').replace(/, ([^,]*)$/, ' and $1')}. Click a workload heading to sort by it.</p></div>
      <div class="actions"><button class="quiet" type="button" id="download-csv">Export CSV</button><button class="quiet" type="button" id="reload">Reload data</button></div></div>
    <div class="board-sort"><div class="segmented" role="group" aria-label="Leaderboard sort">${quickSorts.map(([key, label]) => `<button type="button" data-quick-sort="${key}" aria-pressed="${state.sort === key}">${label}</button>`).join('')}</div>
      ${latest.length > 1 ? `<a class="button" id="compare-latest" href="#compare?workload=${state.workload}&amp;models=${encodeURIComponent(latest.map(m => m.id).join(','))}">Compare latest</a>` : ''}</div>
    <div class="toolbar">
      <label class="field">Search<input id="search" type="search" value="${esc(state.query)}" placeholder="Name, quantization or size" autocomplete="off"></label>
      <div class="field"><span>Workloads</span>${workloadSegments('board-workload', true)}</div>
      <label class="field">Show<select id="metric-choice">${metricKeys.map(k => `<option value="${k}" ${state.metric === k ? 'selected' : ''}>${METRICS[k].label} (${METRICS[k].unit})</option>`).join('')}</select></label>
      <div class="field"><span>Setups</span><div class="segmented" role="group" aria-label="Which setups"><button type="button" data-scope="all" aria-pressed="${state.scope === 'all'}">All</button><button type="button" data-scope="selected" aria-pressed="${state.scope === 'selected'}">Selected <span id="selected-count">(${selected.size})</span></button></div></div>
    </div>
    <details class="drawer" id="advanced-filters"><summary>Filters and sorting <span id="filter-count" class="muted small">${activeFilterCount() ? '(' + activeFilterCount() + ' active)' : ''}</span></summary><div class="drawer-body">
      <div class="filter-grid">
        <label class="field">Engine<select id="engine"><option value="all">All engines</option>${engines.map(e => `<option value="${esc(e)}" ${state.engine === e ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select></label>
        <label class="field">Weight format<select id="format"><option value="all">All formats</option>${formats.map(f => `<option value="${esc(f)}" ${state.format === f ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select></label>
        <label class="field">Quantization contains<input id="quant" type="search" value="${esc(state.quant)}" placeholder="Q4, BF16, NVFP4"></label>
        <label class="field">Sort by<select id="sort">${sorts.map(([k, v]) => `<option value="${k}" ${state.sort === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label class="field">Total parameters, at least (B)<input id="minParams" type="number" min="0" step="any" value="${esc(state.minParams)}" placeholder="No minimum"></label>
        <label class="field">Total parameters, at most (B)<input id="maxParams" type="number" min="0" step="any" value="${esc(state.maxParams)}" placeholder="No maximum"></label>
        <label class="field">Active parameters, at most (B)<input id="maxActive" title="Dense models count every parameter. Mixture-of-experts counts come from the checkpoint or the tag name; other models are unknown." type="number" min="0" step="any" value="${esc(state.maxActive)}" placeholder="No maximum"></label>
        <label class="field">Weights on disk, at most (GiB)<input id="maxDisk" type="number" min="0" step="any" value="${esc(state.maxDisk)}" placeholder="No maximum"></label>
      </div>
      <div class="filter-options">
        <label class="check"><input id="group" type="checkbox" ${state.group ? 'checked' : ''}>Group tags that share weights</label>
        <label class="check"><input id="includeUnmeasured" type="checkbox" ${state.includeUnmeasured ? 'checked' : ''}>Include unmeasured setups</label>
        <label class="check"><input id="includeUnknown" type="checkbox" ${state.includeUnknown ? 'checked' : ''}>Include unknown sizes</label>
        <label class="check"><input id="show-latency" type="checkbox" ${state.showLatency ? 'checked' : ''}>Show first-token time</label>
        <button class="quiet" type="button" id="reset-advanced">Reset filters</button>
      </div>
      <div class="preferences"><label class="check"><input id="remember" type="checkbox" ${state.remember ? 'checked' : ''}>Remember my view</label><span>Stored in a first-party cookie for 180 days.</span><button class="linklike" type="button" id="forget">Forget saved view</button></div>
    </div></details>
    <div id="results"></div>
    <div class="panels">
      <details class="panel"><summary>Embedding models (${models.filter(m => m.kind === 'embedding').length})</summary><div>${embeddingTable()}</div></details>
      <details class="panel"><summary>Reading these numbers</summary><div class="prose"><p>Output speed is tokens generated per second after the prompt is processed. First token adds prompt processing and request overhead. Prompt speed is how fast the prompt itself is read.</p><p>Parameter counts describe the model; GiB is the size of its weight files. A small, fast model is not automatically a better one: none of these numbers score answer quality or code correctness.</p>${WORK.suite ? `<p>The 30 September coding and chat suite ${WORK.suite.status === 'complete' ? 'is complete' : 'is in progress'}: ${WORK.suite.successful_workload_profiles} measured profiles, ${WORK.suite.failed_workload_profiles} failed, ${WORK.suite.unavailable_workload_profiles} unavailable across ${WORK.suite.mapped_model_configurations} mapped configurations.</p>` : ''}<p><a href="#method">Full protocol and limits</a></p></div></details>
    </div>
  </section></div></div>`);
  for (const k of ['query', 'quant', 'minParams', 'maxParams', 'maxActive', 'maxDisk']) {
    $(k === 'query' ? '#search' : '#' + k).oninput = e => {
      state[k] = e.target.value; renderResults(); replaceURL(); persistPreferences();
      const count = $('#filter-count'); if (count) count.textContent = activeFilterCount() ? '(' + activeFilterCount() + ' active)' : '';
    };
  }
  for (const k of ['engine', 'format', 'sort']) $('#' + k).onchange = e => { state[k] = e.target.value; updateInPlace(); };
  $$('[data-quick-sort]').forEach(button => button.onclick = () => {
    state.sort = button.dataset.quickSort;
    if (state.sort === 'speed') state.metric = 'decode_tps';
    updateInPlace();
  });
  for (const k of ['group', 'includeUnmeasured', 'includeUnknown']) $('#' + k).onchange = e => { state[k] = e.target.checked; updateInPlace(); };
  $('#show-latency').onchange = e => { state.showLatency = e.target.checked; updateInPlace(); };
  $('#metric-choice').onchange = e => { state.metric = e.target.value; updateInPlace(); };
  $$('[data-scope]').forEach(b => b.onclick = () => { state.scope = b.dataset.scope; updateInPlace(); });
  $('#reset-advanced').onclick = () => { resetFilters(); updateInPlace(); };
  $('#remember').onchange = e => { state.remember = e.target.checked; persistPreferences(); notify(state.remember ? 'Your view will be remembered' : 'Your view will not be saved'); };
  $('#forget').onclick = () => { state = defaultState(); state.remember = false; selected.clear(); persistPreferences(); applyTheme(); updateInPlace(); notify('Saved view forgotten and reset'); };
  $('#reload').onclick = () => load(true);
  $('#download-csv').onclick = exportCSV;
  $('#race-replay').onclick = () => Race.restart(true);
  $$('[data-race]').forEach(b => b.onclick = () => { state.race = b.dataset.race; updateInPlace(); });
  bindWorkloadButtons();
  renderResults();
}

// ---------------------------------------------------------------- the token tape
const Race = {
  sig: '', lanes: [], elapsed: 0, last: 0, raf: 0, visible: true, colors: null, observer: null, resize: null,
  reduced: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  sync() {
    const root = $('#race');
    if (!root) { this.stop(); this.sig = ''; this.lanes = []; return; }
    const lanes = $$('[data-lane]', root).map(el => ({
      el, canvas: $('canvas', el), read: $('.lane-read', el), mode: el.dataset.mode || 'tokens',
      duration: Number(el.dataset.duration) || 0, score: el.dataset.score || '',
      tps: Number(el.dataset.tps), ttft: Number(el.dataset.ttft) || 0, seed: Number(el.dataset.seed), heights: null, drawn: -1,
    }));
    const sig = state.race + '|' + lanes.map(l => l.el.dataset.lane + ':' + l.tps + ':' + l.duration).join('|');
    lanes.forEach(l => { l.heights = tokenHeights(l.seed * 7919 + Math.round(l.tps * 10)); });
    this.lanes = lanes;
    this.watch(root);
    if (sig !== this.sig) { this.sig = sig; this.restart(); return; }
    this.layout(); this.draw(true);
    if (!this.finished() && !this.raf && this.visible) this.loop();
  },
  watch(root) {
    if (this.watched === root) return;
    this.observer?.disconnect(); this.resize?.disconnect();
    this.observer = new IntersectionObserver(([entry]) => { this.visible = entry.isIntersecting; if (this.visible && !this.finished()) this.loop(); else this.pause(); });
    this.watched = root;
    this.observer.observe(root);
    this.resize = new ResizeObserver(() => { this.layout(); this.draw(true); });
    this.resize.observe(root);
  },
  restart(fromButton = false) {
    this.stop();
    this.elapsed = this.reduced() ? Infinity : 0;
    this.recolor(false);
    this.layout(); this.draw(true);
    if (fromButton && this.reduced()) notify('Animation is off because your system asks for reduced motion');
    if (!this.finished() && this.visible && !document.hidden) this.loop();
  },
  finished() {
    return this.lanes.every(l => l.mode === 'hard10' ? this.elapsed * HARD10_SPEEDUP >= l.duration : this.elapsed >= l.ttft + TAPE_TOKENS / l.tps);
  },
  loop() {
    if (this.raf) return;
    this.last = performance.now();
    const tick = now => {
      this.elapsed += Math.min(.1, (now - this.last) / 1000);
      this.last = now;
      this.draw(false);
      if (this.finished()) { this.raf = 0; this.draw(true); return; }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  },
  pause() { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; },
  stop() { this.pause(); },
  recolor(redraw = true) {
    const cs = getComputedStyle(document.documentElement);
    this.colors = {trace: cs.getPropertyValue('--trace').trim(), head: cs.getPropertyValue('--trace-head').trim(), base: cs.getPropertyValue('--grat-strong').trim()};
    if (redraw && this.lanes.length) { this.lanes.forEach(l => l.drawn = -1); this.draw(true); }
  },
  layout() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const l of this.lanes) {
      const w = Math.max(1, Math.round(l.canvas.clientWidth * dpr)), h = Math.max(1, Math.round(l.canvas.clientHeight * dpr));
      if (l.canvas.width !== w || l.canvas.height !== h) { l.canvas.width = w; l.canvas.height = h; }
      l.drawn = -1;
    }
  },
  draw(force) {
    if (!this.colors) this.recolor(false);
    const hard10 = this.lanes[0]?.mode === 'hard10';
    const simSec = this.elapsed * HARD10_SPEEDUP;
    for (const l of this.lanes) {
      if (l.mode === 'hard10') {
        const done = simSec >= l.duration;
        const n = done ? TAPE_TOKENS : Math.min(TAPE_TOKENS, Math.floor((simSec / Math.max(1, l.duration)) * TAPE_TOKENS));
        if (!force && n === l.drawn) continue;
        l.drawn = n;
        drawTape(l.canvas, l.heights, n, done, this.colors);
        const b = $('b', l.read), span = $('span', l.read);
        if (done) { b.textContent = fmtInt(l.duration) + ' s'; span.textContent = `${l.score} · ${fmt(l.tps, 1)} t/s`; }
        else { b.textContent = fmtInt(Math.floor(simSec)) + ' s'; span.textContent = `${Math.round(n / TAPE_TOKENS * 100)}% of Hard-10`; }
        continue;
      }
      const typing = Math.max(0, this.elapsed - l.ttft), n = Math.min(TAPE_TOKENS, Math.floor(typing * l.tps));
      const done = this.elapsed >= l.ttft + TAPE_TOKENS / l.tps;
      if (!force && n === l.drawn) continue;
      l.drawn = n;
      drawTape(l.canvas, l.heights, n, done, this.colors);
      const b = $('b', l.read), span = $('span', l.read);
      if (done) { b.textContent = fmt(l.ttft + TAPE_TOKENS / l.tps, 1) + ' s'; span.textContent = fmt(l.tps, 1) + ' tok/s'; }
      else if (this.elapsed < l.ttft) { b.textContent = '0'; span.textContent = `first token at ${fmt(l.ttft, 2)} s`; }
      else { b.textContent = fmtInt(n); span.textContent = `of ${TAPE_TOKENS} tokens`; }
    }
    const clock = $('#race-clock');
    if (clock) clock.textContent = Number.isFinite(this.elapsed) && !this.finished() ? (hard10 ? fmtInt(Math.floor(simSec)) + ' s' : fmt(this.elapsed, 1) + ' s') : '';
  },
};
function tokenHeights(seed) {
  let s = seed >>> 0 || 1;
  const rand = () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  const out = new Float32Array(TAPE_TOKENS);
  for (let i = 0; i < TAPE_TOKENS; i++) {
    const r = rand();
    out[i] = r < .1 ? .16 : r < .78 ? .34 + rand() * .36 : .74 + rand() * .26; // spaces and punctuation, ordinary tokens, long words
  }
  return out;
}
function drawTape(canvas, heights, n, done, colors) {
  const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height, mid = h / 2, amp = h * .72;
  if (!w || !h) return;
  const pitch = w / TAPE_TOKENS, bar = Math.max(1, pitch * .62);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = colors.base;
  ctx.fillRect(0, Math.round(mid), w, Math.max(1, Math.round(h / 60)));
  ctx.fillStyle = colors.trace;
  const fresh = done ? n : Math.max(0, n - 10);
  for (let i = 0; i < fresh; i++) { const bh = heights[i] * amp; ctx.fillRect(i * pitch, mid - bh / 2, bar, bh); }
  ctx.fillStyle = colors.head;
  for (let i = fresh; i < n; i++) { const bh = heights[i] * amp; ctx.fillRect(i * pitch, mid - bh / 2, bar, bh); }
  if (!done && n > 0) ctx.fillRect(Math.min(w - 2, n * pitch + 1), h * .08, Math.max(1.5, pitch), h * .84);
}

// ---------------------------------------------------------------- charts
function logScale(d0, d1, r0, r1) { const a = Math.log10(d0), b = Math.log10(d1); return v => r0 + (Math.log10(v) - a) / (b - a) * (r1 - r0); }
function linScale(d0, d1, r0, r1) { return v => r0 + (v - d0) / (d1 - d0) * (r1 - r0); }
function logTicks(d0, d1) {
  const all = [];
  for (let e = Math.floor(Math.log10(d0)); e <= Math.ceil(Math.log10(d1)); e++) for (const k of [1, 2, 5]) { const v = +(k * 10 ** e).toPrecision(3); if (v >= d0 * .999 && v <= d1 * 1.001) all.push(v); }
  return all.length > 9 ? all.filter(v => /^[15]/.test(v.toPrecision(1))) : all;
}
function linTicks(max, count = 5) {
  const raw = max / count, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(k => k * p).find(s => s >= raw);
  const out = [];
  for (let v = 0; v <= max + step * .001; v += step) out.push(+v.toFixed(6));
  return out;
}
const tickText = v => v >= 1e6 ? fmt(v / 1e6, 0) + 'M' : v >= 1000 ? (v / 1000).toLocaleString('en', {maximumFractionDigits: 1}) + 'k' : v.toLocaleString('en', {maximumFractionDigits: 2});
const tip = lines => esc(lines.filter(Boolean).join('\n'));
function textWidth(s, size = 12.5) { return s.length * size * .56; }
function placeLabels(points, obstacles, width, height) {
  const boxes = [], out = [];
  for (const p of points) {
    const w = textWidth(p.text), candidates = [[p.x + 9, p.y + 4, 'start'], [p.x - 9, p.y + 4, 'end'], [p.x - w / 2, p.y - 11, 'start'], [p.x - w / 2, p.y + 19, 'start']];
    for (const [x, y, anchor] of candidates) {
      const left = anchor === 'end' ? x - w : x, box = [left - 2, y - 11, left + w + 2, y + 3];
      if (box[0] < 0 || box[2] > width || box[1] < 0 || box[3] > height) continue;
      if (boxes.some(b => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) continue;
      if (obstacles.some(o => (o.x !== p.x || o.y !== p.y) && o.x > box[0] - 6 && o.x < box[2] + 6 && o.y > box[1] - 6 && o.y < box[3] + 6)) continue;
      boxes.push(box); out.push({...p, lx: x, ly: y, anchor}); break;
    }
  }
  return out;
}
function legendHTML(items) {
  return `<ul class="legend">${items.map(([slot, label, kind = 'dot']) => `<li>${kind === 'dot' ? `<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="5" class="s${slot}"/></svg>` : `<span class="key-line ${slot === 'ceiling' ? 'ceiling' : 's' + slot}" aria-hidden="true"></span>`}${esc(label)}</li>`).join('')}</ul>`;
}

function barPath(x0, y, w, h, toRight) {
  const r = Math.min(4, w / 2), s = toRight ? 1 : -1;
  return `M${x0},${y}h${s * (w - r)}a${r},${r} 0 0 ${toRight ? 1 : 0} ${s * r},${r}v${h - 2 * r}a${r},${r} 0 0 ${toRight ? 1 : 0} ${-s * r},${r}h${-s * (w - r)}z`;
}
// scatter: output speed against size, coloured by engine
function speedMapSVG(points, axis, W) {
  const narrow = W < 560, H = Math.round(Math.max(320, Math.min(W * .6, window.innerHeight - 300, 820))), m = {l: narrow ? 40 : 58, r: 14, t: 18, b: 46}, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const x0 = Math.min(...xs) / 1.6, x1 = Math.max(...xs) * 1.6, y0 = Math.min(...ys) / 1.6, y1 = Math.max(...ys) * 1.7;
  const X = logScale(x0, x1, m.l, m.l + iw), Y = logScale(y0, y1, m.t + ih, m.t);
  const xt = logTicks(x0, x1), yt = logTicks(y0, y1);
  let ceiling = '';
  if (axis === 'disk') {
    const seg = [];
    for (let i = 0; i <= 60; i++) { const gib = x0 * (x1 / x0) ** (i / 60), tps = GB10_BANDWIDTH / (gib * 2 ** 30); if (tps >= y0 && tps <= y1) seg.push(`${X(gib).toFixed(1)},${Y(tps).toFixed(1)}`); }
    if (seg.length > 1) {
      const labelGib = Math.max(x0 * 1.2, GB10_BANDWIDTH / (y1 / 1.15 * 2 ** 30));
      ceiling = `<polyline class="ceiling" points="${seg.join(' ')}"/><text class="ceiling-label" x="${X(labelGib) + 8}" y="${Y(GB10_BANDWIDTH / (labelGib * 2 ** 30)) - 6}">${narrow ? '273 GB/s ceiling' : 'Dense ceiling at 273 GB/s'}</text>`;
    }
  }
  const pts = points.map(p => ({...p, px: X(p.x), py: Y(p.y)}));
  const labelled = placeLabels(pts.filter(p => p.label).sort((a, b) => b.y - a.y).map(p => ({x: p.px, y: p.py, text: p.label})), pts.map(p => ({x: p.px, y: p.py})), W, H);
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Output speed against ${axis === 'disk' ? 'weight size' : 'parameter count'}, log scales">
    <g class="grid">${yt.map(v => `<line x1="${m.l}" x2="${m.l + iw}" y1="${Y(v)}" y2="${Y(v)}"/>`).join('')}${xt.map(v => `<line y1="${m.t}" y2="${m.t + ih}" x1="${X(v)}" x2="${X(v)}"/>`).join('')}</g>
    <g class="axis"><line x1="${m.l}" x2="${m.l + iw}" y1="${m.t + ih}" y2="${m.t + ih}"/></g>
    ${yt.map(v => `<text x="${m.l - 8}" y="${Y(v) + 4}" text-anchor="end">${tickText(v)}</text>`).join('')}
    ${xt.map(v => `<text x="${X(v)}" y="${m.t + ih + 18}" text-anchor="middle">${tickText(v)}</text>`).join('')}
    <text class="axis-title" x="${m.l + iw}" y="${H - 4}" text-anchor="end">${axis === 'disk' ? 'Weights on disk, GiB (log scale)' : 'Total parameters, billions (log scale)'}</text>
    ${ceiling}
    ${pts.map(p => `<a href="${p.href}" class="hit-wrap" data-tip="${tip(p.tip)}" aria-label="${esc(p.tip.join(', '))}"><circle class="hit" cx="${p.px}" cy="${p.py}" r="14"/><circle class="dot s${p.slot}" cx="${p.px}" cy="${p.py}" r="${p.selected ? 7 : 5.5}"/></a>`).join('')}
    ${labelled.map(l => `<text class="label" x="${l.lx}" y="${l.ly}" text-anchor="${l.anchor}">${esc(l.text)}</text>`).join('')}
  </svg>`;
}
// lines: one panel per model family, x is prompt length
function prefillLinesSVG(series, xDomain, yMax, W) {
  const H = Math.round(Math.max(240, Math.min(420, W * .55))), m = {l: 44, r: 14, t: 14, b: 42}, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const X = logScale(xDomain[0], xDomain[1], m.l, m.l + iw), yt = linTicks(yMax, 4), Y = linScale(0, yt[yt.length - 1], m.t + ih, m.t);
  const xt = logTicks(xDomain[0], xDomain[1]);
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Prompt processing speed by prompt length">
    <g class="grid">${yt.map(v => `<line x1="${m.l}" x2="${m.l + iw}" y1="${Y(v)}" y2="${Y(v)}"/>`).join('')}</g>
    <g class="axis"><line x1="${m.l}" x2="${m.l + iw}" y1="${m.t + ih}" y2="${m.t + ih}"/></g>
    ${yt.map(v => `<text x="${m.l - 8}" y="${Y(v) + 4}" text-anchor="end">${tickText(v)}</text>`).join('')}
    ${xt.map(v => `<text x="${X(v)}" y="${m.t + ih + 18}" text-anchor="middle">${tickText(v)}</text>`).join('')}
    <text class="axis-title" x="${m.l + iw}" y="${H - 4}" text-anchor="end">Prompt tokens (log scale)</text>
    ${series.map(s => `<polyline class="line s${s.slot}" points="${s.points.map(p => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ')}"/>`).join('')}
    ${series.map(s => s.points.map(p => `<g data-tip="${tip([s.label, `${fmtInt(p.y)} tok/s at ${fmtInt(p.x)} prompt tokens`, p.seconds != null ? `${fmt(p.seconds, 1)} s to read the prompt` : '', p.note])}" tabindex="0" role="img" aria-label="${esc(s.label)}: ${fmtInt(p.y)} tokens per second at ${fmtInt(p.x)} prompt tokens"><circle class="hit" cx="${X(p.x)}" cy="${Y(p.y)}" r="13"/><circle class="dot s${s.slot}" cx="${X(p.x)}" cy="${Y(p.y)}" r="4.5"/></g>`).join('')).join('')}
  </svg>`;
}
// horizontal bars: one measure, sorted; on narrow screens each label sits above its bar
function hbarsSVG(rows, unit, digits, W) {
  const compact = W < 640, rowH = compact ? 50 : 34, labelW = compact ? 0 : 250, valueW = 80, H = 8 + rows.length * rowH, iw = W - labelW - valueW;
  const max = Math.max(...rows.map(r => r.value)), X = linScale(0, max, 0, iw);
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(rows.map(r => `${r.label} ${fmt(r.value, digits)} ${unit}`).join('; '))}">
    ${rows.map((r, i) => {
      const top = 4 + i * rowH, y = compact ? top + 22 : top + 7, w = Math.max(2, X(r.value)), h = 20;
      return `<g data-tip="${tip([r.label, `${fmt(r.value, digits)} ${unit}`, r.note])}" tabindex="0" role="img" aria-label="${esc(r.label)}: ${fmt(r.value, digits)} ${esc(unit)}"><rect class="hit" x="0" y="${top}" width="${W}" height="${rowH}"/>${compact ? `<text class="label" x="0" y="${top + 14}">${esc(r.label)}</text>` : `<text class="label" x="${labelW - 12}" y="${y + 14}" text-anchor="end">${esc(r.label)}</text>`}<path class="bar s${r.slot}" d="${barPath(labelW, y, w, h, true)}"/><text class="label-strong" x="${labelW + w + 8}" y="${y + 14}">${fmt(r.value, digits)} ${esc(unit)}</text></g>`;
    }).join('')}
    <line class="zero" x1="${labelW}" x2="${labelW}" y1="4" y2="${H - 4}"/>
  </svg>`;
}
// diverging bars: relative change of one format against the other, on a scale shared across panels
function divergingSVG(rows, limit, W) {
  const compact = W < 520, rowH = compact ? 50 : 36, labelW = compact ? 0 : 150, top0 = 26, H = top0 + 6 + rows.length * rowH;
  const lim = limit || Math.max(25, ...rows.map(r => Math.abs(r.pct))) * 1.35, X = linScale(-lim, lim, labelW + 46, W - 46), zero = X(0);
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(rows.map(r => `${r.label}: ${r.pct > 0 ? '+' : ''}${fmt(r.pct, 0)}%`).join('; '))}">
    <text x="${zero - 6}" y="14" text-anchor="end">slower</text><text x="${zero + 6}" y="14">faster</text>
    ${rows.map((r, i) => {
      const top = top0 + i * rowH, y = compact ? top + 22 : top + 8, h = 20, w = Math.max(2, Math.abs(X(r.pct) - zero)), up = r.pct >= 0;
      const sign = r.pct > 0 ? '+' : r.pct < 0 ? '−' : '', text = `${sign}${fmt(Math.abs(r.pct), 0)}%`;
      return `<g data-tip="${tip([r.label, `${r.a} against ${r.b}`, text])}" tabindex="0" role="img" aria-label="${esc(r.label)}: ${text}"><rect class="hit" x="0" y="${top}" width="${W}" height="${rowH}"/>${compact ? `<text class="label" x="0" y="${top + 14}">${esc(r.label)}</text>` : `<text class="label" x="${labelW - 12}" y="${y + 14}" text-anchor="end">${esc(r.label)}</text>`}<path class="${up ? 'bar-up' : 'bar-down'}" d="${barPath(zero, y, w, h, up)}"/><text class="label-strong" x="${up ? zero + w + 6 : zero - w - 6}" y="${y + 14}" text-anchor="${up ? 'start' : 'end'}">${text}</text></g>`;
    }).join('')}
    <line class="zero" x1="${zero}" x2="${zero}" y1="${top0}" y2="${H - 4}"/>
  </svg>`;
}
// tooltips for any [data-tip], by pointer and keyboard
let tipFor = null;
function showTip(el, x, y) {
  const box = $('#chart-tip'), lines = el.dataset.tip.split('\n');
  box.innerHTML = `<b>${esc(lines[0])}</b>${lines.slice(1).map(l => `<span>${esc(l)}</span>`).join('<br>')}`;
  box.hidden = false;
  tipFor = el;
  moveTip(x, y);
}
function moveTip(x, y) {
  const box = $('#chart-tip'), r = box.getBoundingClientRect();
  box.style.left = Math.max(8, Math.min(window.innerWidth - r.width - 8, x + 14)) + 'px';
  box.style.top = Math.max(8, y - r.height - 12 < 8 ? y + 18 : y - r.height - 12) + 'px';
}
function hideTip() { $('#chart-tip').hidden = true; tipFor = null; }
function tipAnchor(el) { const r = el.getBoundingClientRect(); return [r.left + Math.min(r.width / 2, 120), r.top]; }
document.addEventListener('pointerover', e => { const el = e.target.closest?.('[data-tip]'); if (el && el !== tipFor) showTip(el, e.clientX, e.clientY); });
document.addEventListener('pointermove', e => { if (tipFor && tipFor !== document.activeElement) moveTip(e.clientX, e.clientY); });
document.addEventListener('pointerout', e => { if (tipFor && tipFor !== document.activeElement && !tipFor.contains(e.relatedTarget)) hideTip(); });
document.addEventListener('focusin', e => { const el = e.target.closest?.('[data-tip]'); if (el) showTip(el, ...tipAnchor(el)); });
document.addEventListener('focusout', hideTip);
// A focused point keeps its tooltip while the page scrolls it into view; a hovered one lets go.
window.addEventListener('scroll', () => { if (!tipFor) return; if (tipFor === document.activeElement) moveTip(...tipAnchor(tipFor)); else hideTip(); }, {passive: true});

// ---------------------------------------------------------------- views: speed map
// Charts are registered as slots and drawn after layout at the slot's real width, then redrawn when it changes.
let CHARTS = {};
function chartSlot(key, draw) { CHARTS[key] = draw; return `<div class="chart-slot" data-chart="${esc(key)}"></div>`; }
function drawCharts() {
  for (const slot of $$('[data-chart]')) {
    const draw = CHARTS[slot.dataset.chart], w = Math.floor(slot.clientWidth);
    if (!draw || w < 50 || (Number(slot.dataset.w) === w && slot.firstChild)) continue;
    slot.innerHTML = draw(w);
    slot.dataset.w = w;
  }
}
function renderMap() {
  const w = state.workload, axis = state.axis, curated = new Set(RACE_DEFAULTS.map(([n, e]) => n + '|' + e));
  const points = filterModels().map(m => {
    const r = measurement(m, w), y = r?.metrics?.decode_tps?.median, x = axis === 'disk' ? m.diskGiB : m.totalB;
    if (!isNum(x) || !isNum(y) || x <= 0 || y <= 0) return null;
    const isPicked = selectedGroup(m);
    return {m, x, y, slot: engineSlot(m.engine), selected: isPicked, href: modelURL(m),
      label: isPicked || curated.has(m.model + '|' + m.engine) ? m.name : '',
      tip: [m.name, `${m.engine}, ${m.quant}`, `${fmt(y, 1)} tok/s ${w}`, axis === 'disk' ? `${fmt(x, 1)} GiB of weights` : `${m.params} parameters`, r.metrics.ttft_s?.median != null ? `first token ${fmt(r.metrics.ttft_s.median, 2)} s` : '']};
  }).filter(Boolean);
  const engines = [...new Set(points.map(p => p.m.engine))].sort((a, b) => engineSlot(a) - engineSlot(b));
  const above = axis === 'disk' ? points.filter(p => p.y > GB10_BANDWIDTH / (p.x * 2 ** 30)) : [];
  const rows = points.slice().sort((a, b) => b.y - a.y);
  const table = `<table><thead><tr><th>Setup</th><th class="right">${axis === 'disk' ? 'GiB' : 'Params, B'}</th><th class="right">tok/s</th>${axis === 'disk' ? '<th class="right">Ceiling</th>' : ''}</tr></thead><tbody>${rows.map(p => `<tr><td><span class="engine-dot s${p.slot}" style="display:inline-block;margin-right:.45rem" aria-hidden="true"></span><a href="${p.href}">${esc(p.m.name)}</a></td><td class="right num">${fmt(p.x, 1)}</td><td class="right num">${fmt(p.y, 1)}</td>${axis === 'disk' ? `<td class="right num">${fmt(GB10_BANDWIDTH / (p.x * 2 ** 30), 1)}</td>` : ''}</tr>`).join('')}</tbody></table>`;
  content(`<div class="page-head"><div><h1 class="page-title">Speed against size.</h1><p class="lede">On the GB10, generating a token means reading the model's weights from memory, so bigger weights usually mean slower output. The points that escape that rule are the interesting ones.</p></div></div>
  <div class="map-controls">
    <div class="field"><span>Workload</span>${workloadSegments('map-workload', false)}</div>
    <div class="field"><span>Size measure</span><div class="segmented" role="group" aria-label="Size measure"><button type="button" data-axis="disk" aria-pressed="${axis === 'disk'}">Weights on disk</button><button type="button" data-axis="params" aria-pressed="${axis === 'params'}">Total parameters</button></div></div>
  </div>
  ${points.length ? `<div class="map-layout"><div>
    <figure class="chart-frame chart hud">
      <p class="chart-title">${cap(w)} output speed, tokens per second (log scale)</p>
      <p class="chart-sub">${points.length} setups that follow the leaderboard filters. Select a point to open it.</p>
      ${legendHTML([...engines.map(e => [engineSlot(e), e]), ...(axis === 'disk' ? [['ceiling', 'Memory-bandwidth ceiling for a dense model', 'line']] : [])])}
      ${chartSlot('map', W => speedMapSVG(points, axis, W))}
    </figure>
    ${axis === 'disk' ? `<p class="map-note">The dashed line is a rule of thumb: 273 GB/s of memory bandwidth divided by the weight size gives the best a dense model can do if it reads every weight once per token. ${above.length} of ${points.length} setups beat it. They read fewer bytes per token than they store: mixture-of-experts models only touch their active experts, and speculative decoding (MTP or a drafter) accepts several tokens per pass.</p>` : `<p class="map-note">Parameter count ignores quantization, so two setups with the same count can differ several times in speed. Switch to weights on disk to see the memory-bandwidth ceiling.</p>`}
  </div><aside class="map-aside" aria-label="Plotted values">${table}</aside></div>
  <details class="panel map-table" style="margin-top:1.4rem"><summary>Show as a table</summary><div><div class="table-scroll">${table}</div></div></details>`
  : `<div class="empty"><h2>Nothing to plot</h2><p>No setup with a known size has a measured ${w} speed under the current leaderboard filters.</p><a class="button" href="#models">Adjust the leaderboard filters</a></div>`}`);
  $$('[data-axis]').forEach(b => b.onclick = () => { state.axis = b.dataset.axis; updateInPlace(); });
  bindWorkloadButtons();
}

// ---------------------------------------------------------------- views: long prompts
function contextSeries() {
  const rows = WORK.long_context || [], study = (WORK.studies || []).find(s => s.protocol_id === STUDY_PROTOCOL), byKey = new Map();
  for (const r of rows) {
    const proto = r.protocol?.id || 'unknown', key = r.model_id + '|' + proto;
    if (!byKey.has(key)) {
      const cfg = study?.configs.find(c => c.model_id === r.model_id), m = modelById(r.model_id);
      const studyRun = proto === STUDY_PROTOCOL && cfg;
      const family = /27B/i.test(r.model_name) ? 'Qwen3.8 27B (dense)' : /Flash/i.test(r.model_name) ? 'Qwen3.8 Flash Next (125B, 6B active)' : r.model_name;
      byKey.set(key, {
        key, family, model: m, proto, slot: studyRun ? (cfg.format_family === 'NVFP4' ? 1 : 2) : 3,
        label: studyRun ? `${cfg.format_family}, ${cfg.engine_version.split(' ')[0] === '0.3.6.3' ? 'TensorFold 0.3.6.3' : 'TensorFold 0.6.6'}` : `${m?.quant?.split(',')[0] || r.model_name}, ${dayLabel(r.provenance?.measured_at, {day: 'numeric', month: 'short'})} archive`,
        points: [],
      });
    }
    byKey.get(key).points.push({x: r.prompt_tokens, y: r.prefill_tps, seconds: r.prefill_s ?? r.ttft_s, ttft: r.ttft_s, note: proto === STUDY_PROTOCOL ? 'Cold prompt, one request' : 'Rounded archived value'});
  }
  const series = [...byKey.values()];
  series.forEach(s => s.points.sort((a, b) => a.x - b.x));
  return series.sort((a, b) => a.slot - b.slot);
}
function contextFigures(series, prefix) {
  const families = [...new Set(series.map(s => s.family))];
  const xs = series.flatMap(s => s.points.map(p => p.x)), ys = series.flatMap(s => s.points.map(p => p.y));
  const xDomain = [Math.min(...xs) / 1.3, Math.max(...xs) * 1.3], yMax = Math.max(...ys) * 1.08;
  return families.map((f, i) => { const ss = series.filter(s => s.family === f); return `<figure class="chart-frame chart hud"><h2 class="chart-title">${esc(f)}</h2><p class="chart-sub">Prompt tokens read per second</p>${legendHTML(ss.map(s => [s.slot, s.label, 'line']))}${chartSlot(`${prefix}-${i}`, W => prefillLinesSVG(ss, xDomain, yMax, W))}</figure>`; }).join('');
}
function renderContext() {
  const series = contextSeries(), studyRows = (WORK.long_context || []).filter(r => r.protocol?.id === STUDY_PROTOCOL);
  const biggest = studyRows.filter(r => r.size_label === '128k'), study = (WORK.studies || []).find(s => s.protocol_id === STUDY_PROTOCOL);
  const label = r => study?.configs.find(c => c.model_id === r.model_id)?.label || r.model_name;
  const slot = r => study?.configs.find(c => c.model_id === r.model_id)?.format_family === 'NVFP4' ? 1 : 2;
  const bars = biggest.slice().sort((a, b) => a.prefill_s - b.prefill_s).map(r => ({label: label(r), value: r.prefill_s, slot: slot(r), note: `${fmtInt(r.prompt_tokens)} prompt tokens at ${fmtInt(r.prefill_tps)} tok/s`}));
  content(`<div class="page-head"><div><h1 class="page-title">The wait before the first word.</h1><p class="lede">Before a model writes anything it has to read the whole prompt. With an agent's long context, that reading time can outlast the answer.</p></div><a class="button" href="workloads.json" download>Download workload JSON</a></div>
  ${series.length ? `<p class="muted" style="max-width:78ch;margin-bottom:1.2rem">The 27B's NVFP4 build reads prompts about twice as fast as MLX 4-bit at 7k tokens, and the gap narrows as prompts grow. Flash Next keeps its speed out to 115k. One cold request per setup and size, from the 11 October study.</p>
  <div class="context-grid">
    ${biggest.length ? `<figure class="chart-frame chart hud"><h2 class="chart-title" id="ctx-wait">Reading a ${fmtInt(Math.round(median(biggest.map(r => r.prompt_tokens)) / 1000))}k-token prompt</h2><p class="chart-sub">Seconds of prompt processing before the first token</p>${legendHTML([[1, 'NVFP4 weights'], [2, 'MLX 4-bit weights']])}${chartSlot('ctx-wait', W => hbarsSVG(bars, 's', 1, W))}</figure>` : ''}
    ${contextFigures(series, 'ctx')}
  </div>
  <details class="panel" style="margin-top:1.6rem"><summary>Show as a table</summary><div><div class="table-scroll"><table><thead><tr><th>Setup</th><th>Run</th><th class="right">Prompt tokens</th><th class="right">Prompt tok/s</th><th class="right">Read time</th><th class="right">First token</th></tr></thead><tbody>${series.flatMap(s => s.points.map(p => `<tr><td>${s.model ? `<a href="${modelURL(s.model, 'coding')}">${esc(s.model.name)}</a>` : esc(s.family)}</td><td>${esc(s.label)}</td><td class="right num">${fmtInt(p.x)}</td><td class="right num">${fmtInt(p.y)}</td><td class="right num">${p.seconds != null ? fmt(p.seconds, 2) + ' s' : '—'}</td><td class="right num">${p.ttft != null ? fmt(p.ttft, 2) + ' s' : '—'}</td></tr>`)).join('')}</tbody></table></div></div></details>
  <div class="section prose"><h2>What this does and does not show</h2><p>Prompt speed is reading, not writing: it says nothing about how fast the answer is generated or whether the model actually uses what it read. All four setups in the study did recall a passphrase from the start of a ~104k-token prompt.</p><p>The 11 October prompts start with a unique line so no cached prefix is reused. The 29 September archive values are rounded and their cache settings were not recorded, so compare the shapes rather than single points.</p></div>`
  : '<div class="empty"><h2>No long-prompt results yet</h2><p>Each model page lists its configured context limit; this page shows actual measurements once they are published.</p><a class="button" href="#models">Browse setups</a></div>'}`);
}

// ---------------------------------------------------------------- views: studies
function studyHeadline(s) {
  if (s.headline?.length) return s.headline.map(x => [x.label, x.value, x.note, x.unit]);
  if (s.figures) return s.figures;
  const pair = id => { const a = s.configs.find(c => c.pair === id && c.format_family === 'NVFP4'), b = s.configs.find(c => c.pair === id && c.format_family !== 'NVFP4'); return a && b ? studyMetricRows(a.model_id, b.model_id) : []; };
  const pct = (rows, i) => rows[i] ? (rows[i][1] / rows[i][2] - 1) * 100 : null, signed = v => v == null ? '—' : `${v > 0 ? '+' : '−'}${fmt(Math.abs(v), 0)}%`;
  const big = pair('27b'), flash = pair('flash'), checks = (WORK.checks || []).filter(c => c.study_id === s.id);
  return [[`27B prompt, ${big[3]?.[0].replace('Prompt, ', '') || ''}`, signed(pct(big, 3)), 'NVFP4 against MLX 4-bit'], ['27B coding output', signed(pct(big, 0)), 'NVFP4 against MLX 4-bit'],
    ['Flash Next coding output', signed(pct(flash, 0)), 'NVFP4 against MLX 4-bit'], ['Functional checks', `${checks.filter(c => c.passed).length}/${checks.length}`, 'long recall and tool calls passed']];
}
function studyFigures(s) {
  return studyHeadline(s).map(([label, value, note, unit]) => `<div class="figure"><div class="figure-label">${esc(label)}</div><div class="figure-value">${esc(value)}${unit ? `<small>${esc(unit)}</small>` : ''}</div><div class="figure-note">${rich(note)}</div></div>`).join('');
}
function studyBadges(s) {
  if (!s) return '';
  return `<div class="study-badges">${s.diagram ? '<span class="tag plain">Interactive diagram</span>' : ''}${s.interactive?.length ? '<span class="tag plain">Playground</span>' : ''}</div>`;
}
function studyIntro(s) {
  return `<section class="narrative-lead hud" aria-labelledby="study-glance"><div>
    <h2 id="study-glance">At a glance</h2><p class="answer">${rich(s.answer)}</p>
    <dl class="study-tldr">${(s.tldr || []).map(({tag, text}) => `<div><dt>${esc(tag)}</dt><dd>${rich(text)}</dd></div>`).join('')}</dl>
    </div><div class="feature-figures">${studyFigures(s)}</div></section>`;
}
function studyFold(id, title, body) {
  return body ? `<details class="study-fold" id="${id}"><summary>${esc(title)}</summary><div>${body}</div></details>` : '';
}
function studyLimits(s) {
  return studyFold('study-limits', 'Limits and caveats', s.caveats?.length ? `<ul class="findings">${s.caveats.map(c => `<li>${rich(c)}</li>`).join('')}</ul>` : '');
}
function diagramSVG(diagram, mobile = false) {
  const {type, nodes} = diagram;
  const pipeline = type === 'pipeline';
  const vertical = pipeline && mobile;
  const width = pipeline ? (vertical ? 320 : nodes.length * 185 - 20) : 420;
  const grouped = type === 'compare';
  const stride = pipeline ? (vertical ? 71 : 185) : grouped ? 62 : 53;
  const height = pipeline ? (vertical ? nodes.length * stride - 17 : 60) : nodes.length * stride;
  const markup = nodes.map((node, i) => {
    const x = pipeline && !vertical ? i * stride : 0;
    const y = pipeline && !vertical ? 0 : i * stride;
    const last = i === nodes.length - 1;
    const label = esc(node.label);
    let shape;
    if (pipeline) {
      const connector = vertical ? `M160 53v18` : `M164 30h21`;
      shape = `${last ? '' : `<path class="flow-track" d="${connector}"/><path class="flow-pulse" d="${connector}"/>`}
        <rect class="diagram-tile" x="1" y="1" width="${vertical ? 318 : 163}" height="${vertical ? 52 : 58}" rx="8"/>
        <text x="${vertical ? 160 : 82}" y="${vertical ? 27 : 30}" text-anchor="middle" dominant-baseline="central">${label}</text>`;
    } else {
      let offset = 12;
      const bars = (node.segments || [node.share]).map((share, j) => {
        const barWidth = Math.min(1, Math.max(0, share)) * 396;
        const start = type === 'stack' ? offset : 12;
        offset += barWidth;
        return `<rect class="diagram-bar tone-${j % 3}" x="${start}" y="${30 + (grouped ? j * 9 : 0)}" width="${barWidth}" height="6" rx="2"/>`;
      }).join('');
      shape = `<rect class="diagram-tile" x="1" y="1" width="418" height="${stride - 7}" rx="7"/>
        <text x="12" y="21">${label}</text><text x="408" y="21" text-anchor="end" class="diagram-value">${esc(node.value)}</text>
        <rect class="diagram-track" x="12" y="30" width="396" height="6" rx="2"/>${grouped ? '<rect class="diagram-track" x="12" y="39" width="396" height="6" rx="2"/>' : ''}${bars}`;
    }
    return `<g transform="translate(${x} ${y})" role="button" tabindex="0" aria-label="${label}" aria-pressed="${i === 0}" data-study-choice="${i}">${shape}</g>`;
  }).join('');
  return `<svg class="study-diagram-svg ${pipeline ? (mobile ? 'flow-mobile' : 'flow-wide') : 'diagram-chart'}" viewBox="0 0 ${width} ${height}" role="group" aria-label="${esc(diagram.title)}">${markup}</svg>`;
}
function studyMetrics(metrics = []) {
  return metrics.length ? `<dl class="play-metrics">${metrics.map(([label, value, ratio]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd>
    ${isNum(ratio) ? `<span class="play-meter" aria-hidden="true"><span style="--fill:${Math.min(1, Math.max(0, ratio))}"></span></span>` : ''}</div>`).join('')}</dl>` : '';
}
function studySlots(slots, label) {
  if (!slots) return '';
  return `<ul class="play-slots" aria-label="${esc(label || 'Inference slot occupancy')}" style="--slots:${slots.length}">${slots.map((job, i) => `<li class="${job ? 'has-job' : ''}"><span>Slot ${i + 1}</span><strong>${esc(job || 'Free')}</strong></li>`).join('')}</ul>`;
}
function studyResult(option) {
  return `<p class="play-selection">${esc(option.label)}</p>${studyMetrics(option.metrics)}${studySlots(option.slots, option.slot_label)}
    ${option.payload ? `<pre class="play-payload"><code>${esc(option.payload)}</code></pre>` : ''}<p class="play-note">${rich(option.note)}</p>`;
}
function studyPlay(s) {
  const panel = (item, key, controls, bodyHTML, cls = '') => `<section class="study-play ${cls}" data-study-panel="${key}" data-active="0" aria-labelledby="study-play-${key}">
    <div class="study-play-heading"><h2 id="study-play-${key}">${esc(item.title)}</h2>${item.note ? `<p>${rich(item.note)}</p>` : ''}</div>
    ${controls}${bodyHTML}</section>`;

  const raceHTML = (item, key) => {
    const scenarios = item.scenarios || [];
    const sc0 = scenarios[0];
    if (!sc0) return '';
    const tabs = scenarios.map((sc, j) => `<button type="button" data-race-scenario="${j}" aria-pressed="${j === 0}">${esc(sc.label)}</button>`).join('');
    const speeds = [15, 30, 60].map(sp => `<button type="button" data-race-speed="${sp}" aria-pressed="${sp === (item.default_speed || 30)}">${sp}×</button>`).join('');
    return `<section class="study-play study-play-full srace-card" data-study-race="${key}" aria-labelledby="study-play-${key}">
      <div class="study-play-heading">
        <div><h2 id="study-play-${key}">${esc(item.title)}</h2>${item.note ? `<p>${rich(item.note)}</p>` : ''}</div>
        <div class="srace-transport">
          <button type="button" class="primary srace-play-btn" data-race-toggle>⏸ Pause</button>
          <button type="button" class="quiet" data-race-replay>↺ Replay</button>
          <div class="segmented srace-speeds" role="group" aria-label="Playback speed">${speeds}</div>
        </div>
      </div>
      <div class="srace-bar">
        <div class="play-choices srace-scenarios" role="group" aria-label="Benchmark race">${tabs}</div>
        <div class="srace-legend"><span><i class="srace-dot work"></i>Useful work</span><span><i class="srace-dot bloat"></i>Thinking bloat</span><span class="srace-clock tabular" data-race-clock>0 s</span></div>
      </div>
      <div class="srace-lanes" data-race-lanes></div>
      <p class="srace-takeaway" data-race-takeaway aria-live="polite"></p>
    </section>`;
  };

  const advisorHTML = (item, key) => {
    const jobs = item.jobs || [];
    if (!jobs.length) return '';
    const btns = jobs.map((j, idx) => `<button type="button" data-advisor-job="${idx}" aria-pressed="${idx === 0}"><span class="adv-kicker">${esc(j.tag || '')}</span><strong>${esc(j.label)}</strong></button>`).join('');
    return `<section class="study-play study-play-full advisor-wrap" data-study-advisor="${key}" aria-labelledby="study-play-${key}">
      <div class="study-play-heading"><h2 id="study-play-${key}">${esc(item.title)}</h2>${item.note ? `<p>${rich(item.note)}</p>` : ''}</div>
      <div class="advisor-jobs" role="group" aria-label="${esc(item.title)}">${btns}</div>
      <div class="advisor-result" data-advisor-result aria-live="polite"></div>
    </section>`;
  };

  const auditFlipHTML = (item, key) => {
    const cases = item.cases || [];
    if (!cases.length) return '';
    const btns = cases.map((c, idx) => `<button type="button" data-audit-case="${idx}" aria-pressed="${idx === 0}">${esc(c.label)}</button>`).join('');
    return `<section class="study-play study-play-full audit-wrap" data-study-audit="${key}" aria-labelledby="study-play-${key}">
      <div class="study-play-heading">
        <div><h2 id="study-play-${key}">${esc(item.title)}</h2>${item.note ? `<p>${rich(item.note)}</p>` : ''}</div>
        <div class="segmented audit-mode" role="group" aria-label="Grading mode">
          <button type="button" data-audit-mode="regex" aria-pressed="true">Auto-Regex Grader</button>
          <button type="button" data-audit-mode="human" aria-pressed="false">Eye-Audited Truth</button>
        </div>
      </div>
      <div class="play-choices" role="group" aria-label="Audited test cases">${btns}</div>
      <div class="audit-stage" data-audit-stage aria-live="polite"></div>
    </section>`;
  };

  const widgets = (s.interactive || []).map((item, i) => {
    if (item.type === 'playable_race') return raceHTML(item, i);
    if (item.type === 'advisor') return advisorHTML(item, i);
    if (item.type === 'audit_flip') return auditFlipHTML(item, i);
    const choices = item.options.map((o, j) => `<button type="button" data-study-choice="${j}" aria-pressed="${j === 0}" aria-controls="study-result-${i}">${esc(o.label)}</button>`).join('');
    const steps = item.type === 'walkthrough' || item.type === 'quiz_check';
    return panel(item, i, `<div class="play-choices${steps ? ' walkthrough-choices' : ''}" role="group" aria-label="${esc(item.title)}">${choices}</div>`, `<div class="play-result" id="study-result-${i}" aria-live="polite">${studyResult(item.options[0])}</div>`);
  }).join('');

  const d = s.diagram;
  const diagram = d ? panel(d, 'diagram', diagramSVG(d) + (d.type === 'pipeline' ? diagramSVG(d, true) : ''), `<div class="play-result" id="study-result-diagram" aria-live="polite">${studyResult(d.nodes[0])}</div>`, s.interactive?.some(x => x.type === 'playable_race') ? '' : 'study-play-full') : '';
  return diagram || widgets ? `<div class="study-playground">${widgets}${diagram}</div>` : '';
}

const StudyRace = {
  timers: [],
  stop() {
    for (const st of this.timers) { if (st.raf) cancelAnimationFrame(st.raf); st.raf = 0; st.playing = false; }
    this.timers = [];
  },
  mount(el, item) {
    const scenarios = item.scenarios || [];
    if (!scenarios.length) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const st = { idx: 0, speed: item.default_speed || 30, elapsed: 0, playing: !reduced, last: 0, raf: 0 };
    this.timers.push(st);
    const lanesBox = $('[data-race-lanes]', el), clockEl = $('[data-race-clock]', el), noteEl = $('[data-race-takeaway]', el), playBtn = $('[data-race-toggle]', el);

    const buildLanes = () => {
      const sc = scenarios[st.idx];
      const maxTime = Math.max(...sc.lanes.map(l => l.time_s));
      lanesBox.innerHTML = sc.lanes.map((l, i) => `
        <div class="srace-lane" data-srace-i="${i}">
          <div class="srace-meta">
            <div class="srace-title"><strong>${esc(l.model)}</strong>${l.tag ? `<span class="lane-role">${esc(l.tag)}</span>` : ''}</div>
            <div class="srace-sub">${esc(l.sub || '')}</div>
          </div>
          <div class="srace-track-wrap">
            <div class="srace-track" style="--target:${(l.time_s / maxTime * 100).toFixed(2)}%">
              <span class="srace-fill work" data-work style="width:0%"></span>
              <span class="srace-fill bloat" data-bloat style="width:0%"></span>
            </div>
            <div class="srace-status" data-status></div>
          </div>
        </div>`).join('');
      noteEl.innerHTML = `<strong>What you're watching:</strong> ${rich(sc.takeaway || '')}`;
      st.maxTime = maxTime;
      st.elapsed = reduced ? maxTime : 0;
      draw();
    };

    const draw = () => {
      const sc = scenarios[st.idx];
      const maxTime = st.maxTime || 1;
      const cur = Math.min(st.elapsed, maxTime);
      clockEl.textContent = `${fmtInt(Math.round(cur))} s / ${fmtInt(Math.round(maxTime))} s`;
      sc.lanes.forEach((l, i) => {
        const row = $(`[data-srace-i="${i}"]`, lanesBox);
        if (!row) return;
        const done = cur >= l.time_s;
        const t = Math.min(cur, l.time_s);
        const totalPct = (t / maxTime) * 100;
        const bloatFrac = Math.max(0, Math.min(0.65, l.bloat_ratio || 0));
        const workPct = totalPct * (1 - bloatFrac);
        const bloatPct = totalPct * bloatFrac;
        $('[data-work]', row).style.width = workPct.toFixed(2) + '%';
        $('[data-bloat]', row).style.width = bloatPct.toFixed(2) + '%';
        row.classList.toggle('is-done', done);
        row.classList.toggle('is-warn', done && Boolean(l.warn));
        const stEl = $('[data-status]', row);
        if (done) stEl.innerHTML = `<b>${esc(l.finish_label || (fmtInt(Math.round(l.time_s)) + ' s'))}</b><span>${esc(l.score || '')}</span>`;
        else stEl.innerHTML = `<b class="dim">${fmtInt(Math.round(t))} s</b><span>${Math.round((t / l.time_s) * 100)}% · ${esc(l.live_note || 'running…')}</span>`;
      });
      if (cur >= maxTime && st.playing) {
        st.playing = false;
        if (st.raf) cancelAnimationFrame(st.raf);
        st.raf = 0;
        playBtn.textContent = '▶ Replay';
      }
    };

    const tick = now => {
      if (!st.playing) { st.raf = 0; return; }
      const dt = Math.min(0.1, (now - st.last) / 1000);
      st.last = now;
      st.elapsed += dt * st.speed;
      draw();
      if (st.playing) st.raf = requestAnimationFrame(tick);
    };

    const start = (fromZero = false) => {
      if (fromZero || st.elapsed >= (st.maxTime || 1)) st.elapsed = 0;
      st.playing = true;
      playBtn.textContent = '⏸ Pause';
      st.last = performance.now();
      if (!st.raf) st.raf = requestAnimationFrame(tick);
    };

    const pause = () => {
      st.playing = false;
      if (st.raf) cancelAnimationFrame(st.raf);
      st.raf = 0;
      playBtn.textContent = st.elapsed >= (st.maxTime || 1) ? '▶ Replay' : '▶ Play';
    };

    playBtn.onclick = () => (st.playing ? pause() : start(false));
    $('[data-race-replay]', el).onclick = () => start(true);
    $$('[data-race-scenario]', el).forEach(b => b.onclick = () => {
      st.idx = Number(b.dataset.raceScenario);
      $$('[data-race-scenario]', el).forEach(x => x.setAttribute('aria-pressed', x === b));
      buildLanes();
      if (!reduced) start(true);
    });
    $$('[data-race-speed]', el).forEach(b => b.onclick = () => {
      st.speed = Number(b.dataset.raceSpeed);
      $$('[data-race-speed]', el).forEach(x => x.setAttribute('aria-pressed', x === b));
    });

    buildLanes();
    if (!reduced) start(true);
    else playBtn.textContent = '▶ Play';
  },
};

function bindStudyPlay(s) {
  StudyRace.stop();
  $$('[data-study-race]').forEach(el => {
    const item = s.interactive[Number(el.dataset.studyRace)];
    if (item) StudyRace.mount(el, item);
  });
  $$('[data-study-advisor]').forEach(el => {
    const item = s.interactive[Number(el.dataset.studyAdvisor)];
    const out = $('[data-advisor-result]', el);
    const show = idx => {
      const j = item.jobs[idx];
      if (!j) return;
      $$('[data-advisor-job]', el).forEach((b, k) => b.setAttribute('aria-pressed', k === idx));
      out.innerHTML = `<div class="advisor-winner">
        <div><span class="kicker">Recommended Pick</span><h3>${esc(j.winner)}</h3><p class="advisor-hw">${esc(j.hardware)} · <code>${esc(j.effort)}</code></p></div>
        <span class="advisor-badge">${esc(j.headline_stat)}</span>
      </div>
      ${studyMetrics(j.metrics)}
      <div class="advisor-compare">
        <div class="adv-box good"><strong>Why it wins</strong><p>${rich(j.why)}</p></div>
        <div class="adv-box caveat"><strong>Why not the runner-up</strong><p>${rich(j.avoid)}</p></div>
      </div>`;
    };
    $$('[data-advisor-job]', el).forEach(b => b.onclick = () => show(Number(b.dataset.advisorJob)));
    show(0);
  });
  $$('[data-study-audit]').forEach(el => {
    const item = s.interactive[Number(el.dataset.studyAudit)];
    const out = $('[data-audit-stage]', el);
    let idx = 0, mode = 'regex';
    const renderFlip = () => {
      const c = item.cases[idx];
      if (!c) return;
      const isHuman = mode === 'human';
      const verdict = isHuman ? c.human_verdict : c.regex_verdict;
      const ok = isHuman ? c.human_ok : c.regex_ok;
      const why = isHuman ? c.human_why : c.regex_why;
      $$('[data-audit-case]', el).forEach((b, k) => b.setAttribute('aria-pressed', k === idx));
      $$('[data-audit-mode]', el).forEach(b => b.setAttribute('aria-pressed', b.dataset.auditMode === mode));
      out.innerHTML = `<div class="audit-head">
        <div><strong>${esc(c.title)}</strong><span class="audit-model">${esc(c.model)}</span></div>
        <span class="audit-pill ${ok ? 'pass' : 'fail'}">${esc(verdict)}</span>
      </div>
      <blockquote class="audit-quote">${esc(c.snippet)}</blockquote>
      <p class="play-note">${rich(why)}</p>
      <div class="audit-cta"><button type="button" class="quiet" data-audit-flip-now>${isHuman ? '← Switch back to Naive Auto-Regex' : '👁️ Flip to Eye-Audited Truth →'}</button></div>`;
      $('[data-audit-flip-now]', out).onclick = () => { mode = isHuman ? 'regex' : 'human'; renderFlip(); };
    };
    $$('[data-audit-case]', el).forEach(b => b.onclick = () => { idx = Number(b.dataset.auditCase); renderFlip(); });
    $$('[data-audit-mode]', el).forEach(b => b.onclick = () => { mode = b.dataset.auditMode; renderFlip(); });
    renderFlip();
  });
  $$('[data-study-panel]').forEach(panel => {
    const items = panel.dataset.studyPanel === 'diagram' ? s.diagram.nodes : s.interactive[panel.dataset.studyPanel].options;
    const buttons = $$('[data-study-choice]', panel);
    const result = $('.play-result', panel);
    function choose(button) {
      const key = button.dataset.studyChoice;
      if (key === panel.dataset.active) return;
      panel.dataset.active = key;
      buttons.forEach(b => b.setAttribute('aria-pressed', b.dataset.studyChoice === key));
      result.innerHTML = studyResult(items[key]);
    }
    buttons.forEach(button => {
      button.onclick = () => choose(button);
      if (button instanceof SVGElement) button.onkeydown = event => {
        if (!['Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        choose(button);
      };
    });
  });
}
function renderStudies() {
  const studies = WORK.studies || [];
  const byDate = (a, b) => b.date.localeCompare(a.date) || (b.order || 0) - (a.order || 0);
  const timeline = WORK.timeline || [];
  const linked = new Set(timeline.map(t => t.study_id));
  const missing = studies.filter(s => !linked.has(s.id)).map(s => ({
    ...s, study_id: s.id, link: '#study/' + s.id, summary: s.answer,
  }));
  const items = [...timeline].reverse().concat(missing).sort(byDate);
  const latest = studies.slice().sort(byDate)[0];
  content(`<div class="page-head"><div><h1 class="page-title">SparkBench studies</h1><p class="lede">Explore benchmarks and field observations from the DGX Spark. Each study shows what was measured and where the results apply.</p></div></div>
  ${latest ? `<section class="studies-feature hud" aria-labelledby="feature-title"><div><p class="kicker">Latest ${esc(latest.kind || 'study')}, ${esc(dayLabel(latest.date))}</p><h2 id="feature-title">${esc(latest.title)}</h2><p class="answer">${rich(latest.answer)}</p>${studyBadges(latest)}<a class="button primary" href="#study/${esc(latest.id)}">Open the study</a></div>
    <div class="feature-figures">${studyFigures(latest)}</div></section>` : ''}
  <h2 class="sr-only">Timeline</h2>
  <ol class="timeline">${items.map(t => `<li class="${t.study_id ? 'featured' : ''}"><time datetime="${esc(t.date)}">${esc(dayLabel(t.date, {day: 'numeric', month: 'short', year: 'numeric'}))}</time><div><h3><a href="${esc(t.link)}">${esc(t.title)}</a></h3><p>${rich(t.summary)}</p>${studyBadges(studyById(t.study_id))}</div></li>`).join('')}</ol>`);
}
function studyMetricRows(a, b) {
  const res = (id, w) => (WORK.results || []).find(r => r.model_id === id && r.workload === w && r.protocol?.id === STUDY_PROTOCOL)?.metrics?.decode_tps?.median;
  const conc = id => (WORK.concurrency || []).find(c => c.model_id === id && c.protocol_id === STUDY_PROTOCOL)?.aggregate_tps;
  const row = (id, s) => (WORK.long_context || []).find(r => r.model_id === id && r.protocol?.id === STUDY_PROTOCOL && r.size_label === s), pre = (id, s) => row(id, s)?.prefill_tps;
  const size = s => { const n = row(a, s)?.prompt_tokens; return n ? `~${Math.round(n / 1000)}k` : s; };
  return [['Coding output', res(a, 'coding'), res(b, 'coding'), 'tok/s', 1], ['Chat output', res(a, 'chat'), res(b, 'chat'), 'tok/s', 1], ['Four streams', conc(a), conc(b), 'tok/s total', 1],
    [`Prompt, ${size('8k')}`, pre(a, '8k'), pre(b, '8k'), 'tok/s', 0], [`Prompt, ${size('32k')}`, pre(a, '32k'), pre(b, '32k'), 'tok/s', 0], [`Prompt, ${size('128k')}`, pre(a, '128k'), pre(b, '128k'), 'tok/s', 0]]
    .filter(r => isNum(r[1]) && isNum(r[2]));
}
function studySources(s) {
  if (!s.sources?.length) return '';
  const sources = s.sources.map(x => Array.isArray(x) ? {label: x[0], url: x[1]} : x);
  return studyFold('study-sources', 'Sources and evidence', `<ul class="source-list">${sources.map(x => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.label)}</a>${x.note ? `<span>${rich(x.note)}</span>` : ''}</li>`).join('')}</ul>`);
}
function renderNarrativeStudy(s) {
  const evidence = s.evidence || [];
  const protocol = s.protocol || [];
  const rawTables = s.tables || [];
  const findings = s.findings || [];
  const hasPlay = Boolean(s.diagram || s.interactive?.length);
  const cell = (v, c) => `<td class="${c.right ? 'right num' : ''}">${esc(v)}</td>`;
  const renderOneTable = t => `<figure class="chart-frame hud"><p class="chart-title">${esc(t.title)}</p>${t.sub ? `<p class="chart-sub">${esc(t.sub)}</p>` : ''}
    <div class="table-scroll" style="margin-top:.5rem"><table><thead><tr>${t.columns.map(c => `<th class="${c.right ? 'right' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${t.rows.map(r => `<tr>${r.map((v, i) => cell(v, t.columns[i] || {})).join('')}</tr>`).join('')}</tbody></table></div>
    ${t.note ? `<p class="small muted" style="margin:.75rem 0 0">${esc(t.note)}</p>` : ''}</figure>`;

  const tabs = [
    ...(hasPlay ? [['play', '▶ Play & Explore']] : []),
    ['findings', `Key Findings (${findings.length})`],
    ...(rawTables.length ? [['tables', `Data Tables (${rawTables.length})`]] : []),
    ['method', 'Method & Proof'],
  ];
  const defaultTab = tabs[0][0];

  const tldrStrip = s.tldr?.length ? `<div class="tldr-cards">${s.tldr.map(({tag, text}) => `<article class="tldr-card"><h3>${esc(tag)}</h3><p>${rich(text)}</p></article>`).join('')}</div>` : '';
  const tableTabsHTML = rawTables.length > 1
    ? `<div class="play-choices table-tabs" role="group" aria-label="Choose a data table">${rawTables.map((t, i) => `<button type="button" data-table-pick="${i}" aria-pressed="${i === 0}">${esc(t.short_title || t.title.split(':')[0])}</button>`).join('')}</div>`
    : '';

  content(`<a class="back" href="#studies">All studies</a>
  <div class="page-head study-head" style="padding-top:1.1rem">
    <div>
      <p class="kicker">${esc(dayLabel(s.date))} · ${esc(s.kind || 'study')}</p>
      <h1 class="page-title">${esc(s.title)}</h1>
      <p class="lede">${esc(s.question)}</p>
    </div>
    <div class="study-status"><span class="tag">${esc(s.evidence_level || 'Evidence recorded')}</span>${s.csv ? `<a class="button" href="${esc(s.csv)}" download>Download CSV</a>` : ''}</div>
  </div>

  <section class="narrative-lead hud study-verdict-card" aria-labelledby="study-glance">
    <div><p class="kicker" id="study-glance">Bottom line</p><p class="answer">${rich(s.answer)}</p></div>
    <div class="feature-figures">${studyFigures(s)}</div>
  </section>

  <nav class="study-tabs" aria-label="Choose what to read">
    <div class="segmented" role="tablist">
      ${tabs.map(([id, label]) => `<button type="button" role="tab" data-study-tab="${id}" aria-selected="${id === defaultTab}" aria-pressed="${id === defaultTab}">${esc(label)}</button>`).join('')}
    </div>
    <button type="button" class="quiet study-all-btn" data-study-tab="all" aria-pressed="false">Show everything on 1 page</button>
  </nav>

  ${hasPlay ? `<div class="study-pane" data-study-pane="play">${studyPlay(s)}${tldrStrip}</div>` : ''}

  <div class="study-pane" data-study-pane="findings" ${defaultTab === 'findings' ? '' : 'hidden'}>
    <section aria-labelledby="study-findings">
      <div class="section-head"><div><h2 id="study-findings">Key takeaways</h2><p>Each takeaway stands alone — skim the bold headline, read the proof only if you need it.</p></div></div>
      <ol class="finding-cards">${findings.map((f, i) => `<li><span class="finding-num">${String(i + 1).padStart(2, '0')}</span><div>${rich(f)}</div></li>`).join('')}</ol>
      ${s.outcome ? `<p class="notice" style="max-width:78ch">${rich(s.outcome)}</p>` : ''}
    </section>
  </div>

  ${rawTables.length ? `<div class="study-pane" data-study-pane="tables" hidden>
    <section aria-labelledby="study-data">
      <div class="section-head"><div><h2 id="study-data">Measured tables</h2><p>Pick one table at a time instead of scrolling a wall of numbers.</p></div>${s.csv ? `<a class="button" href="${esc(s.csv)}" download>Download flat CSV</a>` : ''}</div>
      ${tableTabsHTML}
      <div class="study-table-stage" data-table-stage>${renderOneTable(rawTables[0])}</div>
    </section>
  </div>` : ''}

  <div class="study-pane" data-study-pane="method" hidden>
    ${evidence.length ? `<section aria-labelledby="study-evidence"><h2 id="study-evidence">Evidence ledger</h2><div class="evidence-grid">${evidence.map(e => `<article><p class="kicker">${esc(e.label)}</p><p class="evidence-value">${esc(e.value)}</p><p>${esc(e.note || '')}</p></article>`).join('')}</div></section>` : ''}
    ${s.method ? `<section class="section" aria-labelledby="study-method"><h2 id="study-method">How it was measured</h2><p class="muted" style="max-width:82ch">${rich(s.method)}</p></section>` : ''}
    <div class="study-folds">${studyFold('study-protocol', `Full protocol (${protocol.length} steps)`, protocol.length ? `<ol class="protocol-list">${protocol.map(step => `<li>${rich(step)}</li>`).join('')}</ol>` : '')}
    ${studyLimits(s)}${studySources(s)}</div>
  </div>`);

  bindStudyPlay(s);

  // Bind reading-choice tabs
  const setTab = id => {
    const showAll = id === 'all';
    $$('[data-study-tab]').forEach(b => {
      const on = b.dataset.studyTab === id;
      b.setAttribute('aria-pressed', on);
      if (b.getAttribute('role') === 'tab') b.setAttribute('aria-selected', on);
    });
    $$('[data-study-pane]').forEach(p => { p.hidden = !showAll && p.dataset.studyPane !== id; });
    // In "all" view, render all tables cleanly inside the tables pane
    const stage = $('[data-table-stage]');
    if (stage && rawTables.length > 1) {
      if (showAll) {
        stage.innerHTML = `<div class="pair-grid">${rawTables.map(renderOneTable).join('')}</div>`;
        $('.table-tabs')?.setAttribute('hidden', '');
      } else {
        $('.table-tabs')?.removeAttribute('hidden');
        const activeBtn = $('[data-table-pick][aria-pressed="true"]');
        const ti = activeBtn ? Number(activeBtn.dataset.tablePick) : 0;
        stage.innerHTML = renderOneTable(rawTables[ti] || rawTables[0]);
      }
    }
  };
  $$('[data-study-tab]').forEach(b => b.onclick = () => setTab(b.dataset.studyTab));
  $$('[data-table-pick]').forEach(b => b.onclick = () => {
    const ti = Number(b.dataset.tablePick);
    $$('[data-table-pick]').forEach(x => x.setAttribute('aria-pressed', x === b));
    const stage = $('[data-table-stage]');
    if (stage && rawTables[ti]) stage.innerHTML = renderOneTable(rawTables[ti]);
  });
}
function renderStudy(id) {
  const s = studyById(id);
  if (!s) { content('<div class="empty"><h1 class="page-title">Study not found</h1><p>This link may point to a study that has not been published.</p><a class="button" href="#studies">All studies</a></div>'); return; }
  if (!s.pairs || (s.kind && s.kind !== 'benchmark')) { renderNarrativeStudy(s); return; }
  const cfg = s.configs, setup = c => modelById(c.model_id);
  const pairRows = Object.fromEntries(s.pairs.map(p => { const a = cfg.find(c => c.pair === p.id && c.format_family === 'NVFP4'), b = cfg.find(c => c.pair === p.id && c.format_family !== 'NVFP4'); return [p.id, a && b ? studyMetricRows(a.model_id, b.model_id) : []]; }));
  const limit = Math.max(25, ...Object.values(pairRows).flat().map(([, x, y]) => Math.abs((x / y - 1) * 100))) * 1.35;
  const pairHTML = s.pairs.map(p => {
    const b = cfg.find(c => c.pair === p.id && c.format_family !== 'NVFP4'), rows = pairRows[p.id];
    if (!rows.length) return '';
    const bars = rows.map(([label, x, y, unit, d]) => ({label, pct: (x / y - 1) * 100, a: `${fmt(x, d)} ${unit}`, b: `${fmt(y, d)}`}));
    return `<figure class="chart-frame chart hud"><p class="chart-title">${esc(p.label)}</p><p class="chart-sub">NVFP4 compared with ${esc(b.format_family)}, same prompts</p>
      ${chartSlot('pair-' + p.id, W => divergingSVG(bars, limit, W))}
      <div class="table-scroll" style="margin-top:.5rem"><table><thead><tr><th>Measure</th><th class="right">NVFP4</th><th class="right">${esc(b.format_family)}</th></tr></thead><tbody>${rows.map(([label, x, y, unit, d]) => `<tr><td>${label}<div class="model-sub">${unit}</div></td><td class="right num">${fmt(x, d)}</td><td class="right num">${fmt(y, d)}</td></tr>`).join('')}</tbody></table></div>
      <p class="small ${p.same_engine_version ? 'muted' : ''}" style="margin:.75rem 0 0">${p.same_engine_version ? '' : '<span class="tag warn">Engine versions differ</span> '}${esc(p.note)}</p></figure>`;
  }).join('');
  const checks = (WORK.checks || []).filter(c => c.study_id === s.id), series = contextSeries().filter(x => x.proto === s.protocol_id);
  const profile = (WORK.profiles || []).find(p => p.id === s.protocol_id);
  content(`<a class="back" href="#studies">All studies</a>
  <div class="page-head" style="padding-top:1.1rem"><div><p class="kicker">${esc(dayLabel(s.date))} · ${esc(s.evidence_level || 'benchmark')}</p><h1 class="page-title">${esc(s.title)}</h1><p class="lede">${esc(s.question)}</p></div><div class="actions"><a class="button" href="${esc(s.csv || 'quant-study-20261011.csv')}" download>Download CSV</a></div></div>
  ${studyIntro(s)}
  ${studyPlay(s)}
  <div class="study-top">
    <section aria-labelledby="study-findings"><h2 id="study-findings" style="margin-top:1.8rem">Findings</h2><ul class="findings" style="margin-top:.75rem">${s.findings.map(f => `<li>${rich(f)}</li>`).join('')}</ul><p class="notice" style="max-width:78ch">${rich(s.outcome)}</p></section>
    <section class="section" aria-labelledby="study-pairs"><h2 id="study-pairs">Format against format</h2><p class="muted" style="max-width:70ch">How much faster or slower each NVFP4 build is than the MLX 4-bit build of the same model. Bars to the right are faster.</p>
      <div class="pair-grid" style="margin-top:1rem">${pairHTML}</div></section>
  </div>
  ${series.length ? `<section class="section" aria-labelledby="study-prefill"><h2 id="study-prefill">Prompt speed by length</h2><div class="small-multiples" style="margin-top:1rem">${contextFigures(series, 'sctx')}</div></section>` : ''}
  <section class="section" aria-labelledby="study-setups"><h2 id="study-setups">The four setups</h2>
    <div class="table-scroll"><table><thead><tr><th>Setup</th><th>Checkpoint</th><th>TensorFold</th><th class="right">Weights</th><th>Speculative decoding</th><th class="right">Long recall</th><th class="right">Tool call</th></tr></thead><tbody>${cfg.map(c => { const m = setup(c), srv = m?.config?.server || {}, ch = checks.filter(x => x.model_id === c.model_id), ok = k => { const x = ch.find(y => y.check === k); return x == null ? '—' : x.passed ? '<span class="check-ok">Passed</span>' : '<span class="check-fail">Failed</span>'; }; const spec = (WORK.results || []).find(r => r.model_id === c.model_id && r.protocol?.id === s.protocol_id)?.protocol?.notes?.find(n => n.startsWith('Speculative')); return `<tr><td>${m ? `<a class="model-name" href="${modelURL(m, 'coding')}">${esc(c.label)}</a>` : esc(c.label)}</td><td class="small">${esc(c.checkpoint)}</td><td class="small">${esc(c.engine_version.split(' ')[0])}</td><td class="right num">${m?.diskGiB != null ? fmt(m.diskGiB, 1) + ' GiB' : '—'}</td><td class="small">${esc((srv.speculative_decoding || spec?.replace('Speculative decoding on: ', '') || '').replace(/\.$/, ''))}</td><td class="right">${ok('long_recall')}</td><td class="right">${ok('tool_call')}</td></tr>`; }).join('')}</tbody></table></div></section>
  <div class="study-folds">${studyFold('study-protocol', 'Full protocol', `<p class="muted">${rich(profile?.description || '')}</p><p class="small muted">Prompt text is redacted. Each result carries its SHA-256 hash. Weight sizes exclude the 3.6 GiB DFlash2 drafter used by both 27B setups.</p>`)}
  ${studyLimits(s)}${studySources(s)}</div>`);
  bindStudyPlay(s);
}

// ---------------------------------------------------------------- views: model detail
function specs(rows) { return `<dl class="specs">${rows.filter(([, v]) => v !== undefined).map(([l, v]) => `<dt>${esc(l)}</dt><dd>${esc(v ?? 'Not recorded')}</dd>`).join('')}</dl>`; }
function figuresHTML(m, r) {
  const metrics = r?.metrics || {};
  const items = m.kind === 'embedding'
    ? [['Input throughput', m.input_tps_wall?.median, 'tok/s', 1], ['Wall time', m.wall_s?.median, 's', 3], ['Load time', m.load_s, 's', 3], ['Loaded allocation', m.loaded_allocated_gib, 'GiB', 1]]
    : [['Output speed', metrics.decode_tps?.median, 'tok/s', 1], ['First token', metrics.ttft_s?.median, 's', 3], ['Prompt speed', metrics.prefill_tps?.median, 'tok/s', 0], ['End-to-end', metrics.end_to_end_tps?.median, 'tok/s', 1]];
  return `<div class="figures">${items.map(([label, v, unit, d]) => `<div class="figure"><div class="figure-label">${label}</div><div class="figure-value">${fmt(v, d)}${v == null ? '' : `<small>${unit}</small>`}</div><div class="figure-note">${v == null ? 'Not recorded for this workload' : 'Median' + (r?.trial_count ? ` of ${r.trial_count} trials` : '')}</div></div>`).join('')}</div>`;
}
function trialTable(m) {
  const a = m.raw?.trials || [];
  return `<p class="small muted">The warmup is excluded from medians. Prompt and response text are not published; their hashes are in the JSON archive.</p><div class="table-scroll"><table><thead><tr><th>Trial</th><th class="right">Input tokens</th><th class="right">Output tokens</th><th class="right">Output tok/s</th><th class="right">First token s</th><th class="right">Prompt tok/s</th><th class="right">Wall s</th></tr></thead><tbody>${a.map(t => `<tr><td>${t.phase === 'warmup' ? '<span class="muted">Warmup (excluded)</span>' : 'Trial ' + esc(t.trial)}</td><td class="right num">${fmt(t.input_tokens, 0)}</td><td class="right num">${fmt(t.output_tokens, 0)}</td><td class="right num">${fmt(t.decode_tps, 2)}</td><td class="right num">${fmt(t.ttft_s, 3)}</td><td class="right num">${fmt(t.prefill_tps, 0)}</td><td class="right num">${fmt(t.wall_s, 3)}</td></tr>`).join('')}</tbody></table></div>`;
}
function modelSpecs(m) {
  const raw = m.raw || {}, meta = raw.metadata || {}, cp = meta.checkpoint || {}, p = profileFor(m), server = meta.server || {}, srv = m.config?.server;
  if (srv) return specs([['Inference engine', `${m.engine} ${srv.tensorfold_version}`], ['Weight format', formatOf(m)], ['Quantization', m.quant], ['Total parameters', m.params], ['Active parameters', m.active || 'Dense (all)'],
    ['Checkpoint', m.config.checkpoint?.repo_id], ['Revision', m.config.checkpoint?.revision], ['Weight files on disk', val(m.diskGiB, 'GiB')], ['Weight size basis', m.weight_size_basis], ['Maximum context', fmtInt(srv.context_tokens) + ' tokens'],
    ['KV cache', srv.kv_dtype], ['Server streams', srv.parallel_slots], ['Precision', srv.precision], ['Speculative decoding', srv.speculative_decoding], ['Vision', srv.vision ? 'On' : 'Off']]);
  return specs([['Inference engine', m.engine + ' ' + (server.tensorfold_version || p.version || '')], ['Weight format', m.format || raw.format], ['Quantization', m.quant], ['Total parameters', m.params], ['Active parameters', m.active],
    ['Checkpoint', cp.repo_id || meta.inventory_audit?.parameters?.source || p.checkpoint], ['Revision or digest', cp.revision || meta.inventory_audit?.checkpoint_revision || m.manifest_digest || raw.digest], ['Weight files on disk', val(m.tag_disk_gib, 'GiB')],
    ['Weight size basis', m.weight_size_basis], ['Compatibility check', meta.compatibility?.status], ['Compatibility checked at', meta.compatibility?.checked_at], ['Accepted weight methods', meta.compatibility?.accepted_formats?.join(', ')],
    ['Accepted layer algorithms', meta.compatibility?.accepted_quant_algorithms?.join(', ')], ['Maximum context', (n => isNum(n) ? fmtInt(n) + ' tokens' : n)(server.context_tokens || p.maximum_context || p.requested_context)], ['KV cache', server.kv_dtype || p.kv_cache_dtype],
    ['Server slots', server.parallel_slots || p.server_parallel_slots || p.maximum_sequences], ['Benchmark concurrency', m.status === 'unavailable' ? null : server.request_concurrency || 1],
    ['MTP drafting', server.mtp_drafts || p.mtp_drafts ? `${server.mtp_drafts || p.mtp_drafts} drafts, confidence ${server.mtp_confidence || p.mtp_confidence}` : 'Not recorded or not configured'], ['Flash attention', p.flash_attention == null ? null : String(p.flash_attention)]]);
}
function resourceSpecs(m) {
  const srv = m.config?.server;
  if (srv) return specs([['Start-up memory estimate', val(srv.startup_estimate_gib, 'GiB', 2)], ['Engine load time', val(srv.engine_load_s, 's')], ['Ready after (launcher poll)', val(srv.ready_after_s, 's', 0)]]);
  const r = m.resources || {};
  return specs([['Loaded allocation', val(m.loaded_allocated_gib, 'GiB')], ['Loaded GPU allocation', val(m.loaded_gpu_allocated_gib, 'GiB')], ['Host peak unavailable', val(r.host_peak_unavailable_gib, 'GiB')], ['Peak GPU temperature', val(r.gpu_temperature_max_c, '°C', 0)],
    ['Mean GPU power', val(r.gpu_power_mean_w, 'W')], ['Peak GPU power', val(r.gpu_power_max_w, 'W')], ['Mean GPU utilization', val(r.gpu_util_mean_percent, '%')], ['Resource samples', r.sample_count], ['Engine load duration', val(m.load_s, 's', 3)],
    ['Start-up to ready', val(m.startup_to_ready_s || m.raw?.metadata?.result?.startup_to_ready_s, 's', 1)]]);
}
function rangeTable(r) {
  const rows = [['Output tok/s', 'decode_tps'], ...(r?.metrics?.decode_tps_server_log ? [['Output tok/s, server log', 'decode_tps_server_log']] : []), ['First token s', 'ttft_s'], ['Prompt tok/s', 'prefill_tps'], ['End-to-end tok/s', 'end_to_end_tps']];
  const note = r?.metrics?.decode_tps_server_log ? ' The first output row is the median the bench client recorded; the server-log row is each request\'s own rate, which TensorFold rounds slightly differently.' : '';
  return `<div class="table-scroll"><table><thead><tr><th>Metric</th><th class="right">Median</th><th class="right">Min</th><th class="right">Max</th><th class="right">Sample SD</th><th class="right">Variation %</th></tr></thead><tbody>${rows.map(([label, k]) => { const s = r?.metrics?.[k] || {}, d = k === 'ttft_s' ? 3 : 2; return `<tr><td>${label}</td><td class="right num">${fmt(s.median, d)}</td><td class="right num">${fmt(s.min, d)}</td><td class="right num">${fmt(s.max, d)}</td><td class="right num">${fmt(s.sample_sd, d)}</td><td class="right num">${fmt(s.cv_percent, 2)}</td></tr>`; }).join('')}</tbody></table></div><p class="small muted" style="margin-top:12px">Three short repetitions describe this sample. They do not establish a confidence interval or sustained thermal behaviour.${note}</p>`;
}
function protocolHTML(r, m) {
  const p = r?.protocol || {}, meta = m.raw?.metadata || {};
  return specs([['Workload', r?.workload || state.workload], ['Prompt family', p.prompt_family], ['Trial count', r?.trial_count], ['Output limit', p.output_limit], ['Sampling', typeof p.sampling === 'object' ? JSON.stringify(p.sampling) : p.sampling],
    ['Configured context', isNum(p.context_tokens) ? fmtInt(p.context_tokens) + ' tokens' : p.context_tokens], ['Temperature', p.temperature], ['Seed', p.seed], ['Thinking', p.thinking === false ? 'Requested off' : p.thinking], ['Concurrency', p.concurrency], ['Timing basis', p.timing_basis || m.decode_measurement],
    ['Engine version', r?.provenance?.engine_version], ['Source', r?.provenance?.source], ['Measured at', r?.provenance?.measured_at], ['Protocol match', state.workload === 'writing' ? meta.protocol_match : null],
    ['Notes', Array.isArray(p.notes) ? p.notes.join(' ') : p.notes]].filter(([, v]) => v != null && v !== ''));
}
function workloadTrialTable(r) {
  const a = [...(r.warmup ? [{...r.warmup, phase: 'warmup'}] : []), ...(r.trials || [])];
  const drafts = a.some(t => t.tensorfold?.drafted);
  return `<p class="small muted">Trials for the selected workload. A warmup, when present, is excluded from the median. Returned reasoning counts as output.</p><div class="table-scroll"><table><thead><tr><th>Trial</th><th class="right">Prompt tokens</th><th class="right">Output tokens</th><th class="right">Output tok/s</th><th class="right">First token s</th><th class="right">Prompt tok/s</th><th class="right">Wall s</th>${drafts ? '<th class="right">Drafts accepted</th>' : ''}</tr></thead><tbody>${a.map(t => `<tr><td>${t.phase === 'warmup' ? 'Warmup (excluded)' : 'Trial ' + esc(t.trial)}${t.note ? `<div class="model-sub">${esc(t.note)}</div>` : ''}</td><td class="right num">${fmt(t.prompt_tokens ?? t.input_tokens, 0)}</td><td class="right num">${fmt(t.output_tokens, 0)}</td><td class="right num">${fmt(t.decode_tps, 2)}</td><td class="right num">${fmt(t.ttft_s, 3)}</td><td class="right num">${fmt(t.prefill_tps, 0)}</td><td class="right num">${fmt(t.wall_s, 3)}</td>${drafts ? `<td class="right num">${t.tensorfold?.drafted ? `${fmtInt(t.tensorfold.accepted)} of ${fmtInt(t.tensorfold.drafted)}` : '—'}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
}
function workloadResources(r) {
  const a = (r.trials || []).map(t => t.resource_after).filter(Boolean);
  if (!a.length) return '';
  const values = k => a.map(x => x[k]).filter(Number.isFinite), maximum = k => values(k).length ? Math.max(...values(k)) : null, average = k => values(k).length ? values(k).reduce((s, x) => s + x, 0) / values(k).length : null, available = values('memory_available_kib');
  return `<details class="panel"><summary>Resource samples for this workload</summary><div>${specs([['Sample count', a.length], ['Maximum GPU temperature', val(maximum('gpu_temperature_c'), '°C', 0)], ['Mean sampled GPU power', val(average('gpu_power_w'), 'W')], ['Maximum sampled GPU power', val(maximum('gpu_power_w'), 'W')], ['Mean GPU utilization', val(average('gpu_utilization_percent'), '%')], ['Minimum available host memory', val(available.length ? Math.min(...available) / 1024 / 1024 : null, 'GiB')]])}<p class="small muted" style="margin-top:12px">Sampled right after each measured request. Host memory covers every process; board power is not wall power or energy.</p></div></details>`;
}
function startupObservationsHTML(m) {
  const observations = (WORK.startup_observations || []).filter(o => (o.model_id === m.id || o.model_name === m.model) && (!o.engine || o.engine === m.engine));
  if (!observations.length) return '';
  const known = new Set(['model_id', 'model_name', 'engine', 'server_startup_to_observed_ready_s', 'engine_weight_loading_s', 'engine_weight_allocation_gib', 'cold_warmup_native_load_s', 'notes', 'protocol', 'startup_memory_estimate_gib']);
  const measured = (v, u) => v == null ? 'Not measured' : val(v, u, 3);
  return `<details class="panel" id="suite-startup"><summary>Start-up and weight loading</summary><div><p class="small muted">Separate from generation speed. A missing value was not measured.</p>${observations.map((o, i) => `<h3 style="margin-top:14px">${o.protocol?.id === STUDY_PROTOCOL ? '11 October study' : observations.length > 1 ? 'Observation ' + (i + 1) : 'Workload suite'}</h3>${specs([['Server start-up to observed ready', measured(o.server_startup_to_observed_ready_s, 's')], ['Engine weight loading', measured(o.engine_weight_loading_s, 's')], ['Engine weight allocation', measured(o.engine_weight_allocation_gib, 'GiB')], ['Start-up memory estimate', o.startup_memory_estimate_gib == null ? undefined : val(o.startup_memory_estimate_gib, 'GiB', 2)], ['Cold warmup native load', measured(o.cold_warmup_native_load_s, 's')], ...Object.entries(o).filter(([k]) => !known.has(k)).map(([k, v]) => [cap(k.replaceAll('_', ' ')), v == null ? 'Not measured' : typeof v === 'object' ? JSON.stringify(v) : v])])}${o.notes ? `<p class="small muted" style="margin-top:12px">${esc(Array.isArray(o.notes) ? o.notes.join(' ') : o.notes)}</p>` : ''}`).join('')}</div></details>`;
}
function nativeTrialTimingHTML(r) {
  const trials = [...(r.warmup ? [{...r.warmup, phase: 'warmup'}] : []), ...(r.trials || [])].filter(t => t.native_timing?.duration_unit === 'ns');
  const definitions = [['total_duration', 'Total s', true], ['load_duration', 'Load s', true], ['prompt_eval_duration', 'Prompt eval s', true], ['eval_duration', 'Generation eval s', true], ['prompt_eval_count', 'Prompt tokens', false], ['eval_count', 'Generated tokens', false]];
  const fields = definitions.filter(([k]) => trials.some(t => isNum(t.native_timing[k])));
  if (!fields.length) return '';
  return `<details class="panel" id="native-trial-timings"><summary>Ollama native request timing</summary><div><p class="small muted">Engine durations converted from nanoseconds to seconds. Load duration belongs to each request and is separate from container start-up. The warmup is excluded from medians.</p><div class="table-scroll"><table><thead><tr><th>Trial</th>${fields.map(([, label]) => `<th class="right">${label}</th>`).join('')}</tr></thead><tbody>${trials.map(t => `<tr><td>${t.phase === 'warmup' ? 'Warmup (excluded)' : 'Trial ' + esc(t.trial)}</td>${fields.map(([k, , duration]) => { const v = t.native_timing[k]; return `<td class="right num">${isNum(v) ? fmt(duration ? v / 1e9 : v, duration ? 6 : 0) : '—'}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div></div></details>`;
}
function extrasHTML(m) {
  const conc = concurrencyFor(m), checks = checksFor(m), lc = longContextFor(m).filter(r => r.protocol?.id === STUDY_PROTOCOL);
  if (!conc.length && !checks.length && !lc.length) return '';
  return `<section class="section" aria-labelledby="extras-title"><h2 id="extras-title">Serving checks, 11 October</h2><p class="muted" style="max-width:66ch">From the <a href="#study/${esc(conc[0]?.study_id || checks[0]?.study_id || '')}">NVFP4 or MLX 4-bit study</a>, run on TensorFold ${esc((conc[0] && (WORK.studies || []).flatMap(s => s.configs || []).find(c => c.model_id === m.id)?.engine_version.split(' ')[0]) || '')}.</p>
    <div class="figures" style="margin-top:14px">${conc.map(c => `<div class="figure"><div class="figure-label">${c.streams} streams at once</div><div class="figure-value">${fmt(c.aggregate_tps, 1)}<small>tok/s total</small></div><div class="figure-note">${c.per_request_decode_tps ? 'Per stream ' + c.per_request_decode_tps.map(v => fmt(v, 1)).join(', ') : 'Per-stream rates not logged'}</div></div>`).join('')}${lc.map(r => `<div class="figure"><div class="figure-label">Prompt of ${fmtInt(r.prompt_tokens)} tokens</div><div class="figure-value">${fmtInt(r.prefill_tps)}<small>tok/s</small></div><div class="figure-note">Read in ${fmt(r.prefill_s, 1)} s</div></div>`).join('')}</div>
    ${checks.length ? `<ul class="findings" style="margin-top:18px">${checks.map(c => `<li>${esc(c.label)}${c.prompt_tokens ? ` (${fmtInt(c.prompt_tokens)} tokens)` : ''}: ${c.passed ? '<span class="check-ok">passed</span>' : '<span class="check-fail">failed</span>'}</li>`).join('')}</ul>` : ''}</section>`;
}
function renderDetail(id) {
  const m = modelById(id);
  if (!m) { content('<div class="empty"><h1 class="page-title">Setup not found</h1><p>This link may point to an older snapshot.</p><a class="button" href="#models">Browse setups</a></div>'); return; }
  if (m.study_id) {
    const study = studyById(m.study_id);
    content(`<a class="back" href="#models">Leaderboard</a>
      <div class="page-head"><div><p class="kicker">Measured ${esc(dayLabel(m.measuredOn))}</p><h1 class="detail-title">${esc(m.name)}</h1><p class="lede">${engineLabel(m)} · ${sizeLine(m)}</p></div>
      <button type="button" id="detail-select" class="quiet">${selected.has(m.id) ? 'Remove from comparison' : 'Add to comparison'}</button></div>
      <section class="section"><h2>Published study measurements</h2><p class="muted">${esc(m.study_note)}</p>
      ${studyMetrics(studySetupMetrics(m))}
      <a href="#study/${esc(study.id)}">${esc(study.title)}</a></section>`);
    $('#detail-select').onclick = () => toggleSelection(m.id, !selected.has(m.id));
    return;
  }
  const r = measurement(m), aliases = models.filter(a => groupKey(a) === groupKey(m)), attempt = latestAttempt(m);
  let warning = '';
  if (m.status === 'incomplete') warning = `This entry is incomplete. ${esc(m.raw?.error || 'No successful generation measurement was published.')}`;
  else if (!r && m.kind === 'generation') warning = attempt?.status === 'error' || attempt?.status === 'unavailable' ? 'The workload test could not produce a valid result. ' + esc(attempt.error || (attempt.protocol?.notes || []).join(' ')) : m.status === 'unavailable' ? esc(m.raw?.error || 'No supported runtime measurement is available.') : `${cap(state.workload)} has not been measured for this setup. Pick another workload.`;
  const matrix = m.kind === 'generation' ? `<div class="matrix">${WORKLOADS.map(w => { const x = measurement(m, w), v = x?.metrics?.decode_tps?.median; return `<div class="${w === state.workload ? 'active-workload' : ''}"><div class="figure-label">${cap(w)}</div><div class="figure-value">${v == null ? '<span class="cell-empty">' + (latestAttempt(m, w)?.status === 'unavailable' || latestAttempt(m, w)?.status === 'error' || m.status !== 'ok' ? 'Unavailable' : 'Not measured') + '</span>' : fmt(v, 1) + '<small>tok/s</small>'}</div><div class="figure-note">${x ? sourceLabel(x, w) + (x.metrics?.ttft_s?.median != null ? `, first token ${fmt(x.metrics.ttft_s.median, 2)} s` : '') : ''}</div></div>`; }).join('')}</div>` : '';
  content(`<a class="back" href="#models?workload=${state.workload}">Leaderboard</a>
  <div class="page-head" style="padding-top:18px"><div><h1 class="detail-title">${esc(m.name)}</h1><p class="lede">${engineLabel(m)} &nbsp;${sizeLine(m)} ${statusTag(m)}</p></div><div class="actions"><button class="quiet" type="button" id="detail-select">${selected.has(m.id) ? 'Remove from comparison' : 'Add to comparison'}</button><button class="quiet" type="button" id="share">Copy link</button></div></div>
  ${matrix}
  ${m.kind === 'generation' ? `<div class="workload-switch"><span class="muted">Details for</span>${workloadSegments('detail-workload', false)}</div>` : ''}
  ${warning ? `<div class="notice warning">${warning}</div>` : ''}
  ${r || m.kind === 'embedding' ? figuresHTML(m, r) : ''}
  ${extrasHTML(m)}
  <div class="two-col"><section><h2>Weights and server</h2>${modelSpecs(m)}${m.raw?.metadata?.parameters_note ? `<p class="small muted" style="margin-top:12px">${esc(m.raw.metadata.parameters_note)}</p>` : ''}${aliases.length > 1 ? `<details class="panel" style="margin-top:16px"><summary>Tags sharing these weights (${aliases.length})</summary><div class="small">${aliases.map(a => `<a href="${modelURL(a)}">${esc(a.model)}</a>`).join('<br>')}<p class="muted" style="margin-top:12px">Same engine and recorded checkpoint or manifest digest. Each tag keeps its own trials.</p></div></details>` : ''}</section>
  <section><h2>${m.config ? 'Start-up' : 'Writing baseline resources'}</h2>${resourceSpecs(m)}<p class="small muted" style="margin-top:12px">${m.config ? 'TensorFold reports its own load time and start-up memory estimate; the first start after an install also builds CUDA extensions.' : esc(m.resources?.note || m.raw?.metadata?.resources_note || 'Host memory includes the OS and background services. Resource samples are observations, not isolated model memory or energy.')}</p></section></div>
  <div class="panels">
    ${startupObservationsHTML(m)}
    ${r ? `<details class="panel" open><summary>Statistics and range</summary><div>${rangeTable(r)}</div></details><details class="panel"><summary>Protocol for this measurement</summary><div>${protocolHTML(r, m)}</div></details>` : ''}
    ${r && measurements(m).length > 1 ? `<details class="panel"><summary>Every archived ${state.workload} measurement (${measurements(m).length})</summary><div>${measurements(m).map(a => `<h3 style="margin-top:14px">${esc(sourceLabel(a, state.workload))}${a === r ? ' (shown above)' : ''}: ${fmt(a.metrics?.decode_tps?.median)} tok/s</h3>${protocolHTML(a, m)}`).join('')}</div></details>` : ''}
    ${r && state.workload !== 'writing' && r.trials?.length ? `<details class="panel"><summary>Trials for this workload</summary><div>${workloadTrialTable(r)}</div></details>${workloadResources(r)}${nativeTrialTimingHTML(r)}` : ''}
    ${state.workload === 'writing' && m.raw?.trials?.length ? `<details class="panel"><summary>Individual trials and warmup</summary><div>${trialTable(m)}</div></details>` : ''}
  </div>
  <p class="small muted" style="margin-top:24px">Speed does not measure answer quality. <a href="#method">Protocol and limits</a>. <a href="data.json" download>Archive JSON</a>.</p>`);
  $('#detail-select').onclick = () => toggleSelection(m.id, !selected.has(m.id));
  $('#share').onclick = async () => { try { await navigator.clipboard.writeText(location.href); notify('Link copied'); } catch { notify('Copy the address from your browser bar'); } };
  bindWorkloadButtons();
}

// ---------------------------------------------------------------- views: compare
function toggleSelection(id, on) {
  if (on && !selected.has(id) && selected.size >= 8) { notify('Compare up to eight setups at once'); if ($('#results')) renderResults(); return; }
  on ? selected.add(id) : selected.delete(id);
  updateInPlace();
}
function updateTray() {
  const compare = currentPath() === 'compare';
  $('#tray').hidden = !selected.size || compare;
  $('#tray-count').textContent = `${selected.size} selected`;
  $('#compare-link').href = `#compare?workload=${state.workload}&models=${[...selected].join(',')}`;
  const count = $('#selected-count');
  if (count) count.textContent = '(' + selected.size + ')';
  const nav = $('#nav-count');
  nav.hidden = !selected.size;
  nav.textContent = selected.size;
}
function studySetupMetrics(m) {
  const headline = studyById(m.study_id)?.headline || [];
  return m.headline_indices.map(i => headline[i]).filter(Boolean).map(({label, value, unit}) => [label, [value, unit].filter(Boolean).join(' ')]);
}
function renderCompare() {
  const a = [...selected].map(modelById).filter(Boolean), ws = WORKLOADS;
  const studied = a.filter(m => m.study_id);
  const rows = [['Engine', m => m.engine], ['Format', formatOf], ['Quantization', m => m.quant], ['Total parameters', m => m.params], ['Active parameters', m => m.active || (m.dense ? 'Dense (all)' : 'Not recorded')], ['Weights on disk', m => val(m.diskGiB, 'GiB')],
    ['Four streams at once', m => { const c = concurrencyFor(m)[0]; return c ? `${fmt(c.aggregate_tps, 1)} tok/s total` : 'Not measured'; }],
    ['Loaded allocation', m => val(m.loaded_allocated_gib, 'GiB')], ['Host peak unavailable', m => val(m.resources?.host_peak_unavailable_gib, 'GiB')], ['GPU temperature max', m => val(m.resources?.gpu_temperature_max_c, '°C', 0)], ['GPU power mean', m => val(m.resources?.gpu_power_mean_w, 'W')],
    ['Load duration', m => m.config ? val(m.config.server.engine_load_s, 's') : val(m.load_s, 's', 3)], [`${cap(state.workload)} timing basis`, m => measurement(m)?.protocol?.timing_basis || m.decode_measurement], [`${cap(state.workload)} protocol`, m => measurement(m)?.protocol?.id || 'Not measured']];
  content(`<div class="page-head"><div><h1 class="page-title">Side by side.</h1><p class="lede">Up to eight setups, every workload, then the storage and runtime facts behind the numbers. Each measurement keeps its own protocol.</p></div><div class="actions"><a class="button" href="#models">Choose setups</a>${a.length ? '<button class="quiet" type="button" id="clear-compare">Clear comparison</button>' : ''}</div></div>
  ${a.length ? `${studied.length ? `<section class="study-comparison" aria-label="Published study measurements">${studied.map(m => `<article class="study-play"><h2>${esc(m.name)}</h2><p class="small muted">${esc(m.study_note)}</p>${studyMetrics(studySetupMetrics(m))}<a href="#study/${esc(m.study_id)}">Study results and protocol</a></article>`).join('')}</section>` : ''}
  <div class="field" style="margin-bottom:14px"><span>Show</span><select id="metric-choice" style="max-width:260px">${metricKeys.map(k => `<option value="${k}" ${state.metric === k ? 'selected' : ''}>${METRICS[k].label} (${METRICS[k].unit})</option>`).join('')}</select></div>
  <div class="table-scroll" id="compare-table-wrap"><table class="compare-table"><thead><tr><th>Measure</th>${a.map(m => `<th><a class="model-name" href="${modelURL(m)}">${esc(m.name)}</a><div><button class="linklike remove" type="button" data-remove="${esc(m.id)}">Remove</button></div></th>`).join('')}</tr></thead><tbody>
    ${ws.map(w => `<tr data-row="workload-${w}"><td>${cap(w)}<div class="model-sub">${METRICS[state.metric].label}, ${METRICS[state.metric].unit}</div></td>${a.map(m => `<td class="num workload-cell">${cellMetric(m, w, Math.max(1, ...a.map(x => metricOf(x, w) || 0)))}</td>`).join('')}</tr>`).join('')}
    ${rows.map(([l, f]) => `<tr data-row="spec-${esc(l)}"><td>${esc(l)}</td>${a.map(m => `<td>${esc(f(m) || 'Not recorded')}</td>`).join('')}</tr>`).join('')}
  </tbody></table></div><p class="small muted" style="margin-top:14px">Resource rows describe the writing baseline. Load and start-up use different timing windows; open a setup for details.</p>`
  : '<div class="empty"><h2>Pick setups to compare</h2><p>Tick up to eight setups in the leaderboard, or use "Add to comparison" on any setup page.</p><a class="button primary" href="#models">Open the leaderboard</a></div>'}`);
  const clear = $('#clear-compare');
  if (clear) clear.onclick = () => { selected.clear(); updateInPlace(); };
  const metric = $('#metric-choice');
  if (metric) metric.onchange = e => { state.metric = e.target.value; updateInPlace(); };
  $$('[data-remove]').forEach(b => b.onclick = () => { selected.delete(b.dataset.remove); updateInPlace(); });
}

// ---------------------------------------------------------------- views: method
function renderMethod() {
  const p = SUM.protocol || {}, study = (WORK.profiles || []).find(x => x.id === STUDY_PROTOCOL);
  const block = (title, body) => `<section class="method-block"><h2>${title}</h2><div class="prose">${body}</div></section>`;
  const hwNames = {hardware: ['System'], os_visible_memory_gib: ['Memory visible to the OS', 'GiB'], driver: ['NVIDIA driver'], cuda_driver_reported: ['CUDA version reported by the driver'], ollama_version: ['Ollama'], vllm_version: ['vLLM'], tensorfold_version: ['TensorFold for the writing baseline']};
  const hwRows = Object.entries(SUM.hardware || {}).map(([k, v]) => { const [label, unit] = hwNames[k] || [cap(k.replaceAll('_', ' '))]; return [label, unit ? `${v} ${unit}` : v]; });
  content(`<div class="page-head"><div><h1 class="page-title">How the numbers are made.</h1><p class="lede">A reproducible speed snapshot with its limits in plain view: model identities, timing statistics, warmups and resource observations.</p></div><div class="actions"><a class="button" href="data.json" download>Archive JSON</a><a class="button" href="summary.json" download>Summary JSON</a><a class="button" href="workloads.json" download>Workloads JSON</a></div></div>
  <div class="method-grid">${block('Hardware', specs(hwRows.concat([['TensorFold for the 11 October study', '0.6.6 (python-0.6 line); the live Flash Next server runs 0.3.6.3'], ['Runtime changes since these baselines', 'Ollama 0.40.4 from 30 October; the 29 October field study ran on vLLM 0.30.0. Earlier results keep the versions they were measured on.'], ['Memory bandwidth', '273 GB/s (NVIDIA specification), used for the speed-map ceiling']])))}
  ${block('Writing baseline', `<p>One warmup capped at ${esc(p.warmup_output_limit)} output tokens, then ${esc(p.measured_trials)} measured trials capped at ${esc(p.measured_output_limit)} tokens. The displayed number is the median of the measured trials.</p>${specs([['Temperature', p.temperature], ['Thinking', p.thinking === false ? 'Requested off' : p.thinking], ['Concurrency', p.concurrency], ['Seed', p.seed], ['Default requested context', p.context_tokens], ['Sample limits', p.sample_limits], ['Prompt caching', p.prompt_cache], ['Token counting', p.generated_tokens]])}`)}
  ${block('Engine timing', `${Object.entries(p.decode_basis || {}).map(([engine, basis]) => `<p><strong>${esc(engine)}.</strong> ${esc(basis)}</p>`).join('')}<p>${esc(p.configuration_caveat)}</p><details class="panel"><summary>Complete engine profiles</summary><div>${Object.entries(p.engine_profiles || {}).map(([name, profile]) => `<h3 style="margin-top:14px">${esc(cap(name.replaceAll('_', ' ')))}</h3>${specs(Object.entries(profile).map(([k, v]) => [cap(k.replaceAll('_', ' ')), typeof v === 'object' ? JSON.stringify(v) : v]))}`).join('')}</div></details>`)}
  ${block('Coding and chat', `<p>Dedicated workload results are stored apart from the writing baseline. Each records its model, engine, workload, metrics, protocol and source, and keeps its own prompts and sampling.</p><p>The 30 September suite used a 16-token warmup, then three measured requests capped at 256 tokens, temperature 0, thinking requested off and one request at a time. Tag names such as “coder” identify an installed tag, not a coding measurement.</p>${(WORK.profiles || []).filter(x => x.id !== STUDY_PROTOCOL).map(x => `<h3>${esc(x.label)}</h3><p>${esc(x.description)}</p>`).join('')}`)}
  ${study ? block('11 October study', `<p>${esc(study.description)}</p><p>Decode medians come from the bench client; per-request rates, first-token times and accepted drafts come from each server's log. Prompt text is published only as SHA-256 hashes. <a href="#study/nvfp4-vs-mlx-20261011">Read the study</a>.</p>`) : ''}
  ${block('Load and resources', `<p>Start-up observations separate server start-up to readiness, engine weight loading, weight allocation and the native load in a cold warmup request. A missing value was not measured. Ollama native timing is shown separately, converted from nanoseconds.</p><p>${esc(p.warmup_basis)}</p><p>${esc(p.load_caveat)}</p><p>Loaded allocation and host peak memory have different scopes. Host values include the OS and background services. GPU power is sampled, not full-run energy.</p>`)}
  ${block('Limits', `<p>${esc(p.scope)}</p><p>Tokenizers count text differently. A small fast model is not automatically a better coding model, and the leaderboard order is not a quality ranking. Engine timing formulas are not interchangeable.</p><p>Matching digests are grouped within an engine for browsing; Ollama digests identify manifests, so tags with different manifests stay separate even when they share a weight blob. Every alias keeps its own trials.</p>`)}
  ${block('Data', `<p>A static GitHub Pages snapshot. Reload fetches the published files again; it never starts a benchmark or contacts the Spark. Prompt and answer text are left out of the public archive.</p><p><a href="BENCHMARK.md">Benchmark protocol</a>, <a href="WORKLOADS.md">workload schema</a>, <a href="all-models-side-by-side.csv" download>all models CSV</a>, <a href="controlled-workload-trials.csv" download>trial timings CSV</a>, <a href="workload-startup-observations.csv" download>start-up CSV</a>, <a href="quant-study-20261011.csv" download>11 October study CSV</a>, <a href="https://github.com/LexiLominite/sparkbench">repository history</a>.</p>`)}</div>`);
}

// ---------------------------------------------------------------- routing
function decodeId(id) { try { return decodeURIComponent(id); } catch { return id; } }
function route() {
  const hash = location.hash.slice(1) || 'models', [path, search = ''] = hash.split('?'), params = new URLSearchParams(search);
  if (WORKLOADS.includes(params.get('workload'))) state.workload = params.get('workload');
  if (path === 'models') {
    if (['all', 'single'].includes(params.get('view'))) state.view = params.get('view');
    if (['all', 'selected'].includes(params.get('scope'))) state.scope = params.get('scope');
  }
  if (path === 'compare' && params.has('models')) selected = new Set([...new Set((params.get('models') || '').split(',').filter(id => models.some(m => m.id === id)))].slice(0, 8));
  return path;
}
const TITLES = {compare: 'Compare', context: 'Long prompts', method: 'Method', map: 'Speed map', studies: 'Studies'};
function render(inPlace = false) {
  StudyRace.stop();
  const path = inPlace ? currentPath() : route();
  CHARTS = {};
  const section = path.startsWith('model/') ? 'models' : path.startsWith('study/') ? 'studies' : path;
  $$('[data-nav]').forEach(a => { if (a.dataset.nav === section) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if (path.startsWith('model/')) renderDetail(decodeId(path.slice(6)));
  else if (path.startsWith('study/')) renderStudy(decodeId(path.slice(6)));
  else if (path === 'compare') renderCompare();
  else if (path === 'context') renderContext();
  else if (path === 'map') renderMap();
  else if (path === 'studies') renderStudies();
  else if (path === 'method') renderMethod();
  else renderLeaderboard();
  const title = path.startsWith('model/') ? modelById(decodeId(path.slice(6)))?.name || 'Setup' : path.startsWith('study/') ? studyById(decodeId(path.slice(6)))?.title || 'Study' : TITLES[path];
  document.title = title ? `${title}, SparkBench` : 'SparkBench: model speed on a DGX Spark';
  updateTray();
  Race.sync();
  drawCharts();
}

// ---------------------------------------------------------------- export and load
function csvEscape(v) { return '"' + String(v ?? '').replaceAll('"', '""') + '"'; }
function exportCSV() {
  const header = ['model', 'engine', 'workload', 'quantization', 'format', 'total_parameters_B', 'active_parameters_B', 'weight_disk_GiB', 'model_status', 'workload_status', 'workload_note', 'trial_count', 'output_tps_median', 'ttft_s_median', 'prefill_tps_median', 'end_to_end_tps_median', 'timing_basis', 'protocol_id', 'source'];
  const rows = filterModels().flatMap(m => visibleWorkloads().map(w => {
    const r = measurement(m, w), attempt = latestAttempt(m, w), status = r ? 'ok' : attempt?.status || (m.status === 'unavailable' ? 'unavailable' : 'unmeasured');
    return [m.model, m.engine, w, m.quant, formatOf(m), m.totalB, m.activeB, m.diskGiB, m.status, status, r ? '' : attempt?.error || '', r?.trial_count, ...metricKeys.map(k => r?.metrics?.[k]?.median), r ? (r.protocol?.timing_basis || m.decode_measurement) : '', r?.protocol?.id, r?.provenance?.source];
  }));
  const blob = new Blob([[header, ...rows].map(a => a.map(csvEscape).join(',')).join('\r\n')], {type: 'text/csv;charset=utf-8'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `sparkbench-${state.view === 'all' ? 'all-workloads' : state.workload}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  notify('CSV exported for the visible setups');
}
async function load(reload = false) {
  try {
    const suffix = reload ? '?refresh=' + Date.now() : '';
    const responses = await Promise.all(['data.json', 'summary.json', 'workloads.json'].map(f => fetch(f + suffix, {cache: reload ? 'reload' : 'default'})));
    if (!responses[0].ok || !responses[1].ok) throw new Error('The published data files could not be loaded.');
    [DATA, SUM] = await Promise.all(responses.slice(0, 2).map(r => r.json()));
    WORK = responses[2].ok ? await responses[2].json() : {results: [], long_context: [], profiles: []};
    buildModels();
    restorePreferences();
    selected = new Set([...selected].filter(id => models.some(m => m.id === id)));
    applyTheme();
    const updated = WORK.updated_utc || DATA.archive_updated_utc;
    $('#header-meta').textContent = updated ? 'Updated ' + dayLabel(updated, {day: 'numeric', month: 'short', year: 'numeric'}) : 'Published snapshot';
    const measuredCount = models.filter(m => m.status === 'ok').length;
    $('#footer-meta').textContent = `${models.length} model and engine setups archived, ${measuredCount} with measurements, all on one NVIDIA DGX Spark. Speed does not measure answer quality.`;
    render();
    if (reload) notify('Published measurements reloaded');
  } catch (e) {
    content(`<div class="error"><h1 class="page-title">The measurements did not load.</h1><p class="muted">${esc(e.message)} Check your connection and try again.</p><button class="quiet" type="button" id="retry">Try again</button> <a href="https://github.com/LexiLominite/sparkbench">Open the source archive</a></div>`);
    $('#retry').onclick = () => load(true);
  }
}
$('#clear-selection').onclick = () => { selected.clear(); updateInPlace(); };
$('.skip').onclick = e => { e.preventDefault(); $('#content').focus(); };
$('.site-nav').addEventListener('focusin', e => e.target.scrollIntoView({block: 'nearest', inline: 'nearest'}));
// Charts are drawn for their slot's width, so redraw them when a slot changes size.
let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (DATA) drawCharts(); }, 120); });
$('#theme-toggle').onclick = () => { state.theme = state.theme === 'light' ? 'dark' : 'light'; applyTheme(); persistPreferences(); };
document.addEventListener('visibilitychange', () => { if (document.hidden) Race.pause(); else if (Race.visible && Race.lanes.length && !Race.finished()) Race.loop(); });
window.addEventListener('hashchange', () => { if (DATA) { openPanels.clear(); hideTip(); render(); persistPreferences(); window.scrollTo({top: 0, behavior: 'instant'}); } });
load();
