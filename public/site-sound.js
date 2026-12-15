// Sound for the creative coding pieces in the full-screen viewer.
//
// In the scrnsvr app the pieces are silent: they emit events
// (Sanctum.emit('structure.event', ...), 'system.phase', 'touch.*') and the
// app's native engine plays them from a per-piece sound profile. On this site
// the piece in the viewer forwards those same events here (see
// work/generative-interactive/site-adaptive.js), and this file plays them with
// Web Audio from the same profiles (sound-profiles.json, written by
// `npm run sync-artworks`).
//
// It is a reading of the profile format, not the app's engine: a pad/drone
// bed that follows the piece's breath, event voices with pitch sets, glides,
// decaying partials and panning, and shared delay and reverb sends.
(function () {
  var PROFILES_URL = '/work/generative-interactive/sound-profiles.json';
  var SITE_LEVEL = 1.5;      // profile levels are tuned for the app's mixer
  var MAX_VOICES = 20;
  var FADE = 0.35;

  var ctx = null, out = null, limiter = null;
  var profiles = null, loading = null;
  var scene = null;
  var muted = false;
  try { muted = localStorage.getItem('site-sound-muted') === '1'; } catch (e) {}

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  // A profile value is either a number or a mapping from an event field.
  function read(spec, payload, fallback) {
    if (typeof spec === 'number') return spec;
    if (!spec || typeof spec !== 'object') return fallback;
    var v = Number(payload && payload[spec.source]);
    if (!isFinite(v)) v = spec.in ? spec.in[0] : 0;
    var i0 = spec.in ? spec.in[0] : 0, i1 = spec.in ? spec.in[1] : 1;
    var t = i1 === i0 ? 0 : clamp((v - i0) / (i1 - i0), 0, 1);
    if (spec.curve === 'log') t = Math.log(1 + 9 * t) / Math.LN10;
    if (!spec.out) return t;
    return spec.out[0] + (spec.out[1] - spec.out[0]) * t;
  }

  function midiHz(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  function impulse(seconds) {
    var rate = ctx.sampleRate, n = Math.floor(rate * clamp(seconds, 0.5, 10));
    var buf = ctx.createBuffer(2, n, rate);
    for (var c = 0; c < 2; c++) {
      var d = buf.getChannelData(c), lp = 0;
      for (var i = 0; i < n; i++) {
        var t = i / n;
        // -60 dB at the end; the tail darkens as it decays.
        var white = Math.random() * 2 - 1;
        var k = 0.25 + 0.6 * t;
        lp = lp * k + white * (1 - k);
        d[i] = lp * Math.pow(10, -3 * t) * Math.min(1, i / (rate * 0.012));
      }
    }
    return buf;
  }

  function ensureContext() {
    if (ctx) return true;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    ctx = new AC();
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -16; limiter.knee.value = 10; limiter.ratio.value = 12;
    limiter.attack.value = 0.004; limiter.release.value = 0.25;
    out = ctx.createGain();
    out.gain.value = muted ? 0 : 1;
    limiter.connect(out); out.connect(ctx.destination);
    return true;
  }

  function loadProfiles() {
    if (profiles) return Promise.resolve(profiles);
    if (!loading) {
      loading = fetch(PROFILES_URL).then(function (r) { return r.ok ? r.json() : {}; })
        .catch(function () { return {}; })
        .then(function (j) { profiles = j; return j; });
    }
    return loading;
  }

  function Scene(profile) {
    var self = this, now = ctx.currentTime;
    this.profile = profile;
    this.voices = 0;
    this.last = {};
    this.touching = false;
    this.breathAt = -1;
    this.nodes = [];

    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.gain.setTargetAtTime((profile.masterGain || 1) * SITE_LEVEL, now, 0.4);
    this.master.connect(limiter);
    this.dry = ctx.createGain(); this.dry.connect(this.master);

    var sends = profile.sends || {};
    this.delayIn = ctx.createGain(); this.delayIn.gain.value = sends.delay ? sends.delay.mix : 0;
    if (sends.delay) {
      var delay = ctx.createDelay(2); delay.delayTime.value = sends.delay.timeSec;
      var fb = ctx.createGain(); fb.gain.value = clamp(sends.delay.feedback, 0, 0.85);
      var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = sends.delay.lowpassHz || 2000;
      this.delayIn.connect(delay); delay.connect(lp); lp.connect(fb); fb.connect(delay); lp.connect(this.master);
    }
    this.reverbIn = ctx.createGain(); this.reverbIn.gain.value = sends.reverb ? sends.reverb.mix : 0;
    if (sends.reverb) {
      var conv = ctx.createConvolver(); conv.buffer = impulse(sends.reverb.decaySec || 5);
      this.reverbIn.connect(conv); conv.connect(this.master);
    }
    this.bus = ctx.createGain();
    this.bus.connect(this.dry); this.bus.connect(this.delayIn); this.bus.connect(this.reverbIn);

    // The bed: sine partials over a base pitch, its level riding the breath.
    var bed = profile.bed;
    if (bed && bed.partials) {
      this.bedGain = ctx.createGain(); this.bedGain.gain.value = 0;
      var tone = this.bedGain;
      if (bed.type === 'pad') {
        tone = ctx.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 2400; tone.Q.value = 0.3;
        tone.connect(this.bedGain);
      }
      this.bedGain.connect(this.bus);
      bed.partials.forEach(function (p) {
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = bed.baseHz * p.ratio; g.gain.value = p.gain;
        o.connect(g); g.connect(tone); o.start();
        self.nodes.push(o);
      });
      this.bedTimer = setInterval(function () { self.freeRun(); }, 100);
      this.setBed(0.5);
    }
  }

  Scene.prototype.setBed = function (breath) {
    var bed = this.profile.bed;
    if (!this.bedGain || this.dead) return;
    var r = bed.gainRange || [0, 0.03];
    var level = r[0] + (r[1] - r[0]) * clamp(breath, 0, 1) + (this.touching ? (bed.touchGain || 0) : 0);
    this.bedGain.gain.setTargetAtTime(level, ctx.currentTime, Math.max(0.05, (bed.rampSec || 1) / 3));
  };

  // Without a breath from the piece (or when it stops arriving) the bed
  // swells on its own slow cycle.
  Scene.prototype.freeRun = function () {
    var bed = this.profile.bed, t = ctx.currentTime;
    if (bed.follows && this.breathAt >= 0 && t - this.breathAt < 0.6) return;
    this.setBed(0.5 + 0.5 * Math.sin(2 * Math.PI * (bed.freeRunHz || 0.05) * t));
  };

  Scene.prototype.phase = function (payload) {
    var bed = this.profile.bed, t = ctx.currentTime;
    if (!bed || !bed.follows || !payload) return;
    var key = bed.follows.split('.').pop();
    var v = Number(payload[key]);
    if (!isFinite(v)) return;
    if (t - this.breathAt < 0.05) return; // pieces emit every frame
    this.breathAt = t;
    this.setBed(v);
  };

  Scene.prototype.touch = function (down) {
    this.touching = down;
    if (!this.profile.bed || !this.profile.bed.follows) this.freeRun();
  };

  Scene.prototype.event = function (payload) {
    var spec = payload && this.profile.events && this.profile.events[payload.kind];
    if (!spec || this.dead) return;
    var t = ctx.currentTime;
    if (t - (this.last[payload.kind] || -1e9) < (spec.minIntervalSec || 0)) return;
    if (this.voices >= MAX_VOICES) return;
    this.last[payload.kind] = t;
    this.voice(spec, payload, t + 0.005);
  };

  Scene.prototype.voice = function (spec, payload, t0) {
    var self = this;
    var set = spec.pitchSet || [57];
    var idx = spec.mapToPitch ? Math.round(read({ in: spec.mapToPitch.in, source: spec.mapToPitch.source }, payload, 0) * (set.length - 1)) : 0;
    var hz = midiHz(set[clamp(idx, 0, set.length - 1)]);
    if (spec.pitchBend) hz *= read(spec.pitchBend, payload, 1);

    var peak = read(spec.gain, payload, 0.08);
    var hold = read(spec.duration, payload, 0.1);
    var env = spec.adsr || { a: 0.01, d: 0.1, s: 0.5, r: 0.5 };
    var a = Math.max(0.001, env.a), d = Math.max(0.001, env.d), r = Math.max(0.02, env.r);
    var sustain = peak * env.s;
    var relAt = t0 + Math.max(hold, a);
    var end = relAt + r;

    var vca = ctx.createGain(), g = vca.gain;
    g.setValueAtTime(0, t0);
    g.linearRampToValueAtTime(peak, t0 + a);
    if (relAt >= t0 + a + d) {
      g.linearRampToValueAtTime(sustain, t0 + a + d);
      g.setValueAtTime(sustain, relAt);
    } else if (relAt > t0 + a) {
      // Released part-way through the decay.
      g.linearRampToValueAtTime(peak + (sustain - peak) * ((relAt - t0 - a) / d), relAt);
    }
    g.setTargetAtTime(0, relAt, r / 4);

    var tail = end;
    var sources = [];
    function osc(type, freq, dest) {
      var o = ctx.createOscillator();
      o.type = type;
      if (spec.glide && spec.glide.timeSec > 0) {
        o.frequency.setValueAtTime(freq * spec.glide.ratio, t0);
        o.frequency.exponentialRampToValueAtTime(freq, t0 + spec.glide.timeSec);
      } else {
        o.frequency.setValueAtTime(freq, t0);
      }
      o.connect(dest); o.start(t0);
      sources.push(o);
      return o;
    }

    var type = spec.osc === 'triangle' ? 'triangle' : 'sine';
    var body = ctx.createGain(); body.gain.value = spec.detune ? 0.5 : 1; body.connect(vca);
    var carriers = [osc(type, hz, body)];
    if (spec.detune) carriers.push(osc(type, hz * (1 + spec.detune), body));
    // Timbre brightens the tone: gentle phase modulation at the note's own pitch.
    if (spec.timbre > 0) {
      var depth = ctx.createGain(); depth.gain.setValueAtTime(spec.timbre * hz * 0.9, t0);
      osc('sine', hz, depth);
      carriers.forEach(function (c) { depth.connect(c.frequency); });
    }

    var mix = ctx.createGain(); mix.gain.value = 1;
    vca.connect(mix);
    // Each extra partial rings and dies on its own clock.
    (spec.partials || []).forEach(function (p) {
      var pg = ctx.createGain(), tau = Math.max(0.005, p.decaySec || 0.2);
      pg.gain.setValueAtTime(0, t0);
      pg.gain.linearRampToValueAtTime(peak * p.gain, t0 + Math.min(a, 0.02));
      pg.gain.setTargetAtTime(0, t0 + Math.min(a, 0.02), tau / 2.5);
      osc('sine', hz * p.ratio, pg);
      pg.connect(mix);
      tail = Math.max(tail, t0 + tau * 2.2);
    });
    tail = Math.min(tail, t0 + 14);

    var last = mix;
    if (spec.pan && ctx.createStereoPanner) {
      var pan = ctx.createStereoPanner();
      pan.pan.value = clamp(read(spec.pan, payload, 0), -1, 1);
      mix.connect(pan); last = pan;
    }
    last.connect(this.bus);

    this.voices++;
    sources.forEach(function (o) { o.stop(tail + 0.1); });
    sources[0].onended = function () { self.voices--; try { last.disconnect(); } catch (e) {} };
  };

  Scene.prototype.stop = function () {
    var self = this, t = ctx.currentTime;
    if (this.dead) return;
    this.dead = true;
    clearInterval(this.bedTimer);
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(0, t, FADE / 4);
    setTimeout(function () {
      self.nodes.forEach(function (o) { try { o.stop(); } catch (e) {} });
      try { self.master.disconnect(); } catch (e) {}
    }, FADE * 1000 + 300);
  };

  var current = null; // the piece in the viewer

  var api = {
    // Call from the click that opens the viewer or steps to another piece, so
    // the browser allows sound. Resolves to whether this piece has sound here.
    start: function (file) {
      api.stop();
      current = file;
      if (!ensureContext()) return Promise.resolve(false);
      if (ctx.state === 'suspended') ctx.resume().catch(function () {});
      return loadProfiles().then(function (all) {
        if (current !== file) return false;
        var profile = all[file];
        if (!profile) return false;
        if (ctx.state === 'suspended') ctx.resume().catch(function () {});
        scene = new Scene(profile);
        return true;
      });
    },
    stop: function () {
      current = null;
      if (scene) { scene.stop(); scene = null; }
    },
    // Called by the piece in the viewer for every Sanctum.emit.
    emit: function (type, payload) {
      if (!scene || muted) return;
      try {
        if (type === 'structure.event') scene.event(payload);
        else if (type === 'system.phase') scene.phase(payload);
        else if (type === 'touch.begin') scene.touch(true);
        else if (type === 'touch.end') scene.touch(false);
      } catch (e) {}
    },
    has: function (file) { return loadProfiles().then(function (all) { return !!all[file]; }); },
    get muted() { return muted; },
    setMuted: function (value) {
      muted = !!value;
      try { localStorage.setItem('site-sound-muted', muted ? '1' : '0'); } catch (e) {}
      if (out) out.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, 0.08);
    },
  };

  window.SiteSound = api;
})();
