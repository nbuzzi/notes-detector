(() => {
  const $ = (id) => document.getElementById(id);
  const NAMES = {
    letter: ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'],
    letterFlat: ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'],
    latin: ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'],
    latinFlat: ['Do', 'Re♭', 'Re', 'Mi♭', 'Mi', 'Fa', 'Sol♭', 'Sol', 'La♭', 'La', 'Si♭', 'Si'],
  };
  const TUNING = { guitar: [40, 45, 50, 55, 59, 64], bass4: [28, 33, 38, 43], bass5: [23, 28, 33, 38, 43] };
  const RANGE = { guitar: [70, 1400, 4096], bass4: [34, 420, 8192], bass5: [28, 420, 8192] };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const host = window.chrome && window.chrome.webview;

  const ring = new Float32Array(16384);
  let rate = 48000, lastAudio = 0, devices = [];
  let lastSignal = 0, silentHint = false;
  let chromaAvg = new Array(12).fill(0), level = 0, energy = 0;
  let current = null, candidate = '', hits = 0, lastFound = 0, cents = 0, shownCents = 0;
  const particles = [];
  let position = null; // traste probable de la nota actual en el bajo
  // En bajo, "Automático" detecta notas: los acordes aparecían por ruido o resonancias.
  const isBass = () => $('instrument').value !== 'guitar' || $('mode').value === 'bassline';
  let reto = null, record = Number(localStorage.getItem('retoRecord')) || 0;
  const detectMode = () => (reto ? 'note' : $('mode').value === 'auto' && isBass() ? 'note' : $('mode').value);

  const push = (block) => {
    const n = Math.min(block.length, ring.length);
    ring.copyWithin(0, n);
    ring.set(block.subarray(block.length - n), ring.length - n);
    lastAudio = performance.now();
  };
  const name = (pc) => NAMES[$('notation').value][pc];
  const hue = (pc) => (pc * 7 % 12) * 30; // color según el círculo de quintas

  // ---------- Fuentes de audio ----------
  function fillDevices(list) {
    devices = list;
    const select = $('device');
    const saved = localStorage.getItem('source');
    select.innerHTML = '';
    for (const [label, output] of [['Entradas (micrófono / interfaz)', false], ['Salidas (lo que suena en la PC)', true]]) {
      const group = document.createElement('optgroup');
      group.label = label;
      for (const d of list.filter((x) => x.output === output)) {
        group.append(new Option(d.name + (d.def ? ' (predeterminado)' : ''), d.id));
      }
      select.append(group);
    }
    select.append(new Option('Demostración (sin audio real)', 'demo'));
    const fallback = list.find((d) => d.output && d.def) || list.find((d) => d.def);
    select.value = [saved, fallback && fallback.id].find((id) => id && list.some((d) => d.id === id)) || 'demo';
    if (location.search.includes('demo')) select.value = 'demo';
    start();
  }

  function start() {
    const id = $('device').value;
    ring.fill(0);
    $('status').textContent = '';
    lastSignal = performance.now();
    silentHint = false;
    if (host) host.postMessage(id === 'demo' ? { type: 'stop' } : { type: 'start', id });
  }

  if (host) {
    host.addEventListener('message', ({ data: m }) => {
      if (m.type === 'devices') fillDevices(m.devices);
      else if (m.type === 'error') $('status').textContent = m.message;
      else if (m.type === 'audio' && m.id === $('device').value) {
        const bin = atob(m.data), bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        rate = m.rate;
        push(new Float32Array(bytes.buffer));
      }
    });
    host.postMessage({ type: 'list' });
  } else fillDevices([]);

  // Demostración: alterna acordes y notas sintéticas.
  const DEMO = [[45, 52, 57, 60, 64], [41, 48, 53, 57, 60], [48, 52, 55, 60, 64], [43, 47, 50, 55, 59], [40], [45], [48], [52]];
  let demoClock = 0;
  setInterval(() => {
    if ($('device').value !== 'demo') return;
    const notes = DEMO[Math.floor(demoClock / (rate * 2)) % DEMO.length];
    const block = new Float32Array(1920);
    for (let i = 0; i < block.length; i++) {
      const t = (demoClock + i) / rate;
      const env = Math.exp(-(t % 2) * 0.8);
      for (const m of notes) {
        const f = DSP.midiToFreq(m);
        for (let h = 1; h <= 5; h++) block[i] += (0.09 * env / (h * h * 0.5 + 0.5)) * Math.sin(2 * Math.PI * f * h * t);
      }
    }
    demoClock += block.length;
    push(block);
  }, 40);

  // ---------- Análisis ----------
  function analyse() {
    // La captura de una salida no entrega datos cuando no suena nada.
    if (performance.now() - lastAudio > 200) push(new Float32Array(2400)), (lastAudio = 0);
    const mode = detectMode(), mix = mode === 'bassline';
    const instrument = mix && $('instrument').value === 'guitar' ? 'bass4' : $('instrument').value;
    const [minF, maxF, size] = RANGE[instrument];
    level = DSP.rms(ring.subarray(ring.length - 2048));
    const gate = 0.03 * Math.pow(10, -$('sens').value / 40); // de 0.03 a 0.0001
    watchSilence(gate);
    let found = null;
    if (level > gate) {
      const { chroma, bass } = DSP.computeChroma(ring, rate);
      chromaAvg = chromaAvg.map((v, i) => v * 0.5 + chroma[i] * 0.5);
      const chord = mode === 'auto' || mode === 'chord' ? DSP.matchChord(chromaAvg, bass) : null;
      if (chord) {
        found = { type: 'chord', key: `c${chord.root}${chord.type.suffix}`, chord };
      } else if (mode !== 'chord') {
        const p = isBass()
          ? DSP.detectBass(ring, rate, { mix, minF, maxF })
          : DSP.detectPitch(ring.subarray(ring.length - size), rate, minF, maxF);
        if (p && p.clarity > (mix ? 0.6 : 0.8)) {
          const exact = DSP.freqToMidi(p.freq), midi = Math.round(exact);
          cents = (exact - midi) * 100;
          found = { type: 'note', key: `n${midi}`, midi, freq: p.freq };
        }
      }
    } else chromaAvg = chromaAvg.map((v) => v * 0.8);

    // Exige lecturas repetidas; más en acordes, porque en cada cambio se mezclan dos.
    if (found) {
      lastFound = performance.now();
      hits = found.key === candidate ? hits + 1 : 1;
      candidate = found.key;
      if (hits >= (found.type === 'chord' ? 5 : mix ? 3 : 2)) {
        const changed = !current || current.key !== found.key;
        current = found;
        if (changed) position = pickPosition();
        render();
        if (changed) announce();
        if (reto && current.type === 'note' && reto.heard(current.midi, performance.now())) celebrate();
      }
    } else if (performance.now() - lastFound > 800) {
      current = null; candidate = '';
      reto?.silence();
      $('kind').textContent = 'escuchando';
    }
    $('big').style.opacity = current ? 1 : 0.3;
  }

  // Si la fuente elegida no recibe nada, explica qué cambiar.
  function watchSilence(gate) {
    const device = devices.find((d) => d.id === $('device').value);
    if (level > gate) {
      lastSignal = performance.now();
      if (silentHint) $('status').textContent = '';
      silentHint = false;
    } else if (device && !$('status').textContent && performance.now() - lastSignal > 4000) {
      silentHint = true;
      $('status').textContent = `No llega sonido de «${device.name}». ` + (device.output
        ? 'Elegí en Fuente la salida por donde estás escuchando.'
        : 'Para un video o un tema de la PC, elegí en Fuente una de las Salidas.');
    }
  }

  function label(item = current) {
    if (item.type === 'note') return name(item.midi % 12);
    const { root, type, bass, tones } = item.chord;
    return name(root) + type.suffix + (bass !== root && tones.includes(bass) ? '/' + name(bass) : '');
  }
  const mainPc = () => (current.type === 'note' ? current.midi % 12 : current.chord.root);

  // De las posiciones posibles, la más cercana a la anterior y hacia la cejuela.
  function pickPosition() {
    if (current.type !== 'note' || !isBass()) return null;
    const strings = TUNING[$('instrument').value] || TUNING.bass4;
    let best = null;
    strings.forEach((open, s) => {
      const fret = current.midi - open;
      if (fret < 0 || fret > 15) return;
      const cost = fret + (position ? Math.abs(fret - position.fret) * 2 + Math.abs(s - position.s) : 0);
      if (!best || cost < best.cost) best = { s, fret, cost, open };
    });
    return best;
  }

  function render() {
    document.documentElement.style.setProperty('--hue', hue(mainPc()));
    $('big').textContent = label();
    if (current.type === 'note') {
      // Muestra además el nombre en el otro sistema, respetando sostenidos o bemoles.
      const [family, flat] = [$('notation').value.startsWith('latin') ? 'letter' : 'latin', $('notation').value.endsWith('Flat')];
      const other = family + (flat ? 'Flat' : '');
      const c = Math.round(cents);
      $('kind').textContent = 'nota';
      $('sub').textContent = `${NAMES[other][current.midi % 12]}${Math.floor(current.midi / 12) - 1} · ${current.freq.toFixed(1)} Hz · ` +
        (Math.abs(c) <= 5 ? 'afinada' : `${c > 0 ? '+' : ''}${c} cents`);
      if (position) $('kind').textContent = `cuerda ${name(position.open % 12)} · ${position.fret ? 'traste ' + position.fret : 'al aire'}`;
    } else {
      $('kind').textContent = 'acorde';
      $('sub').textContent = `${current.chord.type.name} · ${current.chord.tones.map(name).join(' – ')}`;
    }
  }

  function announce() {
    const big = $('big');
    big.classList.remove('pop');
    void big.offsetWidth;
    big.classList.add('pop');
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.style.setProperty('--h', hue(mainPc()));
    chip.textContent = label();
    chip.item = current;
    $('history').prepend(chip);
    while ($('history').children.length > 24) $('history').lastChild.remove();
    burst(14);
  }

  function burst(count) {
    if (reduced) return;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, s = 1.5 + Math.random() * 3;
      particles.push({ x: 0, y: 0, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1, hue: hue(mainPc()),
        glyph: '♪♫♩♬'[i % 4], size: 16 + Math.random() * 18, spin: Math.random() * 6 });
    }
  }

  // ---------- Reto ----------
  function newReto() {
    const open = $('retoString').value === '' ? null : Number($('retoString').value);
    reto = Reto.createReto({ naturalsOnly: $('retoNotes').value === 'natural', open });
    reto.start(performance.now());
    showReto();
  }

  function fillStrings() {
    const select = $('retoString'), strings = TUNING[$('instrument').value];
    select.innerHTML = '';
    select.append(new Option('Cualquiera', ''));
    for (const open of [...strings].reverse()) select.append(new Option(name(open % 12), open));
  }

  function showReto() {
    if (!reto) return;
    const { target, score, streak, lastMs } = reto.state;
    $('retoTarget').textContent = name(target.pc);
    $('reto').style.setProperty('--target', hue(target.pc));
    const secs = (ms) => (ms === null ? '–' : (ms / 1000).toFixed(1) + ' s');
    $('retoStats').textContent = `Aciertos ${score} · Racha ${streak} (récord ${record}) · Último ${secs(lastMs)} · Promedio ${secs(reto.average())}`;
    const device = devices.find((d) => d.id === $('device').value);
    $('retoWarn').textContent = device && device.output
      ? 'Estás escuchando una salida: para el reto elegí en Fuente la entrada de tu instrumento.' : '';
  }

  function celebrate() {
    if (reto.state.streak > record && $('device').value !== 'demo') {
      record = reto.state.streak;
      localStorage.setItem('retoRecord', record);
    }
    showReto();
    $('reto').classList.remove('hit');
    void $('reto').offsetWidth;
    $('reto').classList.add('hit');
    burst(30);
  }

  // Con "Pista", anillos en el diapasón donde está la nota pedida.
  function drawHint(g, strings, x, sy, r) {
    if (!reto || !$('retoHint').checked) return;
    const { pc, midi } = reto.state.target;
    g.strokeStyle = `hsl(${hue(pc)},95%,70%)`;
    g.lineWidth = 3;
    strings.forEach((open, s) => {
      for (let f = 0; f <= 15; f++) {
        if (midi === null ? (open + f) % 12 !== pc : open !== Number($('retoString').value) || open + f !== midi) continue;
        g.beginPath();
        g.arc(x(f), sy(s), r, 0, Math.PI * 2);
        g.stroke();
      }
    });
  }

  $('retoBtn').addEventListener('click', () => {
    const on = !reto;
    $('retoBtn').setAttribute('aria-pressed', on);
    $('reto').hidden = !on;
    current = null; candidate = ''; position = null;
    if (on) { fillStrings(); newReto(); } else reto = null;
  });
  $('retoNotes').addEventListener('change', newReto);
  $('retoString').addEventListener('change', newReto);
  $('retoSkip').addEventListener('click', () => { reto.skip(performance.now()); showReto(); });
  $('instrument').addEventListener('change', () => { if (reto) { fillStrings(); newReto(); } });
  $('notation').addEventListener('change', () => {
    if (!reto) return;
    const chosen = $('retoString').value;
    fillStrings();
    $('retoString').value = chosen;
    showReto();
  });
  $('device').addEventListener('change', showReto);

  // ---------- Dibujo ----------
  function fit(canvas) {
    const dpr = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    return [g, w, h];
  }

  function drawStage(t) {
    const [g, w, h] = fit($('stage'));
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) * 0.37;
    energy += (Math.min(1, level * 8) - energy) * 0.2;
    const mainHue = current ? hue(mainPc()) : 255;

    const glow = g.createRadialGradient(cx, cy, 0, cx, cy, R * (1.3 + energy * 0.5));
    glow.addColorStop(0, `hsla(${mainHue},90%,55%,${0.12 + energy * 0.3})`);
    glow.addColorStop(1, 'transparent');
    g.fillStyle = glow;
    g.fillRect(0, 0, w, h);

    // Onda circular
    g.beginPath();
    for (let i = 0; i <= 240; i++) {
      const a = (i / 240) * Math.PI * 2;
      const s = ring[ring.length - 1 - (i % 240) * 6] || 0;
      const r = R * 0.8 + Math.max(-1, Math.min(1, s * 3)) * R * 0.1;
      g[i ? 'lineTo' : 'moveTo'](cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    g.strokeStyle = `hsla(${mainHue},90%,70%,.55)`;
    g.lineWidth = 2;
    g.stroke();

    // Rueda de las 12 notas: crecen según la energía de cada una.
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let pc = 0; pc < 12; pc++) {
      const a = (pc / 12) * Math.PI * 2 - Math.PI / 2;
      const v = level > 0.0005 ? chromaAvg[pc] : 0;
      const x = cx + Math.cos(a) * R, y = cy + Math.sin(a) * R;
      const on = current && (current.type === 'note' ? current.midi % 12 === pc : current.chord.tones.includes(pc));
      const r = R * (0.085 + v * 0.045 + (on ? 0.02 : 0));
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fillStyle = on ? `hsl(${hue(pc)},85%,55%)` : `hsla(${hue(pc)},60%,45%,${0.18 + v * 0.5})`;
      g.shadowColor = `hsl(${hue(pc)},95%,60%)`;
      g.shadowBlur = on ? 28 : 0;
      g.fill();
      g.shadowBlur = 0;
      g.fillStyle = '#eef0ff';
      g.font = `600 ${Math.max(11, R * 0.065)}px Segoe UI`;
      g.fillText(name(pc), x, y);
    }

    // Afinador
    if (current && current.type === 'note') {
      shownCents += (cents - shownCents) * 0.18;
      // Siempre debajo del texto, aunque la ventana sea baja.
      const y = Math.max(cy + R * 0.52, $('sub').offsetTop + $('sub').offsetHeight + 10), half = R * 0.38;
      g.fillStyle = '#2a2f4d';
      g.fillRect(cx - half, y, half * 2, 4);
      g.fillStyle = '#8b91b5';
      g.fillRect(cx - 1, y - 7, 2, 18);
      g.beginPath();
      g.arc(cx + (shownCents / 50) * half, y + 2, 8, 0, Math.PI * 2);
      g.fillStyle = Math.abs(shownCents) <= 5 ? '#33e0a1' : '#ffd23f';
      g.fill();
    }

    // Notitas que flotan y estallan
    if (!reduced && energy > 0.08 && Math.random() < energy * 0.25) {
      particles.push({ x: (Math.random() - 0.5) * w * 0.8, y: h / 2, vx: (Math.random() - 0.5), vy: -1 - Math.random() * 2,
        life: 1, hue: mainHue, glyph: '♪♫♩♬'[Math.floor(Math.random() * 4)], size: 14 + Math.random() * 16, spin: Math.random() * 6 });
    }
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx; p.y += p.vy; p.vy -= 0.005; p.life -= 0.012;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      g.save();
      g.translate(cx + p.x, cy + p.y);
      g.rotate(Math.sin(t / 300 + p.spin) * 0.4);
      g.globalAlpha = p.life;
      g.fillStyle = `hsl(${p.hue},95%,72%)`;
      g.font = `${p.size}px Segoe UI Symbol`;
      g.fillText(p.glyph, 0, 0);
      g.restore();
    }

    // Instrumentos que se balancean con el volumen
    const amp = reduced ? 0 : energy;
    $('iconL').style.transform = `translateY(-50%) rotate(${-8 + Math.sin(t / 170) * 12 * amp}deg) scale(${1 + amp * 0.12})`;
    $('iconR').style.transform = `translateY(-50%) rotate(${8 - Math.sin(t / 210) * 12 * amp}deg) scale(${1 + amp * 0.12})`;
    $('meter').firstElementChild.style.transform = `scaleX(${Math.min(1, Math.sqrt(level) * 2)})`;
  }

  // Diapasón: marca la nota (misma altura) o las notas del acorde.
  function drawNeck() {
    const [g, w, h] = fit($('neck'));
    const strings = TUNING[$('instrument').value], frets = 15;
    const left = 52, right = 10, top = 14, bottom = 26;
    const fw = (w - left - right) / frets, gap = (h - top - bottom) / (strings.length - 1);
    const sy = (s) => h - bottom - s * gap; // la cuerda grave abajo
    g.font = '11px Segoe UI';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let f = 0; f <= frets; f++) {
      g.fillStyle = f === 0 ? '#eef0ff' : '#3a4066';
      g.fillRect(left + f * fw, top, f === 0 ? 4 : 2, h - top - bottom);
      if (f) {
        g.fillStyle = [3, 5, 7, 9, 12, 15].includes(f) ? '#eef0ff' : '#5b628c';
        g.fillText(f, left + (f - 0.5) * fw, h - 8);
      }
    }
    strings.forEach((open, s) => {
      g.fillStyle = '#6c739c';
      g.fillRect(left, sy(s), w - left - right, 1 + (strings.length - s) * 0.35);
      g.fillStyle = '#8b91b5';
      g.fillText(name(open % 12), 14, sy(s));
      if (!current) return;
      for (let f = 0; f <= frets; f++) {
        const midi = open + f, pc = midi % 12;
        const exact = current.type === 'note' && midi === current.midi;
        const related = current.type === 'note' ? pc === current.midi % 12 : current.chord.tones.includes(pc);
        if (!exact && !related) continue;
        const x = f === 0 ? left - 17 : left + (f - 0.5) * fw;
        const strong = exact || (current.type === 'chord' && pc === current.chord.root);
        g.beginPath();
        const main = position && position.s === s && position.fret === f;
        g.arc(x, sy(s), Math.min(main ? 16 : 11, gap * 0.48), 0, Math.PI * 2);
        g.fillStyle = `hsla(${hue(pc)},85%,55%,${strong || current.type === 'chord' ? 1 : 0.4})`;
        g.fill();
        if (strong) { g.strokeStyle = '#fff'; g.lineWidth = main ? 4 : 2; g.stroke(); }
        g.fillStyle = '#fff';
        g.fillText(name(pc), x, sy(s));
      }
    });
    drawHint(g, strings, (f) => (f === 0 ? left - 17 : left + (f - 0.5) * fw), sy, Math.min(14, gap * 0.5));
  }

  // ---------- Controles ----------
  for (const id of ['instrument', 'mode', 'notation', 'sens']) {
    const el = $(id), saved = localStorage.getItem(id);
    if (saved !== null) el.value = saved;
    el.addEventListener('input', () => {
      localStorage.setItem(id, el.value);
      if (id === 'instrument' || id === 'mode') { position = null; current = null; candidate = ''; }
      if (current) render();
      for (const chip of $('history').children) chip.textContent = label(chip.item);
    });
  }
  $('device').addEventListener('change', () => {
    // Solo se recuerda la fuente elegida a mano.
    localStorage.setItem('source', $('device').value);
    start();
  });
  $('refresh').addEventListener('click', () => (host ? host.postMessage({ type: 'list' }) : null));

  let lastAnalysis = 0;
  (function frame(t) {
    if (t - lastAnalysis > (detectMode() === 'note' && isBass() ? 25 : 60)) { lastAnalysis = t; analyse(); }
    drawStage(t || 0);
    drawNeck();
    requestAnimationFrame(frame);
  })(0);
})();
