// Shared runtime: config, Supabase client, Gemini proxy, small DOM helpers.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm';

const ACCESS_KEY = 'nidan_access_code';
const readCode = () => { try { return localStorage.getItem(ACCESS_KEY) || ''; } catch { return ''; } };

/**
 * fetch() for our own API. Public deployments can set SITE_PASSWORD; the server then answers 401
 * until the browser sends the code, which we ask for once and remember on this device.
 */
export async function apiFetch(url, opts = {}) {
  const code = readCode();
  const headers = { ...(opts.headers || {}), ...(code ? { 'x-nidan-key': code } : {}) };
  const res = await fetch(url, { ...opts, headers });
  if (res.status !== 401) return res;
  const entered = prompt('Access code for this Nidan demo:');
  if (!entered) return res;
  try { localStorage.setItem(ACCESS_KEY, entered.trim()); } catch { /* storage blocked */ }
  return fetch(url, { ...opts, headers: { ...(opts.headers || {}), 'x-nidan-key': entered.trim() } });
}

let configPromise;
export function getConfig() {
  configPromise ??= apiFetch('/api/config').then((r) => r.json());
  return configPromise;
}

let client;
export async function db() {
  if (client) return client;
  const cfg = await getConfig();
  if (cfg.supabaseError) throw new Error(`${cfg.supabaseError} Update .env and restart the server.`);
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) {
    throw new Error('Supabase is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY in .env and restart the server.');
  }
  client = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: false } });
  return client;
}

/** Throw on Supabase errors so callers can use plain try/catch. */
export function must({ data, error }) {
  if (!error) return data;
  const outdated = /schema cache|does not exist|column .* not found/i.test(error.message);
  throw new Error(outdated
    ? `Database needs updating — run supabase/schema.sql in the Supabase SQL editor. (${error.message})`
    : error.message);
}

/**
 * Call Gemini through the local proxy.
 * parts: [{text}, {inline_data: {mime_type, data}}]; schema: OpenAPI-subset response schema.
 */
export async function gemini({ system, parts, schema, temperature, fast = false }) {
  const res = await apiFetch('/api/gemini', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ system, parts, schema, temperature, fast }),
  });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(data.error || `Gemini request failed (${res.status})`);
  return schema ? data.json : data.text;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function toast(msg, kind = 'info', ms = 4000) {
  let wrap = $('#toasts');
  if (!wrap) document.body.append((wrap = h('div', { id: 'toasts' })));
  const t = h('div', { class: `toast toast-${kind}` }, msg);
  wrap.append(t);
  setTimeout(() => t.remove(), ms);
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

/** Downscale an image file to a JPEG no larger than maxSide px (keeps OCR payloads small). */
export async function shrinkImage(file, maxSide = 1600) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = Object.assign(document.createElement('canvas'), {
    width: Math.round(bmp.width * scale),
    height: Math.round(bmp.height * scale),
  });
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
  // ~15 KB thumbnail for the health-record vault (only saved if the patient consents)
  const ts = Math.min(1, 320 / Math.max(bmp.width, bmp.height));
  const thumb = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * ts), height: Math.round(bmp.height * ts) });
  thumb.getContext('2d').drawImage(bmp, 0, 0, thumb.width, thumb.height);
  return {
    base64: await blobToBase64(blob), mime: 'image/jpeg',
    preview: canvas.toDataURL('image/jpeg', 0.5), thumb: thumb.toDataURL('image/jpeg', 0.6),
  };
}

/** YYYY-MM-DD or null — Gemini writes "Not legible" when it can't read a date. */
export const isoDateOrNull = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(s ?? '') && !Number.isNaN(Date.parse(s)) ? s : null);

/** Accessibility preferences shared by the kiosk and the patient dashboard. */
export function initA11y({ onChange } = {}) {
  let prefs = { guide: false, large: false, contrast: false };
  try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem('nidan_a11y') || '{}') }; } catch { /* storage blocked */ }
  const apply = () => {
    document.body.classList.toggle('large-text', prefs.large);
    document.body.classList.toggle('high-contrast', prefs.contrast);
    for (const k of Object.keys(prefs)) {
      const b = document.querySelector(`[data-a11y="${k}"]`);
      if (b) { b.classList.toggle('on', prefs[k]); b.setAttribute('aria-pressed', String(prefs[k])); }
    }
  };
  document.querySelectorAll('[data-a11y]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.a11y;
    prefs[k] = !prefs[k];
    try { localStorage.setItem('nidan_a11y', JSON.stringify(prefs)); } catch { /* ignore */ }
    apply();
    onChange?.(k, prefs[k]);
  }));
  apply();
  return prefs;
}

export function timeAgo(iso) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export const tokenLabel = (n) => `A-${String(n % 1000).padStart(3, '0')}`;

export const LANGUAGES = [
  { code: 'en', name: 'English', native: 'English', bcp: 'en-IN' },
  { code: 'hi', name: 'Hindi', native: 'हिन्दी', bcp: 'hi-IN' },
  { code: 'bn', name: 'Bengali', native: 'বাংলা', bcp: 'bn-IN' },
  { code: 'mr', name: 'Marathi', native: 'मराठी', bcp: 'mr-IN' },
  { code: 'te', name: 'Telugu', native: 'తెలుగు', bcp: 'te-IN' },
  { code: 'ta', name: 'Tamil', native: 'தமிழ்', bcp: 'ta-IN' },
  { code: 'gu', name: 'Gujarati', native: 'ગુજરાતી', bcp: 'gu-IN' },
  { code: 'kn', name: 'Kannada', native: 'ಕನ್ನಡ', bcp: 'kn-IN' },
  { code: 'ml', name: 'Malayalam', native: 'മലയാളം', bcp: 'ml-IN' },
  { code: 'pa', name: 'Punjabi', native: 'ਪੰਜਾਬੀ', bcp: 'pa-IN' },
  { code: 'or', name: 'Odia', native: 'ଓଡ଼ିଆ', bcp: 'or-IN' },
];
export const langName = (code) => LANGUAGES.find((l) => l.code === code)?.name ?? 'English';
