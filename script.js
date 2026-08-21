'use strict';

/* ============================================================
   SIMPLE ADC AUDIO VISUALIZER
   Vanilla JS — Web Audio API based ADC teaching tool
   ============================================================ */

/* ---------------- STATE ---------------- */

const state = {
  audioCtx: null,
  audioBuffer: null,      // decoded AudioBuffer
  monoData: null,         // Float32Array, averaged channels
  sourceSampleRate: 0,
  duration: 0,
  channels: 0,
  fileLabel: '',
  objectUrl: null,

  // recording
  recordedFloats: [],       // Float32Array chunks captured via ScriptProcessorNode
  isRecording: false,
  recordingCancelled: false,
  recordAnalyser: null,
  recordSourceNode: null,
  recordScriptNode: null,
  recordZeroGain: null,
  recordAnimationId: null,
  recordStartTime: 0,
  liveLevels: [],           // {t, peak} peak amplitude 0..1 over time while recording
  liveWindowSeconds: 8,      // visible scrolling window during live recording

  // playback playhead position (seconds)
  playheadTime: 0,

  // digital waveform view (zoom/scroll window)
  digitalWindowStart: 0,
  digitalWindowWidth: 0,
  digitalZoomLevel: 1,
  digitalZoomSteps: [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192],

  // ADC sampling
  samplingRate: 8000,
  rateSteps: [4000, 8000, 16000, 22050, 44100],
  processedUrl: null,

  samples: [],             // {n, time, amplitude, decimal, binary}
  showSampling: false,     // orange sampling points visible only when toggled on

  maxSamplesAllowed: 2000
};

/* ---------------- DOM REFS ---------------- */

const el = {
  fileInput: document.getElementById('fileInput'),
  fileNameDisplay: document.getElementById('fileNameDisplay'),
  statusText: document.getElementById('statusText'),
  btnOpen: document.getElementById('btnOpen'),
  btnRecord: document.getElementById('btnRecord'),

  infoDuration: document.getElementById('infoDuration'),
  infoSampleRate: document.getElementById('infoSampleRate'),
  infoBitDepth: document.getElementById('infoBitDepth'),
  infoBitrate: document.getElementById('infoBitrate'),
  infoChannels: document.getElementById('infoChannels'),

  audioEl: document.getElementById('audioEl'),
  btnPlay: document.getElementById('btnPlay'),
  btnStop: document.getElementById('btnStop'),
  seekBar: document.getElementById('seekBar'),
  playerCurrentTime: document.getElementById('playerCurrentTime'),
  playerTotalTime: document.getElementById('playerTotalTime'),

  analogCanvas: document.getElementById('analogCanvas'),

  btnRateDown: document.getElementById('btnRateDown'),
  btnRateUp: document.getElementById('btnRateUp'),
  rateReadout: document.getElementById('rateReadout'),

  samplingCanvas: document.getElementById('samplingCanvas'),
  digitalCanvas: document.getElementById('digitalCanvas'),

  btnSamplingZoomOut: document.getElementById('btnSamplingZoomOut'),
  btnSamplingZoomIn: document.getElementById('btnSamplingZoomIn'),
  btnSamplingZoomFit: document.getElementById('btnSamplingZoomFit'),
  samplingZoomReadout: document.getElementById('samplingZoomReadout'),
  samplingScrollBar: document.getElementById('samplingScrollBar'),
  btnSamplingScrollLeft: document.getElementById('btnSamplingScrollLeft'),
  btnSamplingScrollRight: document.getElementById('btnSamplingScrollRight'),

  btnDigitalZoomOut: document.getElementById('btnDigitalZoomOut'),
  btnDigitalZoomIn: document.getElementById('btnDigitalZoomIn'),
  btnDigitalZoomFit: document.getElementById('btnDigitalZoomFit'),
  digitalZoomReadout: document.getElementById('digitalZoomReadout'),
  digitalScrollBar: document.getElementById('digitalScrollBar'),
  btnDigitalScrollLeft: document.getElementById('btnDigitalScrollLeft'),
  btnDigitalScrollRight: document.getElementById('btnDigitalScrollRight'),

  sampleTableBody: document.getElementById('sampleTableBody'),

  btnConvert: document.getElementById('btnConvert'),
  btnShowSampling: document.getElementById('btnShowSampling'),
  btnClear: document.getElementById('btnClear'),
  btnExportAudio: document.getElementById('btnExportAudio'),
  btnExportCancel: document.getElementById('btnExportCancel'),
  btnExportConfirm: document.getElementById('btnExportConfirm'),
  btnAbout: document.getElementById('btnAbout'),

  aboutDialog: document.getElementById('aboutDialog'),
  exportDialog: document.getElementById('exportDialog'),
  exportForm: document.getElementById('exportForm'),
  btnCloseAbout: document.getElementById('btnCloseAbout')
};

/* ---------------- UTILITIES ---------------- */

function setStatus(msg) {
  el.statusText.textContent = msg;
}

function formatTime(seconds) {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

function formatTimeShort(seconds) {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds - m * 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function getAudioContext() {
  if (!state.audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    state.audioCtx = new Ctx();
  }
  return state.audioCtx;
}

/* ---------------- AUDIO LOADING ---------------- */

el.btnOpen.addEventListener('click', () => el.fileInput.click());
el.fileInput.addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (file) loadAudioFile(file);
});

async function loadAudioFile(file) {
  try {
    setStatus('Loading...');
    const arrayBuffer = await file.arrayBuffer();
    const ctx = getAudioContext();

    let decoded;
    try {
      decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    } catch (decodeErr) {
      setStatus('Unable to decode this audio file.');
      return;
    }

    // keep the original file as the ORIGINAL mode source
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(file);

    applyDecodedBuffer(decoded, file.name);

    el.fileNameDisplay.textContent = file.name;
    setStatus('Audio loaded.');
  } catch (err) {
    console.error(err);
    setStatus('Unable to decode this audio file.');
  }
}

function applyDecodedBuffer(decoded, label) {
  state.audioBuffer = decoded;
  state.sourceSampleRate = decoded.sampleRate;
  state.duration = decoded.duration;
  state.channels = decoded.numberOfChannels;
  state.fileLabel = label;

  // build mono data by averaging channels
  const len = decoded.length;
  const mono = new Float32Array(len);
  for (let c = 0; c < decoded.numberOfChannels; c++) {
    const chData = decoded.getChannelData(c);
    for (let i = 0; i < len; i++) {
      mono[i] += chData[i] / decoded.numberOfChannels;
    }
  }
  state.monoData = mono;

  // reset view
  state.playheadTime = 0;
  state.digitalWindowStart = 0;
  state.digitalWindowWidth = state.duration;
  state.digitalZoomLevel = 1;

  state.samples = [];
  renderSampleTable();

  updateAudioInfo();
  updateDigitalZoomReadout();
  updateDigitalScrollBar();
  updateView();

  // make the audible playback follow the selected sampling rate
  rebuildProcessedAudio();
}

/* ---------------- RECORDING ---------------- */

let recordStream = null;

el.btnRecord.addEventListener('click', () => {
  if (!state.isRecording) {
    startRecording();
  } else {
    stopRecording();
  }
});

async function startRecording() {
  try {
    recordStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    setStatus('Microphone permission is required for recording.');
    return;
  }

  try {
    const ctx = getAudioContext();
    if (ctx.state === 'suspended') await ctx.resume();

    const source = ctx.createMediaStreamSource(recordStream);
    state.recordSourceNode = source;

    // Capture raw PCM straight from the audio graph. No MediaRecorder:
    // Chrome's MediaRecorder/webm path drops or gaps audio intermittently.
    const sp = ctx.createScriptProcessor(4096, 2, 2);
    sp.onaudioprocess = (e) => {
      if (!state.isRecording) return;
      const input = e.inputBuffer;
      const ch0 = input.getChannelData(0);
      const ch1 = input.numberOfChannels > 1 ? input.getChannelData(1) : null;
      const mix = new Float32Array(ch0.length);
      for (let i = 0; i < ch0.length; i++) {
        mix[i] = ch1 ? (ch0[i] + ch1[i]) / 2 : ch0[i];
      }
      state.recordedFloats.push(mix);
    };
    source.connect(sp);

    // keep the graph alive silently (no speaker feedback)
    const zeroGain = ctx.createGain();
    zeroGain.gain.value = 0;
    sp.connect(zeroGain);
    zeroGain.connect(ctx.destination);
    state.recordScriptNode = sp;
    state.recordZeroGain = zeroGain;

    state.recordedFloats = [];
    state.recordingCancelled = false;
    state.isRecording = true;
    el.btnRecord.textContent = 'STOP RECORDING';
    el.btnOpen.disabled = true;
    el.fileNameDisplay.textContent = 'Recording...';
    setStatus('Recording...');

    startLiveMeter(recordStream);
  } catch (err) {
    console.error(err);
    setStatus('Unable to start recording.');
  }
}

function stopRecording() {
  if (state.isRecording) {
    state.isRecording = false;
    el.btnRecord.textContent = 'RECORD';
    el.btnOpen.disabled = false;
  }
  if (state.recordScriptNode) {
    state.recordScriptNode.disconnect();
    state.recordScriptNode = null;
  }
  if (state.recordZeroGain) {
    state.recordZeroGain.disconnect();
    state.recordZeroGain = null;
  }
  if (recordStream) {
    recordStream.getTracks().forEach(t => t.stop());
    recordStream = null;
  }
  stopLiveMeter();
  onRecordingStop();
}

/* ---- live scrolling waveform while recording (Sound-Recorder style) ---- */

function startLiveMeter(stream) {
  const ctx = getAudioContext();
  if (ctx.state === 'suspended') ctx.resume();

  // recordSourceNode was created in startRecording — attach the analyser
  state.recordAnalyser = ctx.createAnalyser();
  state.recordAnalyser.fftSize = 1024;
  state.recordSourceNode.connect(state.recordAnalyser);

  state.liveLevels = [];
  state.recordStartTime = performance.now();

  const dataArray = new Uint8Array(state.recordAnalyser.fftSize);

  const tick = () => {
    if (!state.isRecording) return;
    state.recordAnalyser.getByteTimeDomainData(dataArray);

    let peak = 0;
    for (let i = 0; i < dataArray.length; i++) {
      const dev = Math.abs(dataArray[i] - 128) / 128;
      if (dev > peak) peak = dev;
    }

    const elapsed = (performance.now() - state.recordStartTime) / 1000;
    state.liveLevels.push({ t: elapsed, peak });

    // cap history so memory doesn't grow unbounded on long recordings
    const maxKeep = 60 * 60; // ~1 hour at ~60fps sampled sparsely below
    if (state.liveLevels.length > 20000) {
      state.liveLevels = state.liveLevels.slice(-10000);
    }

    drawLiveWaveform(elapsed);
    state.recordAnimationId = requestAnimationFrame(tick);
  };

  state.recordAnimationId = requestAnimationFrame(tick);
}

function stopLiveMeter() {
  if (state.recordAnimationId) {
    cancelAnimationFrame(state.recordAnimationId);
    state.recordAnimationId = null;
  }
  if (state.recordSourceNode) {
    state.recordSourceNode.disconnect();
    state.recordSourceNode = null;
  }
  state.recordAnalyser = null;
  state.liveLevels = [];
}

function drawLiveWaveform(elapsed) {
  const canvas = el.analogCanvas;
  const { ctx, width, height } = fitCanvasToDisplay(canvas);
  ctx.clearRect(0, 0, width, height);

  const padding = { left: 44, right: 14, top: 20, bottom: 26 };
  const plotW = width - padding.left - padding.right;
  const plotH = height - padding.top - padding.bottom;
  const midY = padding.top + plotH / 2;

  const windowSec = state.liveWindowSeconds;
  const windowStart = Math.max(0, elapsed - windowSec);
  const windowEnd = windowStart + windowSec;

  // top time ruler
  ctx.strokeStyle = '#2c2046';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padding.left, padding.top);
  ctx.lineTo(width - padding.right, padding.top);
  ctx.stroke();

  ctx.fillStyle = '#8a76b8';
  ctx.font = '10px Consolas, monospace';
  ctx.textAlign = 'center';
  const ticks = 10;
  for (let i = 0; i <= ticks; i++) {
    const t = windowStart + (windowSec * i) / ticks;
    const x = padding.left + (plotW * i) / ticks;
    ctx.beginPath();
    ctx.moveTo(x, padding.top);
    ctx.lineTo(x, padding.top - 5);
    ctx.stroke();
    ctx.fillText(formatTime(t), x, padding.top - 8);
  }

  // center baseline
  ctx.strokeStyle = '#2c2046';
  ctx.beginPath();
  ctx.moveTo(padding.left, midY);
  ctx.lineTo(width - padding.right, midY);
  ctx.stroke();

  // bars for each captured level within the visible window
  ctx.strokeStyle = '#b06bff';
  ctx.lineWidth = 2;
  for (const lvl of state.liveLevels) {
    if (lvl.t < windowStart || lvl.t > elapsed) continue;
    const x = padding.left + ((lvl.t - windowStart) / windowSec) * plotW;
    const barH = Math.max(1, lvl.peak * (plotH / 2));
    ctx.beginPath();
    ctx.moveTo(x, midY - barH);
    ctx.lineTo(x, midY + barH);
    ctx.stroke();
  }

  // playhead line at current time
  const playX = padding.left + ((elapsed - windowStart) / windowSec) * plotW;
  ctx.strokeStyle = '#ff9a3c';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(playX, padding.top);
  ctx.lineTo(playX, height - padding.bottom);
  ctx.stroke();

  // elapsed readout
  ctx.fillStyle = '#ff9a3c';
  ctx.textAlign = 'left';
  ctx.font = '11px Consolas, monospace';
  ctx.fillText(`REC ${formatTime(elapsed)}`, padding.left, height - 8);
}

function onRecordingStop() {
  if (state.recordingCancelled) {
    state.recordingCancelled = false;
    state.recordedFloats = [];
    setStatus('Ready.');
    return;
  }
  setStatus('Recording complete. Building audio...');
  try {
    const ctx = getAudioContext();

    let total = 0;
    for (const f of state.recordedFloats) total += f.length;
    if (total === 0) {
      state.recordedFloats = [];
      setStatus('No audio captured.');
      return;
    }

    // concatenate the captured PCM chunks into one mono buffer
    const mono = new Float32Array(total);
    let offset = 0;
    for (const f of state.recordedFloats) {
      mono.set(f, offset);
      offset += f.length;
    }
    state.recordedFloats = [];

    const buffer = ctx.createBuffer(1, total, ctx.sampleRate);
    buffer.getChannelData(0).set(mono);

    // full-quality WAV of the raw recording (ORIGINAL source at 44100 Hz)
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(encodeRawWav(mono, ctx.sampleRate));

    applyDecodedBuffer(buffer, 'recording.wav');

    el.fileNameDisplay.textContent = 'recording.wav';
    setStatus('Audio loaded.');
  } catch (err) {
    console.error(err);
    setStatus('Unable to build the recording.');
  }
}

/* ---------------- AUDIO INFO ---------------- */

function updateAudioInfo() {
  el.infoDuration.textContent = formatTime(state.duration);
  el.infoSampleRate.textContent = `${state.sourceSampleRate} Hz → ${state.samplingRate} Hz`;
  el.infoBitDepth.textContent = '8-bit ADC DEMO';
  const estimatedBitrate = (state.samplingRate * 16) / 1000;
  el.infoBitrate.textContent = `${estimatedBitrate.toFixed(1)} kbps (est.)`;
  el.infoChannels.textContent = state.channels === 1 ? 'Mono' : (state.channels === 2 ? 'Stereo' : `${state.channels}-channel`);
}

/* ---------------- PLAYER ---------------- */

let playheadRaf = null;

function drawPlayheadNow() {
  state.playheadTime = el.audioEl.currentTime || 0;
  drawAnalogWaveform();
}

function startPlayheadLoop() {
  stopPlayheadLoop();
  const tick = () => {
    if (el.audioEl.paused || el.audioEl.ended) {
      playheadRaf = null;
      return;
    }
    state.playheadTime = el.audioEl.currentTime;
    drawAnalogWaveform();
    playheadRaf = requestAnimationFrame(tick);
  };
  playheadRaf = requestAnimationFrame(tick);
}

function stopPlayheadLoop() {
  if (playheadRaf) {
    cancelAnimationFrame(playheadRaf);
    playheadRaf = null;
  }
}

el.btnPlay.addEventListener('click', () => {
  if (!state.audioBuffer) {
    setStatus('No audio selected.');
    return;
  }
  el.audioEl.play()
    .then(() => startPlayheadLoop())
    .catch(() => setStatus('Unable to play audio.'));
});

el.btnStop.addEventListener('click', () => {
  stopPlayheadLoop();
  el.audioEl.pause();
  el.audioEl.currentTime = 0;
  drawPlayheadNow();
});

el.audioEl.addEventListener('loadedmetadata', () => {
  el.playerTotalTime.textContent = formatTimeShort(el.audioEl.duration);
  el.seekBar.max = el.audioEl.duration || 0;
});

el.audioEl.addEventListener('timeupdate', () => {
  el.playerCurrentTime.textContent = formatTimeShort(el.audioEl.currentTime);
  el.seekBar.value = el.audioEl.currentTime;
  drawPlayheadNow();
});

el.audioEl.addEventListener('pause', () => stopPlayheadLoop());
el.audioEl.addEventListener('ended', () => {
  stopPlayheadLoop();
  drawPlayheadNow();
});

el.seekBar.addEventListener('input', () => {
  el.audioEl.currentTime = Number(el.seekBar.value);
  drawPlayheadNow();
});

/* click / drag on the analog waveform to move the playhead */
let isCanvasSeeking = false;

function seekFromCanvasX(clientX) {
  if (!state.audioBuffer || state.isRecording) return;
  const rect = el.analogCanvas.getBoundingClientRect();
  const padding = { left: 44, right: 14, top: 14, bottom: 26 };
  const plotW = rect.width - padding.left - padding.right;
  const x = clamp(clientX - rect.left - padding.left, 0, plotW);
  const t = (x / plotW) * state.duration;
  try {
    el.audioEl.currentTime = t;
  } catch (err) {
    // audio element not ready yet — ignore
  }
  el.seekBar.value = t;
  drawPlayheadNow();
}

el.analogCanvas.addEventListener('mousedown', (e) => {
  if (!state.audioBuffer || state.isRecording) return;
  isCanvasSeeking = true;
  seekFromCanvasX(e.clientX);
});

window.addEventListener('mousemove', (e) => {
  if (!isCanvasSeeking) return;
  seekFromCanvasX(e.clientX);
});

window.addEventListener('mouseup', () => { isCanvasSeeking = false; });

/* ---------------- SAMPLING RATE ---------------- */

el.btnRateUp.addEventListener('click', () => changeSamplingRate(1));
el.btnRateDown.addEventListener('click', () => changeSamplingRate(-1));

function changeSamplingRate(direction) {
  const steps = state.rateSteps;
  let idx = steps.indexOf(state.samplingRate);
  if (idx === -1) {
    idx = steps.reduce((closest, val, i) =>
      Math.abs(val - state.samplingRate) < Math.abs(steps[closest] - state.samplingRate) ? i : closest, 0);
  }
  idx = clamp(idx + direction, 0, steps.length - 1);
  state.samplingRate = steps[idx];
  el.rateReadout.textContent = `${state.samplingRate} Hz`;

  // always redraw so the sampling dots and digital waveform follow the new Hz,
  // and re-encode the processed playback so the sound matches the new rate
  if (state.audioBuffer) {
    updateView();
    rebuildProcessedAudio();
  }
}

/* ---------------- QUANTIZATION ---------------- */

function quantizeAmplitude(amplitude) {
  const normalized = (amplitude + 1) / 2;
  let decimal = Math.round(normalized * 255);
  decimal = clamp(decimal, 0, 255);
  return decimal;
}

function amplitudeToBinary(decimal) {
  return decimal.toString(2).padStart(8, '0');
}

function getAmplitudeAtTime(t) {
  if (!state.monoData) return 0;
  const idx = clamp(Math.round(t * state.sourceSampleRate), 0, state.monoData.length - 1);
  return state.monoData[idx];
}

/* ---------------- PROCESSED AUDIO (ADC RESAMPLING) ---------------- */

function wavWriteString(view, offset, str) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
}

// Standard 44-byte mono 16-bit PCM RIFF header.
function wavHeader(view, dataSize, rate) {
  wavWriteString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  wavWriteString(view, 8, 'WAVE');
  wavWriteString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);                    // fmt chunk size
  view.setUint16(20, 1, true);                     // PCM
  view.setUint16(22, 1, true);                     // mono
  view.setUint32(24, rate, true);                  // sample rate
  view.setUint32(28, rate * 2, true);              // byte rate
  view.setUint16(32, 2, true);                     // block align
  view.setUint16(34, 16, true);                    // bits per sample
  wavWriteString(view, 36, 'data');
  view.setUint32(40, dataSize, true);
}

// Full-quality 16-bit PCM WAV of raw mono samples (used for recordings).
function encodeRawWav(mono, rate) {
  const outLen = mono.length;
  const dataSize = outLen * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  wavHeader(view, dataSize, rate);
  let offset = 44;
  for (let i = 0; i < outLen; i++) {
    const value = Math.round(clamp(mono[i], -1, 1) * 32767);
    view.setInt16(offset, value, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

// Downsample the mono data to `rate` using nearest-neighbor sample-and-hold
// (no anti-alias filter — authentic ADC aliasing), quantize each held sample
// to 8 bits, and write it as 16-bit PCM WAV. The result sounds exactly like
// the digital staircase shows: low Hz = robotic, high Hz = clean.
function encodeProcessedWav(rate) {
  if (!state.monoData || !state.sourceSampleRate) return null;
  const src = state.monoData;
  const srcLen = src.length;
  const srcRate = state.sourceSampleRate;
  const outLen = Math.max(1, Math.round(srcLen * rate / srcRate));
  const bytesPerSample = 2;
  const dataSize = outLen * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  wavHeader(view, dataSize, rate);

  let offset = 44;
  for (let n = 0; n < outLen; n++) {
    const srcIdx = Math.min(srcLen - 1, Math.floor(n * srcRate / rate));
    const decimal = quantizeAmplitude(src[srcIdx]);
    const value = Math.round(((decimal / 255) * 2 - 1) * 32767);
    view.setInt16(offset, value, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

// Re-encode the processed WAV at the current sampling rate and point the
// <audio> element at it, preserving position and play state.
// Playback follows the selected Hz: low rates = processed (poor quality),
// and once the rate reaches the source rate (44100) the original plays.
function rebuildProcessedAudio() {
  if (!state.audioBuffer) return;
  const blob = encodeProcessedWav(state.samplingRate);
  if (!blob) return;

  if (state.processedUrl) URL.revokeObjectURL(state.processedUrl);
  state.processedUrl = URL.createObjectURL(blob);

  const wasPlaying = !el.audioEl.paused;
  const currentTime = el.audioEl.currentTime;
  const newSrc = state.samplingRate >= state.sourceSampleRate
    ? state.objectUrl
    : state.processedUrl;
  if (newSrc && el.audioEl.src !== newSrc) {
    el.audioEl.src = newSrc;
    el.audioEl.addEventListener('loadedmetadata', () => {
      if (currentTime > 0 && currentTime < state.duration) {
        el.audioEl.currentTime = currentTime;
      }
      if (wasPlaying) el.audioEl.play().catch(() => {});
    }, { once: true });
  }

  updateAudioInfo();
}

/* ---------------- SAMPLE CREATION ---------------- */

function createSamples() {
  if (!state.audioBuffer) {
    setStatus('No audio selected.');
    return;
  }
  const start = 0;
  const end = state.duration;
  if (!(end > start)) {
    setStatus('Please select a valid time range.');
    return;
  }

  // table samples are taken once per second so the list stays short
  const secondsCount = Math.floor(end - start) + 1;
  const step = Math.max(1, Math.ceil(secondsCount / state.maxSamplesAllowed));

  const samples = [];
  for (let t = start; t <= end; t += step) {
    const amplitude = getAmplitudeAtTime(t);
    const decimal = quantizeAmplitude(amplitude);
    const binary = amplitudeToBinary(decimal);
    samples.push({ n: samples.length + 1, time: t, amplitude, decimal, binary });
  }

  state.samples = samples;
  return { samples, step };
}

/* ---------------- CONVERT ---------------- */

el.btnConvert.addEventListener('click', () => {
  if (!state.audioBuffer) {
    setStatus('No audio selected.');
    return;
  }
  const result = createSamples();
  if (!result || result.samples.length === 0) {
    setStatus('Empty sample data.');
    return;
  }
  const samples = result.samples;
  renderSampleTable();
  updateView();
  const stepNote = result.step > 1
    ? ` (every ${result.step} seconds to keep it short)`
    : '';
  setStatus(`Converted ${samples.length} samples (1 per second)${stepNote}.`);
});

/* ---------------- SHOW SAMPLING ---------------- */

el.btnShowSampling.addEventListener('click', () => {
  state.showSampling = !state.showSampling;
  updateView();
  setStatus(state.showSampling
    ? `Sampling points shown at ${state.samplingRate} Hz.`
    : 'Sampling points hidden.');
});

/* ---------------- TABLE ---------------- */

function renderSampleTable() {
  const body = el.sampleTableBody;
  body.innerHTML = '';

  if (!state.samples || state.samples.length === 0) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td colspan="4" class="table-placeholder">Load audio and click Convert.</td>`;
    body.appendChild(tr);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const s of state.samples) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${s.n}</td>
      <td>${s.time.toFixed(2)}</td>
      <td>${s.decimal}</td>
      <td class="binary-col">${s.binary}</td>
    `;
    frag.appendChild(tr);
  }
  body.appendChild(frag);
}

/* ---------------- CANVAS DRAWING ---------------- */

function fitCanvasToDisplay(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, width: rect.width, height: rect.height };
}

function drawEmptyCanvas(canvas, message) {
  const { ctx, width, height } = fitCanvasToDisplay(canvas);
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = '#2c2046';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, width - 1, height - 1);
  ctx.fillStyle = '#8a76b8';
  ctx.font = '12px Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(message, width / 2, height / 2);
}

function drawAxes(ctx, width, height, padding) {
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padding.left, padding.top);
  ctx.lineTo(padding.left, height - padding.bottom);
  ctx.lineTo(width - padding.right, height - padding.bottom);
  ctx.stroke();
}

/* x-axis time labels — precision adapts so labels stay readable when deep-zoomed */
function drawTimeAxis(ctx, start, dur, plotW, padding, canvasHeight) {
  ctx.fillStyle = '#8a76b8';
  ctx.font = '10px Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const labelCount = 5;
  // enough decimals that each label step is distinguishable
  const decimals = Math.min(6, Math.max(3, Math.ceil(2 - Math.log10(Math.max(dur, 1e-6)))));
  for (let i = 0; i <= labelCount; i++) {
    const t = start + (dur * i) / labelCount;
    const x = padding.left + (plotW * i) / labelCount;
    ctx.fillText(`${t.toFixed(decimals)}s`, x, canvasHeight - 8);
  }
}

/* ---- ANALOG WAVEFORM (dense envelope / bar style) ---- */

function drawAnalogWaveform() {
  const canvas = el.analogCanvas;
  if (!state.audioBuffer) {
    drawEmptyCanvas(canvas, 'LOAD OR RECORD AUDIO');
    return;
  }

  const { ctx, width, height } = fitCanvasToDisplay(canvas);
  ctx.clearRect(0, 0, width, height);

  const padding = { left: 44, right: 14, top: 14, bottom: 26 };
  const plotW = width - padding.left - padding.right;
  const plotH = height - padding.top - padding.bottom;
  const midY = padding.top + plotH / 2;

  // grid
  ctx.strokeStyle = '#1a1330';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = padding.top + (plotH / 4) * i;
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(width - padding.right, y);
    ctx.stroke();
  }

  // y axis labels
  ctx.fillStyle = '#8a76b8';
  ctx.font = '10px Consolas, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText('1.0', padding.left - 6, padding.top);
  ctx.fillText('0.0', padding.left - 6, midY);
  ctx.fillText('-1.0', padding.left - 6, height - padding.bottom);

  drawAxes(ctx, width, height, padding);

  // envelope bars (min/max per pixel column) — dense analog look
  // waveform is always fitted to the full audio duration
  const start = 0;
  const dur = state.duration;
  const startIdx = Math.floor(start * state.sourceSampleRate);
  const endIdx = Math.min(state.monoData.length, Math.ceil((start + dur) * state.sourceSampleRate));
  const sampleCount = Math.max(1, endIdx - startIdx);
  const samplesPerPixel = Math.max(1, Math.floor(sampleCount / plotW));

  ctx.fillStyle = '#b06bff';
  ctx.strokeStyle = '#b06bff';

  for (let px = 0; px < plotW; px++) {
    const sIdx = startIdx + px * samplesPerPixel;
    const eIdx = Math.min(endIdx, sIdx + samplesPerPixel);
    if (sIdx >= eIdx) continue;
    let min = 1, max = -1;
    for (let i = sIdx; i < eIdx; i++) {
      const v = state.monoData[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const x = padding.left + px;
    const yMax = midY - max * (plotH / 2);
    const yMin = midY - min * (plotH / 2);
    ctx.beginPath();
    ctx.moveTo(x, Math.min(yMax, midY));
    ctx.lineTo(x, Math.max(yMin, midY));
    ctx.stroke();
  }

  // x axis time labels
  ctx.fillStyle = '#8a76b8';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const labelCount = 5;
  for (let i = 0; i <= labelCount; i++) {
    const t = start + (dur * i) / labelCount;
    const x = padding.left + (plotW * i) / labelCount;
    ctx.fillText(`${t.toFixed(1)}s`, x, height - 8);
  }

  // playback playhead — vertical stick showing current playback position
  if (state.playheadTime >= 0 && state.playheadTime <= state.duration) {
    const x = padding.left + (state.playheadTime / state.duration) * plotW;
    ctx.strokeStyle = '#6bffb0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, padding.top);
    ctx.lineTo(x, height - padding.bottom);
    ctx.stroke();

    // marker triangle on top of the playhead
    ctx.fillStyle = '#6bffb0';
    ctx.beginPath();
    ctx.moveTo(x, padding.top - 1);
    ctx.lineTo(x - 5, padding.top - 9);
    ctx.lineTo(x + 5, padding.top - 9);
    ctx.closePath();
    ctx.fill();
  }
}

/* ---- SAMPLING VISUALIZATION ---- */

function drawSamplingWaveform() {
  const canvas = el.samplingCanvas;
  if (!state.audioBuffer) {
    drawEmptyCanvas(canvas, 'LOAD OR RECORD AUDIO');
    return;
  }

  const { ctx, width, height } = fitCanvasToDisplay(canvas);
  ctx.clearRect(0, 0, width, height);

  const padding = { left: 34, right: 14, top: 14, bottom: 26 };
  const plotW = width - padding.left - padding.right;
  const plotH = height - padding.top - padding.bottom;
  const midY = padding.top + plotH / 2;

  drawAxes(ctx, width, height, padding);

  // shares the same zoom/scroll window as the digital waveform
  const start = state.digitalWindowStart;
  const dur = state.digitalWindowWidth;
  const end = start + dur;

  // ---- the continuous wave (purple) ----
  ctx.strokeStyle = '#b06bff';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  const startIdx = Math.max(0, Math.floor(start * state.sourceSampleRate));
  const endIdx = Math.min(state.monoData.length, Math.ceil(end * state.sourceSampleRate));
  const total = Math.max(1, endIdx - startIdx);
  const step = Math.max(1, Math.floor(total / plotW));
  let first = true;
  for (let i = startIdx; i < endIdx; i += step) {
    const t = i / state.sourceSampleRate;
    const x = padding.left + ((t - start) / dur) * plotW;
    const y = midY - state.monoData[i] * (plotH / 2);
    if (first) { ctx.moveTo(x, y); first = false; }
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // ---- connected orange sampling points (only when SHOW SAMPLING is on) ----
  // more Hz = more dots, matching the selected sampling rate
  if (state.showSampling) {
    const interval = 1 / state.samplingRate;
    const totalInWindow = Math.floor(dur / interval) + 1;
    const maxPoints = 20000;
    const ptStep = Math.max(1, Math.ceil(totalInWindow / maxPoints));
    const tStep = interval * ptStep;

    // connecting lines
    ctx.strokeStyle = 'rgba(255, 154, 60, 0.7)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let sFirst = true;
    for (let n = 0; n < maxPoints; n++) {
      const t = start + n * tStep;
      if (t > end) break;
      const amp = getAmplitudeAtTime(t);
      const x = padding.left + ((t - start) / dur) * plotW;
      const y = midY - amp * (plotH / 2);
      if (sFirst) { ctx.moveTo(x, y); sFirst = false; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // dots on top of the connecting lines — dark ring makes them clear at any zoom
    ctx.fillStyle = '#ff4040';
    for (let n = 0; n < maxPoints; n++) {
      const t = start + n * tStep;
      if (t > end) break;
      const amp = getAmplitudeAtTime(t);
      const x = padding.left + ((t - start) / dur) * plotW;
      const y = midY - amp * (plotH / 2);
      ctx.fillStyle = '#0b0714'; // dark ring
      ctx.fillRect(x - 2, y - 2, 4, 4);
      ctx.fillStyle = '#ff4040'; // red dot
      ctx.fillRect(x - 1, y - 1, 2, 2);
    }
  }

  // x axis time labels (whole seconds, decimals only when zoomed in)
  drawTimeAxis(ctx, start, dur, plotW, padding, height);
}

/* ---- DIGITAL (SAMPLED) WAVEFORM ---- */

function drawDigitalWaveform() {
  const canvas = el.digitalCanvas;
  if (!state.audioBuffer) {
    drawEmptyCanvas(canvas, 'LOAD OR RECORD AUDIO');
    return;
  }

  const { ctx, width, height } = fitCanvasToDisplay(canvas);
  ctx.clearRect(0, 0, width, height);

  const padding = { left: 34, right: 14, top: 14, bottom: 26 };
  const plotW = width - padding.left - padding.right;
  const plotH = height - padding.top - padding.bottom;

  drawAxes(ctx, width, height, padding);

  const start = state.digitalWindowStart;
  const dur = state.digitalWindowWidth;
  const end = start + dur;

  // quantize the raw signal at the selected sampling rate within the
  // visible window — computed on the fly so zooming shows real detail
  const interval = 1 / state.samplingRate;
  const totalInWindow = Math.floor(dur / interval) + 1;
  const maxPoints = 4000;
  const step = Math.max(1, Math.ceil(totalInWindow / maxPoints));
  const tStep = interval * step;

  ctx.strokeStyle = '#b06bff';
  ctx.lineWidth = 2;
  ctx.beginPath();

  let started = false;
  for (let n = 0; n < maxPoints; n++) {
    const t = start + n * tStep;
    if (t > end) break;
    const norm = quantizeAmplitude(getAmplitudeAtTime(t)) / 255;
    const x = padding.left + ((t - start) / dur) * plotW;
    const y = padding.top + plotH - norm * plotH;

    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y); // step across
    }

    // hold the value until the next sample (staircase)
    const nextT = Math.min(t + tStep, end);
    const nextX = padding.left + ((nextT - start) / dur) * plotW;
    ctx.lineTo(nextX, y);
  }
  ctx.stroke();

  // red dots at each sampled point — only visible with SHOW SAMPLING on
  if (state.showSampling) {
    for (let n = 0; n < maxPoints; n++) {
      const t = start + n * tStep;
      if (t > end) break;
      const norm = quantizeAmplitude(getAmplitudeAtTime(t)) / 255;
      const x = padding.left + ((t - start) / dur) * plotW;
      const y = padding.top + plotH - norm * plotH;
      ctx.fillStyle = '#0b0714'; // dark ring
      ctx.fillRect(x - 2, y - 2, 4, 4);
      ctx.fillStyle = '#ff4040'; // red dot
      ctx.fillRect(x - 1, y - 1, 2, 2);
    }
  }

  ctx.fillStyle = '#8a76b8';
  ctx.font = '10px Consolas, monospace';
  ctx.textAlign = 'left';
  ctx.fillText('255', 4, padding.top + 6);
  ctx.fillText('0', 4, padding.top + plotH);

  // x axis time labels (whole seconds, decimals only when zoomed in)
  drawTimeAxis(ctx, start, dur, plotW, padding, height);
}

/* ---------------- SAMPLING + DIGITAL ZOOM & SCROLL ---------------- */
/* Both panels share the same zoom/scroll window. */

el.btnDigitalZoomIn.addEventListener('click', () => changeDigitalZoom(1));
el.btnDigitalZoomOut.addEventListener('click', () => changeDigitalZoom(-1));
el.btnDigitalZoomFit.addEventListener('click', fitDigitalZoom);
el.btnSamplingZoomIn.addEventListener('click', () => changeDigitalZoom(1));
el.btnSamplingZoomOut.addEventListener('click', () => changeDigitalZoom(-1));
el.btnSamplingZoomFit.addEventListener('click', fitDigitalZoom);

function fitDigitalZoom() {
  if (!state.audioBuffer) return;
  state.digitalZoomLevel = 1;
  state.digitalWindowStart = 0;
  state.digitalWindowWidth = state.duration;
  updateDigitalZoomReadout();
  updateDigitalScrollBar();
  updateView();
}

function changeDigitalZoom(direction) {
  if (!state.audioBuffer) return;
  const steps = state.digitalZoomSteps;
  let idx = steps.indexOf(state.digitalZoomLevel);
  if (idx === -1) {
    idx = steps.reduce((closest, val, i) =>
      Math.abs(val - state.digitalZoomLevel) < Math.abs(steps[closest] - state.digitalZoomLevel) ? i : closest, 0);
  }
  idx = clamp(idx + direction, 0, steps.length - 1);
  state.digitalZoomLevel = steps[idx];

  const center = state.digitalWindowStart + state.digitalWindowWidth / 2;
  state.digitalWindowWidth = clamp(state.duration / state.digitalZoomLevel, 0.0001, state.duration);
  state.digitalWindowStart = clamp(center - state.digitalWindowWidth / 2, 0, Math.max(0, state.duration - state.digitalWindowWidth));

  updateDigitalZoomReadout();
  updateDigitalScrollBar();
  updateView();
}

function updateDigitalZoomReadout() {
  const txt = `${state.digitalZoomLevel.toFixed(1)}×`;
  el.digitalZoomReadout.textContent = txt;
  el.samplingZoomReadout.textContent = txt;
}

el.btnDigitalScrollLeft.addEventListener('click', () => scrollDigital(-1));
el.btnDigitalScrollRight.addEventListener('click', () => scrollDigital(1));
el.btnSamplingScrollLeft.addEventListener('click', () => scrollDigital(-1));
el.btnSamplingScrollRight.addEventListener('click', () => scrollDigital(1));

el.digitalScrollBar.addEventListener('input', () => {
  if (!state.audioBuffer) return;
  const maxStart = Math.max(0, state.duration - state.digitalWindowWidth);
  state.digitalWindowStart = (Number(el.digitalScrollBar.value) / 100) * maxStart;
  updateView();
});

el.samplingScrollBar.addEventListener('input', () => {
  if (!state.audioBuffer) return;
  const maxStart = Math.max(0, state.duration - state.digitalWindowWidth);
  state.digitalWindowStart = (Number(el.samplingScrollBar.value) / 100) * maxStart;
  updateView();
});

function scrollDigital(direction) {
  if (!state.audioBuffer) return;
  const step = state.digitalWindowWidth * 0.2 * direction;
  const maxStart = Math.max(0, state.duration - state.digitalWindowWidth);
  state.digitalWindowStart = clamp(state.digitalWindowStart + step, 0, maxStart);
  updateDigitalScrollBar();
  updateView();
}

function updateDigitalScrollBar() {
  const maxStart = Math.max(0, state.duration - state.digitalWindowWidth);
  const pct = maxStart > 0 ? (state.digitalWindowStart / maxStart) * 100 : 0;
  el.digitalScrollBar.value = pct;
  el.samplingScrollBar.value = pct;
}

/* mouse wheel + drag on both canvases */
el.digitalCanvas.addEventListener('wheel', (e) => {
  if (!state.audioBuffer) return;
  e.preventDefault();
  scrollDigital(e.deltaY > 0 ? 1 : -1);
}, { passive: false });

el.samplingCanvas.addEventListener('wheel', (e) => {
  if (!state.audioBuffer) return;
  e.preventDefault();
  scrollDigital(e.deltaY > 0 ? 1 : -1);
}, { passive: false });

let isDigitalDragging = false;
let digitalDragStartX = 0;
let digitalDragStartWindow = 0;

el.digitalCanvas.addEventListener('mousedown', (e) => {
  if (!state.audioBuffer) return;
  isDigitalDragging = true;
  digitalDragStartX = e.clientX;
  digitalDragStartWindow = state.digitalWindowStart;
});

el.samplingCanvas.addEventListener('mousedown', (e) => {
  if (!state.audioBuffer) return;
  isDigitalDragging = true;
  digitalDragStartX = e.clientX;
  digitalDragStartWindow = state.digitalWindowStart;
});

window.addEventListener('mousemove', (e) => {
  if (!isDigitalDragging || !state.audioBuffer) return;
  const rect = el.digitalCanvas.getBoundingClientRect();
  const dxPixels = e.clientX - digitalDragStartX;
  const secondsPerPixel = state.digitalWindowWidth / rect.width;
  const maxStart = Math.max(0, state.duration - state.digitalWindowWidth);
  state.digitalWindowStart = clamp(digitalDragStartWindow - dxPixels * secondsPerPixel, 0, maxStart);
  updateDigitalScrollBar();
  updateView();
});

window.addEventListener('mouseup', () => { isDigitalDragging = false; });

/* ---------------- UPDATE VIEW ---------------- */

function updateView() {
  drawAnalogWaveform();
  drawSamplingWaveform();
  drawDigitalWaveform();
}

/* ---------------- CLEAR ---------------- */

el.btnClear.addEventListener('click', clearAll);

function clearAll() {
  // stop any active recording so the mic is released and
  // the finished recording is not loaded afterwards
  if (state.isRecording) {
    state.recordingCancelled = true;
    stopRecording();
  }
  state.audioBuffer = null;
  state.monoData = null;
  state.sourceSampleRate = 0;
  state.duration = 0;
  state.channels = 0;
  state.fileLabel = '';

  if (state.objectUrl) {
    URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
  }
  if (state.processedUrl) {
    URL.revokeObjectURL(state.processedUrl);
    state.processedUrl = null;
  }
  el.audioEl.removeAttribute('src');
  el.audioEl.load();

  state.playheadTime = 0;
  state.digitalWindowStart = 0;
  state.digitalWindowWidth = 5;
  state.digitalZoomLevel = 1;
  state.samples = [];
  state.samplingRate = 8000;

  el.fileInput.value = '';
  el.fileNameDisplay.textContent = '[ No audio selected ]';
  el.rateReadout.textContent = '8000 Hz';
  el.digitalZoomReadout.textContent = '1.0×';
  el.samplingZoomReadout.textContent = '1.0×';
  el.digitalScrollBar.value = 0;
  el.samplingScrollBar.value = 0;
  el.playerCurrentTime.textContent = '00:00';
  el.playerTotalTime.textContent = '00:00';
  el.seekBar.value = 0;

  el.infoDuration.textContent = '00:00.00';
  el.infoSampleRate.textContent = '-- Hz';
  el.infoBitDepth.textContent = '8-bit ADC DEMO';
  el.infoBitrate.textContent = '-- kbps';
  el.infoChannels.textContent = '--';

  renderSampleTable();
  drawEmptyCanvas(el.analogCanvas, 'LOAD OR RECORD AUDIO');
  drawEmptyCanvas(el.samplingCanvas, 'LOAD OR RECORD AUDIO');
  drawEmptyCanvas(el.digitalCanvas, 'LOAD OR RECORD AUDIO');

  setStatus('Ready.');
}

/* ---------------- EXPORT CSV ---------------- */



function exportCSV() {
  if (!state.samples || state.samples.length === 0) {
    setStatus('Empty sample data.');
    return;
  }

  const lines = ['Sample,Time(s),Amplitude,Decimal,Binary'];
  for (const s of state.samples) {
    lines.push(`${s.n},${s.time.toFixed(4)},${s.amplitude.toFixed(4)},${s.decimal},${s.binary}`);
  }
  const csv = lines.join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'adc_samples.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  setStatus(`Exported ${state.samples.length} samples to CSV.`);
}

/* ---------------- ABOUT DIALOG ---------------- */

el.btnAbout.addEventListener('click', () => {
  if (typeof el.aboutDialog.showModal === 'function') {
    el.aboutDialog.showModal();
  } else {
    el.aboutDialog.setAttribute('open', '');
  }
});

el.btnCloseAbout.addEventListener('click', () => el.aboutDialog.close());

/* ---------------- BUTTON PRESS FEEDBACK ---------------- */

document.querySelectorAll('.btn').forEach(btn => {
  btn.addEventListener('mousedown', () => btn.classList.add('pressed'));
  btn.addEventListener('mouseup', () => btn.classList.remove('pressed'));
  btn.addEventListener('mouseleave', () => btn.classList.remove('pressed'));
});

el.btnExportAudio.addEventListener('click', () => {
  if (!state.audioBuffer) {
    setStatus('No audio selected.');
    return;
  }
  if (typeof el.exportDialog?.showModal === 'function') {
    el.exportDialog.showModal();
  } else {
    el.exportDialog?.setAttribute('open', 'open');
  }
});

if (el.btnExportCancel) {
  el.btnExportCancel.addEventListener('click', () => {
    if (typeof el.exportDialog?.close === 'function') el.exportDialog.close();
    else el.exportDialog?.removeAttribute('open');
  });
}

if (el.exportForm) {
  el.exportForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const format = document.querySelector('input[name="format"]:checked')?.value || 'WAV';
    exportAudio(format);
    if (typeof el.exportDialog?.close === 'function') el.exportDialog.close();
    else el.exportDialog?.removeAttribute('open');
  });
}

/* ---------------- EXPORT AUDIO ---------------- */

function getSupportedMimeType(format) {
  const list = {
    WAV: ['audio/wav', 'audio/wave', 'audio/x-wav'],
    FLAC: ['audio/flac', 'audio/x-flac', 'audio/flac;codecs=flac'],
    ALAC: ['audio/mp4;codecs=alac', 'audio/mp4', 'audio/aac', 'audio/wav'],
    MP3: ['audio/mpeg', 'audio/mp3', 'audio/mp3;codecs=mp3', 'audio/wav'],
    AAC: ['audio/aac', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/wav']
  };

  const candidates = list[format] || list.WAV;
  for (const mime of candidates) {
    if (mime === 'audio/wav') return mime;
    if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return 'audio/wav';
}

function extensionForMime(mimeType) {
  if (mimeType.includes('mpeg')) return 'mp3';
  if (mimeType.includes('mp4')) return 'm4a';
  if (mimeType.includes('flac')) return 'flac';
  if (mimeType.includes('aac')) return 'aac';
  return 'wav';
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function exportAudio(format) {
  if (!state.audioBuffer) {
    setStatus('No audio selected.');
    return;
  }

  const ctx = getAudioContext();
  if (ctx.state === 'suspended') await ctx.resume();

  const selectedFormat = format || 'WAV';
  const mimeType = getSupportedMimeType(selectedFormat);

  if (mimeType === 'audio/wav' || typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported || !MediaRecorder.isTypeSupported(mimeType)) {
    const sampleRate = state.samplingRate >= state.sourceSampleRate ? state.sourceSampleRate : state.samplingRate;
    const src = state.monoData || new Float32Array(state.audioBuffer.length);
    const srcLen = src.length;
    const outLen = Math.max(1, Math.round(srcLen * sampleRate / state.sourceSampleRate));
    const mono = new Float32Array(outLen);

    for (let n = 0; n < outLen; n++) {
      const idx = Math.min(srcLen - 1, Math.floor(n * state.sourceSampleRate / sampleRate));
      const dec = quantizeAmplitude(src[idx]);
      mono[n] = (dec / 255) * 2 - 1;
    }

    const filename = `recording_${selectedFormat.toLowerCase()}.${selectedFormat === 'WAV' ? 'wav' : extensionForMime(mimeType)}`;
    const blob = encodeRawWav(mono, sampleRate);
    downloadBlob(blob, filename);
    setStatus(`Downloaded as ${selectedFormat.toUpperCase()}${selectedFormat !== 'WAV' ? ' (browser fallback to WAV)' : ''}.`);
    return;
  }

  try {
    const destination = ctx.createMediaStreamDestination();
    const bufferSource = ctx.createBufferSource();
    bufferSource.buffer = state.audioBuffer;
    bufferSource.connect(destination);
    bufferSource.start();

    const recorder = new MediaRecorder(destination.stream, { mimeType });
    const chunks = [];

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    };

    await new Promise((resolve, reject) => {
      recorder.onstop = resolve;
      recorder.onerror = reject;
      recorder.start();
      bufferSource.onended = () => {
        try {
          recorder.stop();
        } catch (err) {
          reject(err);
        }
      };
    });

    const blob = new Blob(chunks, { type: mimeType });
    const ext = extensionForMime(mimeType);
    downloadBlob(blob, `recording_${selectedFormat.toLowerCase()}.${ext}`);
    setStatus(`Downloaded as ${selectedFormat.toUpperCase()}.`);
  } catch (err) {
    console.error(err);
    const fallbackBlob = encodeRawWav(state.monoData, state.samplingRate || state.sourceSampleRate);
    downloadBlob(fallbackBlob, `recording_${selectedFormat.toLowerCase()}.wav`);
    setStatus(`Downloaded as ${selectedFormat.toUpperCase()} (browser fallback to WAV).`);
  }
}

/* ---------------- RESIZE ---------------- */

window.addEventListener('resize', () => {
  updateView();
});

/* ---------------- INITIAL STATE ---------------- */

function init() {
  el.rateReadout.textContent = '8000 Hz';
  el.digitalZoomReadout.textContent = '1.0×';
  el.samplingZoomReadout.textContent = '1.0×';
  drawEmptyCanvas(el.analogCanvas, 'LOAD OR RECORD AUDIO');
  drawEmptyCanvas(el.samplingCanvas, 'LOAD OR RECORD AUDIO');
  drawEmptyCanvas(el.digitalCanvas, 'LOAD OR RECORD AUDIO');
  renderSampleTable();
  setStatus('Ready.');
}

window.addEventListener('DOMContentLoaded', init);

/* global error safety net */
window.addEventListener('error', (e) => {
  console.error('Application error:', e.error || e.message);
});