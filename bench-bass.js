// Mide la detección de bajo en condiciones realistas. Uso: node bench-bass.js
const D = require('./dsp.js');
const SR = 48000;
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;

// Cuerda de bajo: armónicos con distintos pesos, leve inarmonicidad y caída.
function pluck(out, midi, amps, start = 0, gain = 0.25) {
  const f = D.midiToFreq(midi);
  amps.forEach((a, k) => {
    const h = k + 1, fh = f * h * Math.sqrt(1 + 0.00008 * h * h), ph = rnd() * 3;
    for (let i = start; i < out.length; i++) {
      const t = (i - start) / SR;
      out[i] += gain * a * Math.exp(-t * (0.6 + 0.5 * k)) * Math.sin(2 * Math.PI * fh * t + ph);
    }
  });
}
const TONES = {
  redondo: [1, 0.5, 0.25, 0.12, 0.06],
  'fundamental débil': [0.25, 1, 0.6, 0.3, 0.2, 0.1],
  brillante: [0.5, 0.8, 1, 0.7, 0.5, 0.4, 0.3, 0.2],
};
const noise = (out, a) => { for (let i = 0; i < out.length; i++) out[i] += a * rnd(); };

// Acompañamiento: acorde de guitarra, voz y golpes de batería.
function band(out) {
  for (const m of [55, 60, 64, 67]) pluck(out, m, [1, 0.5, 0.3, 0.2], 0, 0.07);
  pluck(out, 71, [1, 0.4, 0.2], 0, 0.08);
  for (let s = 2000; s < out.length; s += 6000)
    for (let i = 0; i < 1500 && s + i < out.length; i++) out[s + i] += 0.2 * rnd() * Math.exp(-i / 300);
}

module.exports = function bench(detect) {
  seed = 1;
  const result = {};
  const run = (label, build, mix) => {
    let ok = 0, n = 0;
    for (let m = 28; m <= 60; m++) {
      const buf = new Float32Array(16384);
      build(buf, m);
      const p = detect(buf, mix);
      n++;
      if (p && Math.round(D.freqToMidi(p.freq)) === m) ok++;
    }
    result[label] = `${ok}/${n}`;
  };
  for (const [name, amps] of Object.entries(TONES)) run(name, (b, m) => { pluck(b, m, amps); noise(b, 0.004); });
  run('con ruido fuerte', (b, m) => { pluck(b, m, TONES['fundamental débil']); noise(b, 0.08); });
  run('dentro de una canción', (b, m) => { pluck(b, m, TONES.redondo); band(b); }, true);

  // Tiempo desde el ataque hasta la primera lectura correcta.
  for (const m of [28, 33, 40, 48]) {
    const long = new Float32Array(48000);
    pluck(long, m, TONES.redondo, 16384);
    let ms = null;
    for (let t = 480; t <= 24000 && ms === null; t += 480) {
      const p = detect(long.subarray(t, t + 16384), false);
      if (p && Math.round(D.freqToMidi(p.freq)) === m) ms = Math.round((t / SR) * 1000);
    }
    result[`reacción nota ${m}`] = ms === null ? 'nunca' : `${ms} ms`;
  }
  return result;
};

if (require.main === module) {
  // Igual que la app: usa detectBass si existe.
  const detect = (buf, mix) => {
    const p = D.detectBass ? D.detectBass(buf, SR, { mix })
      : D.detectPitch(buf.subarray(buf.length - 8192), SR, 28, 420);
    return p && p.clarity > (mix && D.detectBass ? 0.6 : 0.8) ? p : null;
  };
  console.table(module.exports(detect));
}
