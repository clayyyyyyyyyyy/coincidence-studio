// Loaded first by every piece on this site (the sync script adds the tag).
//
// The pieces are written for scrnsvr on a phone, where asking p5 for a pixel
// density of 3 simply means "native". On a desktop display the same request
// draws 9x the pixels the screen can show. This maps each requested density
// to its desktop equivalent.
//
// On a phone the density part does nothing at all: it returns before touching p5.
// Sound: in the scrnsvr app the pieces emit events to a native bridge called
// Sanctum. When a piece is open in the site's full-screen viewer, this stands
// in for it and passes the events to the page's sound engine (/site-sound.js).
// Anywhere else (carousel cards, the piece opened on its own) there is no
// bridge and the piece runs exactly as before.
(function () {
  try {
    var frame = window.frameElement;
    if (!frame || frame.id !== 'viewer-iframe' || !window.parent.SiteSound) return;
    window.Sanctum = {
      emit: function (type, payload) {
        try { window.parent.SiteSound.emit(type, payload); } catch (e) {}
      },
    };
  } catch (e) {}
})();

(function () {
  var scr = window.screen || {};
  var isPhone = Math.min(scr.width || 0, scr.height || 0) <= 500;
  window.SITE_DESKTOP = !isPhone;
  if (isPhone) return;

  var PHONE_DPR = 3;      // what the pieces assume
  var MAX_PIXELS = 8e6;   // ceiling on the drawing buffer; phones already draw this much

  function desktopDensity(requested) {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    // Keep any supersampling the piece asked for beyond native (Swirl asks for 5).
    var density = Math.min(requested, dpr * Math.max(1, requested / PHONE_DPR));
    var area = Math.max(1, window.innerWidth * window.innerHeight);
    return Math.min(density, Math.sqrt(MAX_PIXELS / area));
  }

  function patch(p5) {
    if (!p5 || !p5.prototype || p5.prototype.__siteAdaptive) return;
    var original = p5.prototype.pixelDensity;
    p5.prototype.pixelDensity = function (value) {
      if (typeof value !== 'number') return original.apply(this, arguments);
      return original.call(this, desktopDensity(value));
    };
    p5.prototype.__siteAdaptive = true;
  }

  // p5 loads after this file; patch it the moment it defines itself.
  if (window.p5) return patch(window.p5);
  Object.defineProperty(window, 'p5', {
    configurable: true,
    enumerable: true,
    get: function () { return undefined; },
    set: function (value) {
      Object.defineProperty(window, 'p5', { configurable: true, enumerable: true, writable: true, value: value });
      patch(value);
    },
  });
})();
