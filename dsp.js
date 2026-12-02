// Detección de notas (McLeod Pitch Method) y acordes (croma + plantillas).
(function (root) {
  const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const freqToMidi = (f) => 69 + 12 * Math.log2(f / 440);

  function rms(buf) {
    let s = 0;
    for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    return Math.sqrt(s / buf.length);
  }

  // Nota individual. Reduce a la mitad la frecuencia de muestreo para aliviar la CPU.
  function detectPitch(input, sampleRate, minF = 28, maxF = 1400) {
    const n = input.length >> 1;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = (input[2 * i] + input[2 * i + 1]) / 2;
    const sr = sampleRate / 2;
    const maxLag = Math.min(Math.ceil(sr / minF) + 2, n >> 1);
    const nsdf = new Float32Array(maxLag);
    for (let tau = 0; tau < maxLag; tau++) {
      let acf = 0, div = 0;
      for (let i = 0; i < n - tau; i++) {
        const a = x[i], b = x[i + tau];
        acf += a * b;
        div += a * a + b * b;
      }
      nsdf[tau] = div > 0 ? (2 * acf) / div : 0;
    }
    // Máximo de cada lóbulo positivo posterior al primer cruce por cero.
    const peaks = [];
    let i = 1;
    while (i < maxLag && nsdf[i] > 0) i++;
    while (i < maxLag - 1) {
      while (i < maxLag - 1 && nsdf[i] <= 0) i++;
      let best = -1;
      while (i < maxLag - 1 && nsdf[i] > 0) {
        if (nsdf[i] >= nsdf[i - 1] && nsdf[i] >= nsdf[i + 1] && (best < 0 || nsdf[i] > nsdf[best])) best = i;
        i++;
      }
      if (best > 0) peaks.push(best);
    }
    if (!peaks.length) return null;
    const top = Math.max(...peaks.map((p) => nsdf[p]));
    const tau = peaks.find((p) => nsdf[p] >= 0.9 * top);
    const a = nsdf[tau - 1], b = nsdf[tau], c = nsdf[tau + 1];
    const d = a - 2 * b + c;
    const shift = d !== 0 ? (0.5 * (a - c)) / d : 0;
    const freq = sr / (tau + shift);
    if (freq < minF || freq > maxF) return null;
    return { freq, clarity: Math.min(1, b) };
  }

  function lowpass(x, sampleRate, fc, q) {
    const w = (2 * Math.PI * fc) / sampleRate, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
    const b1 = (1 - c) / a0, b0 = b1 / 2, a1 = (-2 * c) / a0, a2 = (1 - al) / a0;
    const y = new Float32Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      y[i] = b0 * x[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x[i]; y2 = y1; y1 = y[i];
    }
    return y;
  }

  // Bajo. Con `mix` filtra los agudos para seguir la línea dentro de una canción;
  // sin él prueba primero una ventana corta, que reacciona antes.
  function detectBass(buf, sampleRate, { mix = false, minF = 28, maxF = 420 } = {}) {
    if (mix) {
      let y = buf.subarray(buf.length - 10240); // el sobrante absorbe el arranque del filtro
      for (const q of [0.54, 1.31]) y = lowpass(y, sampleRate, 200, q); // Butterworth de 4º orden
      return detectPitch(y.subarray(y.length - 8192), sampleRate, minF, maxF);
    }
    const quick = detectPitch(buf.subarray(buf.length - 4096), sampleRate, minF, maxF);
    if (quick && quick.clarity > 0.93 && quick.freq > 60) return quick;
    return detectPitch(buf.subarray(buf.length - 8192), sampleRate, minF, maxF);
  }

  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const p = i + k, q = p + len / 2;
          const vr = re[q] * cr - im[q] * ci;
          const vi = re[q] * ci + im[q] * cr;
          re[q] = re[p] - vr; im[q] = im[p] - vi;
          re[p] += vr; im[p] += vi;
          const t = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = t;
        }
      }
    }
  }

  // Energía por clase de nota (Do..Si), descontando los armónicos de cada fundamental.
  function computeChroma(buf, sampleRate) {
    const n = buf.length;
    const re = new Float64Array(n), im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] = buf[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
    fft(re, im);
    const hz = sampleRate / n;
    const lo = Math.floor(38 / hz), hi = Math.min(Math.ceil(2100 / hz), n / 2 - 2);
    const mag = new Float64Array(hi + 2);
    let max = 0;
    for (let k = lo - 1; k <= hi + 1; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
      if (mag[k] > max) max = mag[k];
    }
    const peaks = [];
    for (let k = lo; k <= hi; k++) {
      if (mag[k] > max * 0.05 && mag[k] > mag[k - 1] && mag[k] >= mag[k + 1]) {
        const a = mag[k - 1], b = mag[k], c = mag[k + 1];
        const d = a - 2 * b + c;
        const shift = d !== 0 ? (0.5 * (a - c)) / d : 0;
        peaks.push({ f: (k + shift) * hz, amp: b, left: b });
      }
    }
    for (const p of peaks) {
      if (p.left <= 0) continue;
      for (let h = 2; h <= 10; h++) {
        for (const q of peaks) {
          if (Math.abs(q.f / (p.f * h) - 1) < 0.02) q.left -= p.amp * Math.pow(0.8, h - 2);
        }
      }
    }
    const chroma = new Array(12).fill(0);
    let bass = null;
    const strongest = Math.max(0, ...peaks.map((p) => p.left));
    for (const p of peaks) {
      if (p.left <= 0) continue;
      const pc = ((Math.round(freqToMidi(p.f)) % 12) + 12) % 12;
      chroma[pc] += p.left;
      if (bass === null && p.left > strongest * 0.2) bass = pc;
    }
    const top = Math.max(...chroma);
    if (top > 0) for (let i = 0; i < 12; i++) chroma[i] /= top;
    return { chroma, bass };
  }

  const CHORDS = [
    { suffix: '', name: 'mayor', iv: [0, 4, 7] },
    { suffix: 'm', name: 'menor', iv: [0, 3, 7] },
    { suffix: '7', name: 'séptima', iv: [0, 4, 7, 10] },
    { suffix: 'maj7', name: 'séptima mayor', iv: [0, 4, 7, 11] },
    { suffix: 'm7', name: 'menor séptima', iv: [0, 3, 7, 10] },
    { suffix: 'sus2', name: 'suspendido 2', iv: [0, 2, 7] },
    { suffix: 'sus4', name: 'suspendido 4', iv: [0, 5, 7] },
    { suffix: 'dim', name: 'disminuido', iv: [0, 3, 6] },
    { suffix: 'aug', name: 'aumentado', iv: [0, 4, 8] },
    { suffix: '5', name: 'quinta (power chord)', iv: [0, 7] },
  ];

  function matchChord(chroma, bass) {
    if (chroma.filter((v) => v > 0.25).length < 2) return null;
    const norm = Math.hypot(...chroma);
    let best = null;
    for (let r = 0; r < 12; r++) {
      for (const type of CHORDS) {
        const tones = type.iv.map((i) => (r + i) % 12);
        if (tones.some((t) => chroma[t] < 0.15)) continue;
        let dot = 0;
        for (const t of tones) dot += chroma[t];
        let score = dot / (norm * Math.sqrt(tones.length));
        if (bass === r) score += 0.05;
        if (type.suffix.startsWith('sus') || type.suffix === 'aug') score -= 0.02;
        if (!best || score > best.score) best = { root: r, type, tones, score, bass };
      }
    }
    return best && best.score > 0.72 ? best : null;
  }

  const api = { midiToFreq, freqToMidi, rms, detectPitch, detectBass, computeChroma, matchChord, CHORDS };
  if (typeof module !== 'undefined') module.exports = api;
  else root.DSP = api;
})(this);
