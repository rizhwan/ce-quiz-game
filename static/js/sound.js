// ── Quizzy Sound Engine (Web Audio API — no files needed) ──────────────
const Sound = (() => {
  let ctx = null;
  let muted = localStorage.getItem('quizzy_muted') === 'true';

  function getCtx() {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function play(fn) {
    if (muted) return;
    try { fn(getCtx()); } catch (e) {}
  }

  // ── Primitive builders ──────────────────────────────────────────────
  function tone(ctx, freq, type, startTime, duration, gainVal = 0.3) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);
    gain.gain.setValueAtTime(gainVal, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
    osc.start(startTime);
    osc.stop(startTime + duration);
  }

  function noise(ctx, startTime, duration, gainVal = 0.15) {
    const bufSize = ctx.sampleRate * duration;
    const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    src.connect(gain);
    gain.connect(ctx.destination);
    gain.gain.setValueAtTime(gainVal, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
    src.start(startTime);
    src.stop(startTime + duration);
  }

  // ── Sound library ───────────────────────────────────────────────────

  // Timer tick (normal)
  function tick() {
    play(ctx => {
      const t = ctx.currentTime;
      tone(ctx, 800, 'sine', t, 0.05, 0.08);
    });
  }

  // Timer tick (urgent — last 5 seconds)
  function tickUrgent() {
    play(ctx => {
      const t = ctx.currentTime;
      tone(ctx, 1200, 'square', t, 0.06, 0.12);
    });
  }

  // Clicking an answer
  function answerClick() {
    play(ctx => {
      const t = ctx.currentTime;
      tone(ctx, 500, 'sine', t, 0.08, 0.15);
      tone(ctx, 700, 'sine', t + 0.04, 0.06, 0.08);
    });
  }

  // Correct answer ✅
  function correct() {
    play(ctx => {
      const t = ctx.currentTime;
      // Happy ascending arpeggio C-E-G-C
      [[523, 0], [659, 0.1], [784, 0.2], [1047, 0.3]].forEach(([freq, delay]) => {
        tone(ctx, freq, 'sine', t + delay, 0.25, 0.25);
      });
    });
  }

  // Wrong answer ❌
  function wrong() {
    play(ctx => {
      const t = ctx.currentTime;
      tone(ctx, 300, 'sawtooth', t, 0.15, 0.2);
      tone(ctx, 220, 'sawtooth', t + 0.1, 0.2, 0.15);
      noise(ctx, t, 0.25, 0.1);
    });
  }

  // Countdown beep (3, 2, 1)
  function countdownBeep() {
    play(ctx => {
      const t = ctx.currentTime;
      tone(ctx, 660, 'sine', t, 0.15, 0.25);
    });
  }

  // GO! beep (higher)
  function countdownGo() {
    play(ctx => {
      const t = ctx.currentTime;
      tone(ctx, 880, 'sine', t, 0.05, 0.3);
      tone(ctx, 1100, 'sine', t + 0.06, 0.05, 0.3);
      tone(ctx, 1320, 'sine', t + 0.12, 0.2, 0.3);
    });
  }

  // Question reveal / transition
  function questionReveal() {
    play(ctx => {
      const t = ctx.currentTime;
      tone(ctx, 440, 'sine', t, 0.06, 0.15);
      tone(ctx, 550, 'sine', t + 0.05, 0.06, 0.15);
      tone(ctx, 660, 'sine', t + 0.1, 0.1, 0.15);
    });
  }

  // Points scored
  function points() {
    play(ctx => {
      const t = ctx.currentTime;
      [[880, 0], [1100, 0.07], [1320, 0.14]].forEach(([freq, delay]) => {
        tone(ctx, freq, 'sine', t + delay, 0.1, 0.18);
      });
    });
  }

  // Winner fanfare 🏆
  function fanfare() {
    play(ctx => {
      const t = ctx.currentTime;
      const notes = [
        [523, 0, 0.15], [523, 0.15, 0.15], [523, 0.3, 0.15],
        [523, 0.45, 0.3], [415, 0.45, 0.3], [466, 0.45, 0.3],
        [523, 0.75, 0.6],
      ];
      notes.forEach(([freq, delay, dur]) => {
        tone(ctx, freq, 'triangle', t + delay, dur, 0.3);
      });
      // Bass
      [[130, 0.75, 0.6], [165, 0.75, 0.6]].forEach(([freq, delay, dur]) => {
        tone(ctx, freq, 'sine', t + delay, dur, 0.2);
      });
    });
  }

  // ── Mute toggle ─────────────────────────────────────────────────────
  function toggleMute() {
    muted = !muted;
    localStorage.setItem('quizzy_muted', muted);
    updateMuteBtn();
    return muted;
  }

  function isMuted() { return muted; }

  function updateMuteBtn() {
    const btn = document.getElementById('mute-btn');
    if (btn) btn.textContent = muted ? '🔇' : '🔊';
  }

  // Init mute button state on load
  document.addEventListener('DOMContentLoaded', updateMuteBtn);

  return { tick, tickUrgent, answerClick, correct, wrong, countdownBeep, countdownGo, questionReveal, points, fanfare, toggleMute, isMuted, updateMuteBtn };
})();
