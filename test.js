// Prueba la detección con cuerdas sintéticas (fundamental + armónicos). Uso: node test.js
const D = require('./dsp.js');
const SR = 48000;
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function synth(midis, n) {
  const out = new Float32Array(n);
  midis.forEach((m, v) => {
    const f = D.midiToFreq(m);
    for (let h = 1; h <= 6; h++)
      for (let i = 0; i < n; i++) out[i] += (0.2 / (h * h * 0.5 + 0.5)) * Math.sin((2 * Math.PI * f * h * i) / SR + v + h);
  });
  return out;
}

let fail = 0, total = 0;
const check = (label, got, want) => {
  total++;
  if (got !== want) { fail++; console.log(`FALLA ${label}: esperaba ${want}, dio ${got}`); }
};

// Notas: desde Si0 (bajo de 5 cuerdas) hasta Mi6.
for (let m = 23; m <= 88; m++) {
  const p = D.detectPitch(synth([m], 8192), SR);
  check(`nota ${m}`, p && Math.round(D.freqToMidi(p.freq)), m);
}

const chord = (midis) => {
  const { chroma, bass } = D.computeChroma(synth(midis, 16384), SR);
  const c = D.matchChord(chroma, bass);
  return c ? NAMES[c.root] + c.type.suffix : null;
};

const cases = {
  E: [40, 47, 52, 56, 59, 64], A: [45, 52, 57, 61, 64], D: [50, 57, 62, 66],
  G: [43, 47, 50, 55, 59, 67], C: [48, 52, 55, 60, 64], F: [41, 48, 53, 57, 60, 65],
  Em: [40, 47, 52, 55, 59, 64], Am: [45, 52, 57, 60, 64], Dm: [50, 57, 62, 65],
  E7: [40, 47, 50, 56, 59, 64], A7: [45, 52, 55, 61, 64], Cmaj7: [48, 52, 55, 59, 64],
  Am7: [45, 52, 55, 60, 64], Dsus4: [50, 57, 62, 67], E5: [40, 47, 52], A5: [45, 52, 57],
};
for (const [name, midis] of Object.entries(cases)) check(`acorde ${name}`, chord(midis), name);

// Una nota sola no debe leerse como acorde.
for (const m of [28, 33, 40, 45, 52, 57, 64]) check(`nota sola ${m} sin acorde`, chord([m]), null);

// Bajo: ventana adaptativa y línea de bajo debajo de un acorde.
for (let m = 28; m <= 60; m++) {
  const p = D.detectBass(synth([m], 16384), SR);
  check(`bajo ${m}`, p && Math.round(D.freqToMidi(p.freq)), m);
}
for (const m of [28, 33, 36, 40, 43]) {
  const buf = synth([m], 16384), top = synth([60, 64, 67], 16384);
  for (let i = 0; i < buf.length; i++) buf[i] += 0.4 * top[i];
  const p = D.detectBass(buf, SR, { mix: true });
  check(`bajo ${m} bajo un acorde`, p && Math.round(D.freqToMidi(p.freq)), m);
}

// Reto: aciertos, notas que no corresponden, cuerda concreta y repeticiones.
const { createReto, NATURALS } = require('./app/ui/reto.js');
const reto = createReto();
reto.start(0);
for (let i = 0; i < 200; i++) {
  const { pc } = reto.state.target;
  check('reto natural', NATURALS.includes(pc), true);
  check('reto nota errada', reto.heard(36 + ((pc + 1) % 12), i * 1000), false);
  check('reto acierto', reto.heard(36 + pc, i * 1000 + 500), true);
  check('reto no repite', reto.state.target.pc !== pc, true);
}
check('reto puntaje', reto.state.score, 200);
reto.skip(0);
check('reto saltar corta racha', reto.state.streak, 0);
const onString = createReto({ naturalsOnly: false, open: 28 });
onString.start(0);
for (let i = 0; i < 100; i++) {
  const { midi } = onString.state.target;
  check('reto cuerda en rango', midi >= 28 && midi <= 39, true);
  check('reto otra octava no vale', onString.heard(midi + 12, 0), false);
  onString.silence();
  check('reto cuerda acierto', onString.heard(midi, 0), true);
}

console.log(`${total - fail}/${total} correctas`);
process.exit(fail ? 1 : 0);
