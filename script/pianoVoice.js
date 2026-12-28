// Piano sound for 簡譜 playback (song pages and both editors), synthesised here: no samples.
//
// Each key is rendered once into an AudioBuffer: slightly stretched partials, two strings a
// hair apart, high partials dying first, and a soft hammer knock. Notes ring like held keys and
// are damped when they end. A quiet octave below fills out the single melody line, and a small
// room is added on the way out.
//
//   var piano = pianoVoice.create(audioCtx);
//   piano.play(midi, startTime, seconds);  piano.stop();
//   pianoVoice.octaveShift([{midi, dur}]) -> -12 | 0 | 12, to keep a song in a singing range
var pianoVoice = (function () {
  var RATE = 22050;             // plenty for partials up to 9 kHz, half the work on phones
  var SECONDS = 6;
  var LEVEL = 0.58;
  var OCTAVE_BELOW = 0.38;
  var RELEASE = 0.11;           // damper time constant
  var samples = {};             // midi -> Float32Array

  function render(midi) {
    if (samples[midi]) return samples[midi];
    var f = 440 * Math.pow(2, (midi - 69) / 12);
    var size = Math.floor(RATE * SECONDS);
    var out = new Float32Array(size);
    var stretch = 0.00035 * Math.pow(2, (midi - 60) / 12);
    var ring = 4.4 * Math.pow(2, -(midi - 60) / 20);
    for (var n = 1; n <= 28; n++) {
      var fn = n * f * Math.sqrt(1 + stretch * n * n);
      if (fn > 9000) break;
      // hammer at about 1/8 of the string; felt softens the high partials
      var amp = (0.25 + 0.75 * Math.abs(Math.sin(Math.PI * n / 8.3)) / Math.sin(Math.PI / 8.3)) / n * Math.exp(-(fn - f) / 1150);
      if (amp < 0.0004) continue;
      addPartial(out, fn, amp * 0.62, ring / (1 + 0.22 * (n - 1)), n * 1.7);
      addPartial(out, fn * 1.0005, amp * 0.38, 1.5 * ring / (1 + 0.22 * (n - 1)), n * 1.7 + 0.5);
    }
    // the knock: low-passed noise, gone in a few hundredths of a second
    var seed = midi * 7919 + 1, low = 0;
    for (var k = 0; k < RATE * 0.06; k++) {
      seed = (seed * 16807) % 2147483647;
      low += 0.12 * (seed / 1073741823.5 - 1 - low);
      out[k] += 0.12 * low * Math.exp(-k / (RATE * 0.012));
    }
    var rise = Math.floor(RATE * 0.005), fall = Math.floor(RATE * 0.3), peak = 0, i;
    for (i = 0; i < rise; i++) out[i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / rise);
    for (i = 0; i < fall; i++) out[size - 1 - i] *= i / fall;
    for (i = 0; i < size; i++) peak = Math.max(peak, Math.abs(out[i]));
    for (i = 0; i < size; i++) out[i] /= peak;
    return (samples[midi] = out);
  }

  // A decaying sine, by recurrence: quick first drop, then a long tail.
  function addPartial(out, freq, amp, ring, phase) {
    var w = 2 * Math.PI * freq / RATE;
    var c = 2 * Math.cos(w), a = Math.sin(phase - w), b = Math.sin(phase - 2 * w);
    var fast = amp * 0.42, slow = amp * 0.58;
    var df = Math.exp(-1 / (RATE * ring * 0.2)), ds = Math.exp(-1 / (RATE * ring));
    for (var i = 0; i < out.length; i++) {
      var s = c * a - b;
      b = a;
      a = s;
      out[i] += s * (fast + slow);
      fast *= df;
      slow *= ds;
      if (slow < 0.00006) break;
    }
  }

  function room(ctx) {
    var size = Math.floor(ctx.sampleRate * 1.5);
    var buf = ctx.createBuffer(2, size, ctx.sampleRate);
    for (var ch = 0; ch < 2; ch++) {
      var data = buf.getChannelData(ch), low = 0;
      for (var i = 0; i < size; i++) {
        low += 0.25 * (Math.random() * 2 - 1 - low);
        data[i] = low * Math.exp(-i / (ctx.sampleRate * 0.33));
      }
    }
    return buf;
  }

  function create(ctx) {
    var buffers = {};
    var playing = [];
    var input = ctx.createGain();
    var warm = ctx.createBiquadFilter();
    warm.type = 'lowshelf';
    warm.frequency.value = 220;
    warm.gain.value = 3;
    var soft = ctx.createBiquadFilter();
    soft.type = 'highshelf';
    soft.frequency.value = 3200;
    soft.gain.value = -5;
    var wet = ctx.createGain();
    wet.gain.value = 0.22;
    var hall = ctx.createConvolver();
    hall.buffer = room(ctx);
    var limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -10;
    limit.knee.value = 10;
    limit.ratio.value = 4;
    limit.attack.value = 0.004;
    limit.release.value = 0.2;
    input.connect(warm);
    warm.connect(soft);
    soft.connect(limit);
    soft.connect(hall);
    hall.connect(wet);
    wet.connect(limit);
    limit.connect(ctx.destination);

    function buffer(midi) {
      if (!buffers[midi]) {
        var data = render(midi);
        buffers[midi] = ctx.createBuffer(1, data.length, RATE);
        buffers[midi].getChannelData(0).set(data);
      }
      return buffers[midi];
    }

    function key(midi, t0, dur, level) {
      var src = ctx.createBufferSource();
      src.buffer = buffer(midi);
      var gain = ctx.createGain();
      gain.gain.setValueAtTime(level, t0);
      gain.gain.setTargetAtTime(0, t0 + dur, RELEASE);
      src.connect(gain);
      gain.connect(input);
      src.start(t0);
      src.stop(t0 + dur + RELEASE * 7);
      var voice = { src: src, gain: gain };
      playing.push(voice);
      src.onended = function () {
        var at = playing.indexOf(voice);
        if (at >= 0) playing.splice(at, 1);
        gain.disconnect();
      };
    }

    function play(midi, t0, dur) {
      dur = Math.max(dur, 0.05);
      key(midi, t0, dur, LEVEL);
      key(midi - 12, t0, dur, LEVEL * OCTAVE_BELOW);
    }

    function stop() {
      var now = ctx.currentTime;
      playing.splice(0).forEach(function (v) {
        v.src.onended = null;
        try {
          v.gain.gain.cancelScheduledValues(now);
          v.gain.gain.setTargetAtTime(0, now, 0.03);
          v.src.stop(now + 0.25);
        } catch (e) { /* already stopped */ }
      });
    }

    return { play: play, stop: stop };
  }

  // 1 = A or B♭ is written the same whether a song lies above or below it: move a song whose
  // average note is too high (shrill) or too low by an octave.
  function octaveShift(notes) {
    var sum = 0, time = 0;
    notes.forEach(function (n) { sum += n.midi * n.dur; time += n.dur; });
    if (!time) return 0;
    var mean = sum / time;
    return mean > 72 ? -12 : mean < 56 ? 12 : 0;
  }

  // Compute the sounds of these notes (and the octave below) now.
  function prepare(midis) {
    midis.forEach(function (m) { render(m); render(m - 12); });
  }

  return { create: create, prepare: prepare, octaveShift: octaveShift };
})();
