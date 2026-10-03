// Face scan with liveness check, used by the Aadhaar face authentication (UIDAI FaceRD) demo.
// A 128-d face descriptor is computed on-device; matching happens in the database (match_face RPC).
import * as faceapi from 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/dist/face-api.esm.js';

const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/';
export const MATCH_THRESHOLD = 0.5; // euclidean distance; face-api's usual cut-off is 0.6, stricter here

let modelsReady;
export function loadFaceModels() {
  modelsReady ??= (async () => {
    await faceapi.tf.ready();
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
    ]);
  })();
  return modelsReady;
}

/**
 * Aadhaar face authentication needs the UIDAI FaceRD app plus a licensed AUA/KUA
 * connection. A browser demo has neither, so this probe always reports unavailable
 * and the caller falls back to Nidan Face ID.
 */
export async function probeAadhaarFaceRD() {
  await new Promise((r) => setTimeout(r, 1400));
  return { available: false, reason: 'UIDAI FaceRD service not found on this device' };
}

const detectorOpts = () => new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function eyeAspectRatio(pts) {
  // pts: 6 eye landmarks p1..p6
  return (dist(pts[1], pts[5]) + dist(pts[2], pts[4])) / (2 * dist(pts[0], pts[3]));
}

/** Nose offset from the eye midpoint, normalised by eye distance: ~0 facing camera, +/- when turning. */
function yaw(landmarks) {
  const le = landmarks.getLeftEye(), re = landmarks.getRightEye(), nose = landmarks.getNose();
  const lc = { x: le.reduce((s, p) => s + p.x, 0) / 6, y: 0 };
  const rc = { x: re.reduce((s, p) => s + p.x, 0) / 6, y: 0 };
  return (nose[3].x - (lc.x + rc.x) / 2) / Math.abs(rc.x - lc.x);
}

export class FaceScanner {
  constructor(video, overlay) {
    this.video = video;
    this.overlay = overlay;
    this.stream = null;
    this.stopped = false;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
    this.video.srcObject = this.stream;
    await this.video.play();
  }

  stop() {
    this.stopped = true;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }

  draw(det) {
    const c = this.overlay;
    const { videoWidth: w, videoHeight: hgt } = this.video;
    if (!w) return;
    c.width = w;
    c.height = hgt;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, w, hgt);
    if (!det) return;
    const b = det.detection.box;
    ctx.strokeStyle = '#2dd4bf';
    ctx.lineWidth = 3;
    ctx.strokeRect(b.x, b.y, b.width, b.height);
    ctx.fillStyle = 'rgba(45,212,191,.9)';
    for (const p of det.landmarks.positions) ctx.fillRect(p.x - 1, p.y - 1, 2, 2);
  }

  async detect() {
    const det = await faceapi
      .detectSingleFace(this.video, detectorOpts())
      .withFaceLandmarks()
      .withFaceDescriptor();
    this.draw(det);
    return det;
  }

  /**
   * Liveness (blink OR head turn), then average several descriptors.
   * onStatus(key) receives: 'no_face' | 'liveness' | 'capturing' | 'done'.
   */
  async scan(onStatus, { timeoutMs = 30000, samples = 5 } = {}) {
    await loadFaceModels();
    const started = performance.now();
    let baselineEar = 0, closedSeen = false, yaw0 = null, live = false;
    const descriptors = [];

    while (!this.stopped) {
      if (performance.now() - started > timeoutMs) throw new Error('Face scan timed out. Please try again in better light.');
      const det = await this.detect();
      if (!det) {
        onStatus('no_face');
        await new Promise((r) => setTimeout(r, 120));
        continue;
      }

      if (!live) {
        onStatus('liveness');
        const lm = det.landmarks;
        const ear = (eyeAspectRatio(lm.getLeftEye()) + eyeAspectRatio(lm.getRightEye())) / 2;
        baselineEar = Math.max(baselineEar * 0.98, ear);
        if (ear < baselineEar * 0.72) closedSeen = true;
        const blinked = closedSeen && ear > baselineEar * 0.9;
        const y = yaw(lm);
        yaw0 ??= y;
        const turned = Math.abs(y - yaw0) > 0.18;
        if (blinked || turned) live = true;
        continue;
      }

      onStatus('capturing');
      if (Math.abs(yaw(det.landmarks)) < 0.25) descriptors.push(det.descriptor);
      if (descriptors.length >= samples) break;
    }
    if (this.stopped) throw new Error('Scan cancelled');

    const avg = new Array(128).fill(0);
    for (const d of descriptors) for (let i = 0; i < 128; i++) avg[i] += d[i] / descriptors.length;
    onStatus('done');
    return avg;
  }
}

export const toVectorLiteral = (arr) => `[${arr.map((v) => v.toFixed(6)).join(',')}]`;
