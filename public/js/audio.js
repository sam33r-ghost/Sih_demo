// Voice capture -> 16 kHz mono WAV (accepted by every speech model).
import { blobToBase64, apiFetch } from './core.js';

export class VoiceRecorder {
  constructor({ onLevel, maxSeconds = 90, onAutoStop } = {}) {
    this.onLevel = onLevel;
    this.maxSeconds = maxSeconds;
    this.onAutoStop = onAutoStop;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.chunks = [];
    this.recorder = new MediaRecorder(this.stream);
    this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.recorder.start(250);
    this.startedAt = Date.now();

    this.ctx = new AudioContext();
    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = 512;
    this.ctx.createMediaStreamSource(this.stream).connect(analyser);
    const buf = new Uint8Array(analyser.fftSize);
    const tick = () => {
      if (!this.recorder || this.recorder.state !== 'recording') return;
      analyser.getByteTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      this.onLevel?.(Math.min(1, peak / 64), (Date.now() - this.startedAt) / 1000);
      if ((Date.now() - this.startedAt) / 1000 >= this.maxSeconds) this.onAutoStop?.();
      else requestAnimationFrame(tick);
    };
    tick();
  }

  /** Stops and returns { base64, mime, seconds } of a WAV file. */
  async stop() {
    const rec = this.recorder;
    if (!rec) return null;
    await new Promise((r) => { rec.onstop = r; rec.stop(); });
    this.stream.getTracks().forEach((t) => t.stop());
    this.ctx.close();
    this.recorder = null;
    const blob = new Blob(this.chunks, { type: rec.mimeType || 'audio/webm' });
    const { wav, speechSeconds } = await toWav16k(blob);
    return { base64: await blobToBase64(wav), mime: 'audio/wav', seconds: (Date.now() - this.startedAt) / 1000, speechSeconds };
  }

  cancel() {
    try { this.recorder?.stop(); } catch { /* already stopped */ }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close();
    this.recorder = null;
  }
}

async function toWav16k(blob) {
  const rate = 16000;
  const ctx = new AudioContext();
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  ctx.close();
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const speechSeconds = speechDuration(pcm, rate);

  const view = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const str = (o, s) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); view.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return { wav: new Blob([view], { type: 'audio/wav' }), speechSeconds };
}

/**
 * Seconds of probable speech in the clip: 20 ms frames clearly louder than the background. Lets the kiosk refuse
 * a silent or noise-only recording instead of sending it to the AI, which can otherwise invent a complaint.
 */
export function speechDuration(pcm, rate) {
  const size = Math.round(rate * 0.02);
  const rms = [];
  for (let i = 0; i + size <= pcm.length; i += size) {
    let sum = 0;
    for (let j = i; j < i + size; j++) sum += pcm[j] * pcm[j];
    rms.push(Math.sqrt(sum / size));
  }
  if (!rms.length) return 0;
  const floor = [...rms].sort((a, b) => a - b)[Math.floor(rms.length * 0.2)]; // quietest 20 %: room noise
  const threshold = Math.max(0.015, floor * 3);
  return rms.filter((r) => r > threshold).length * 0.02;
}

// ---- Text-to-speech: natural voices for every Indian language, browser voice fallback ----
const ttsCache = new Map(); // text -> object URL of the WAV
let speakSeq = 0;
let current = null;

async function ttsUrl(text) {
  if (ttsCache.has(text)) return ttsCache.get(text);
  const res = await apiFetch('/api/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
  if (!res.ok) throw new Error('tts unavailable');
  const url = URL.createObjectURL(await res.blob());
  ttsCache.set(text, url);
  return url;
}

/** Warm the cache so the next screen's prompt plays instantly. */
export const prefetchSpeech = (text) => text && ttsUrl(text).catch(() => {});

export function stopSpeaking() {
  speakSeq++;
  current?.pause();
  current = null;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}

/** Read text aloud in the patient's language. Resolves true if something was played. */
export async function speak(text, bcp) {
  if (!text) return false;
  stopSpeaking();
  const mine = speakSeq;
  try {
    const url = await ttsUrl(text);
    if (mine !== speakSeq) return false; // user moved on while audio was generating
    current = new Audio(url);
    await current.play();
    return true;
  } catch {
    return mine === speakSeq && browserSpeak(text, bcp);
  }
}

function browserSpeak(text, bcp) {
  if (!('speechSynthesis' in window)) return false;
  const voice = speechSynthesis.getVoices().find((v) => v.lang?.toLowerCase().startsWith(bcp.slice(0, 2)));
  if (!voice && !bcp.startsWith('en')) return false;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = bcp;
  if (voice) u.voice = voice;
  u.rate = 0.95;
  speechSynthesis.speak(u);
  return true;
}
