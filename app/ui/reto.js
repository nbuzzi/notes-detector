// Reto: pide una nota y mide cuánto se tarda en tocarla. Sin dependencias de la pantalla.
(function (root) {
  const NATURALS = [0, 2, 4, 5, 7, 9, 11];

  // open: nota MIDI de la cuerda al aire elegida, o null si vale cualquier posición y octava.
  function createReto({ naturalsOnly = true, open = null, random = Math.random } = {}) {
    const state = { target: null, score: 0, streak: 0, skipped: 0, lastMs: null, totalMs: 0, since: 0 };
    let heardPc = null;

    function next(now) {
      const previous = state.target && state.target.pc;
      // Nunca repite la anterior ni la que está sonando: se daría por acertada sola.
      const pool = (naturalsOnly ? NATURALS : [...Array(12).keys()]).filter((pc) => pc !== previous && pc !== heardPc);
      const pc = pool[Math.floor(random() * pool.length)];
      // En una cuerda concreta la nota es única entre el aire y el traste 11.
      const midi = open === null ? null : open + ((pc - (open % 12) + 12) % 12);
      state.target = { pc, midi };
      state.since = now;
    }

    return {
      state,
      start: next,
      // Devuelve true si la nota que suena es la pedida.
      heard(midi, now) {
        heardPc = midi % 12;
        const t = state.target;
        if (!t || (t.midi === null ? heardPc !== t.pc : midi !== t.midi)) return false;
        state.lastMs = now - state.since;
        state.totalMs += state.lastMs;
        state.score++;
        state.streak++;
        next(now);
        return true;
      },
      silence() { heardPc = null; },
      skip(now) {
        state.streak = 0;
        state.skipped++;
        next(now);
      },
      average: () => (state.score ? state.totalMs / state.score : null),
    };
  }

  const api = { createReto, NATURALS };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Reto = api;
})(this);
