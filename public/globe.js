// globe.js: a 3D globe in plain WebGL. No libraries.
// The ocean is the NASA data frame itself; land comes from NASA Blue Marble.
// It shows what the music is doing: the scan line, the notes just played and the listening cursor.
(function () {
  "use strict";

  // The globe is seen from far away (no perspective), so a point's unit normal n is also its place on
  // the screen: n.xy, in globe radii. Every line below is a curve f(n) = 0 on the sphere, and its
  // distance in screen pixels is |f| over the slope of f along the screen: exact, so lines keep one
  // width, stay smooth while the globe turns, and need no WebGL extension.
  const VERT = `
attribute vec3 aPos;
attribute vec2 aLL;            // lon, lat in degrees
uniform vec2 uScale;           // globe radius, in half canvas widths and heights
uniform mat3 uRot;
varying vec2 vLL;
varying vec3 vN;
void main() {
  vLL = aLL;
  vN = uRot * aPos;
  gl_Position = vec4(vN.xy * uScale, -0.5 * vN.z, 1.0);   // the near side wins
}`;

  const FRAG = `
precision highp float;
varying vec2 vLL;
varying vec3 vN;
uniform mat3 uRot;
uniform sampler2D uData0;
uniform sampler2D uData1;
uniform sampler2D uEarth;
uniform float uMix;            // crossfade between the previous and current frame
uniform float uLeftLon;
uniform float uHead;           // scan line longitude (or latitude, uScanLat), or 999 when nothing is playing
uniform vec2 uHeadAt;          // its sine and cosine
uniform vec4 uCell;            // listening cursor: west, south, east, north; x > 900 = none
uniform float uDataOn;
uniform float uPx;             // device pixels per CSS pixel
uniform float uR;              // globe radius in CSS pixels
uniform float uFull;           // 1 when the whole frame is data (night lights): no Blue Marble, no masks
uniform float uNight;          // 1 on city lights: one fixed exposure for every year, so years still compare
uniform float uSweep;          // 1 when the scan line moves freely at uHead (sweep tracks)
uniform vec4 uPing[6];         // notes just played: the place (unit vector on screen), age 0..1 (1 = gone)
uniform vec3 uPingCol[6];
uniform vec4 uBox;             // the window heard now (a region or story): west, south, east, north; x > 900 = none
uniform float uScanLat;        // 1: the scan line is a latitude (uHead) moving south (sea heat); 0: a longitude

const vec3 GOLD = vec3(1.0, 0.82, 0.46);

// CSS pixels on the screen from this point to the curve f = 0, where f = dot(n, g) - constant.
float px(float f, vec3 g, vec3 n) {
  return abs(f) * uR / max(length(g.xy - g.z * n.xy / max(n.z, 0.04)), 1e-3);
}
// A stroke w CSS pixels wide, at distance d from its centre, with a one-pixel soft edge.
float stroke(float d, float w) { return 1.0 - smoothstep(0.5 * w - 0.6 / uPx, 0.5 * w + 0.6 / uPx, d); }

// at = sine and cosine of the longitude. The other half of its circle is another meridian: far away.
float toMeridian(vec2 at, vec3 n) {
  vec3 g = uRot[0] * at.y - uRot[2] * at.x;
  return dot(n, uRot[0] * at.x + uRot[2] * at.y) > 0.0 ? px(dot(n, g), g, n) : 1e4;
}
float toParallel(float sinLat, vec3 n) { return px(dot(n, uRot[1]) - sinLat, uRot[1], n); }
vec2 sc(float d) { float a = radians(d); return vec2(sin(a), cos(a)); }

// The outline of a window: west, south, east, north. Distance in pixels, on its sides only.
float toBox(vec4 b, float lon, float lat, vec3 n) {
  float inLon = step(b.x, lon) * step(lon, b.z), inLat = step(b.y, lat) * step(lat, b.w);
  float d = 1e4;
  if (inLat > 0.5) d = min(toMeridian(sc(b.x), n), toMeridian(sc(b.z), n));
  if (inLon > 0.5) d = min(d, min(toParallel(sc(b.y).x, n), toParallel(sc(b.w).x, n)));
  return d;
}

// How much a frame colour is data. Pure grey (land, ice) has almost no saturation: no data.
// Very bright colours count as data too.
float dataOf(vec3 c) {
  float hi = max(c.r, max(c.g, c.b));
  float sat = hi - min(c.r, min(c.g, c.b));
  return max(smoothstep(0.018, 0.045, sat), smoothstep(0.74, 0.80, hi));
}
// Black ink: NASA's coastlines and borders, drawn into some NASA frames.
// Grey land in the other frames is never this dark (always above 0.24), so they have none.
float inkOf(vec3 c) {
  float hi = max(c.r, max(c.g, c.b));
  float sat = hi - min(c.r, min(c.g, c.b));
  return (1.0 - smoothstep(0.06, 0.24, hi)) * (1.0 - smoothstep(0.03, 0.08, sat));
}
// The frame at a place; bias > 0 reads a smaller, softer copy. The previous frame costs nothing once it has faded.
vec3 frameAt(vec2 uv, float bias) {
  vec3 c = texture2D(uData1, uv, bias).rgb;
  if (uMix < 1.0) c = mix(texture2D(uData0, uv, bias).rgb, c, uMix);
  return c;
}

void main() {
  float lon = vLL.x, lat = vLL.y;
  vec3 n = normalize(vN);
  float cosLat = cos(radians(lat));
  vec2 uv = vec2((lon - uLeftLon) / 360.0, (90.0 - lat) / 180.0);
  vec3 data = frameAt(uv, 0.0);

  // The NASA frames paint land and ice grey. Grey means "no data": show the planet there.
  float isData = 1.0;
  if (uFull < 0.5) {
    isData = dataOf(data);
    // A line of black ink is kept only where data lies all round it. Where the frame has no data,
    // the planet's own coastline shows instead, so the two never sit side by side, out of line.
    float ink = inkOf(data);
    if (ink > 0.0) {
      float sum = 0.0, m = 0.0;
      for (int k = 0; k < 8; k++) {
        float a = float(k) * 0.785398;
        vec3 c = frameAt(uv + vec2(cos(a) / 360.0, sin(a) / 180.0) * 0.9, 1.0);   // 0.9 degrees away
        float w = 1.0 - inkOf(c);
        sum += w * dataOf(c);
        m += w;
      }
      isData = max(isData, ink * smoothstep(0.6, 0.95, m > 0.5 ? sum / m : 1.0));
    }
  }
  // City lights: raised, with a soft bloom, by the same amount on every map. NASA's dark ground, snow
  // and sea are never brighter than 0.13 here, so only light is raised and nothing else can pass for it.
  if (uNight > 0.5) {
    vec3 lights = 1.0 - exp(-4.5 * max(data - 0.14, 0.0));
    vec3 bloom = max(frameAt(uv, 1.8) - 0.13, 0.0) * 1.3 + max(frameAt(uv, 3.5) - 0.12, 0.0) * 1.5;
    data = data * 1.15 + vec3(0.012, 0.020, 0.040) + lights * 0.85 + bloom * vec3(1.0, 0.78, 0.48);
  }
  // The planet under the data is a little darker and greyer than the photograph: the data comes first.
  vec3 col = data;
  isData *= uDataOn;
  if (uFull < 0.5 || uDataOn < 0.5) {   // the same for every pixel: a texture read under a per-pixel test can leave specks
    vec3 earth = texture2D(uEarth, vec2((lon + 180.0) / 360.0, uv.y)).rgb;
    col = mix(mix(vec3(dot(earth, vec3(0.30, 0.59, 0.11))), earth, 0.85) * 0.76, data, isData);
  }

  // A quiet grid every 30 degrees. Meridians meet at the poles: fade them out before they bunch up.
  float lonG = floor(lon / 30.0 + 0.5) * 30.0, latG = floor(lat / 30.0 + 0.5) * 30.0;
  if (abs(lon - lonG) * cosLat < 1.0 || abs(lat - latG) < 1.0) {
    float grid = max(stroke(toMeridian(sc(lonG), n), 1.0) * smoothstep(0.05, 0.4, cosLat), abs(latG) < 89.0 ? stroke(toParallel(sc(latG).x, n), 1.0) : 0.0);
    col = mix(col, vec3(0.80, 0.88, 1.0), 0.09 * grid * smoothstep(0.05, 0.45, n.z));
  }

  // Light from the upper left and a soft fall-off towards the edge: the globe reads as round,
  // and the data is never too dark to read.
  float lit = smoothstep(-0.45, 0.95, dot(n, vec3(-0.451, 0.502, 0.738)));
  col *= (0.62 + 0.46 * lit) * mix(0.70, 1.0, smoothstep(0.0, 0.5, n.z));

  // A region or story: only its window is heard. Outside it rests dim.
  float inside = 1.0;
  if (uBox.x < 900.0) {
    inside = step(uBox.x, lon) * step(lon, uBox.z) * step(uBox.y, lat) * step(lat, uBox.w);
    col *= mix(0.4, 1.0, inside);
  }

  // Air: a thin veil of blue at the very edge, brighter on the lit side. The sky pass carries it outwards.
  float veil = pow(1.0 - clamp(n.z, 0.0, 1.0), 4.0) * (0.25 + 0.55 * lit);
  col += (1.0 - col) * vec3(0.32, 0.60, 1.0) * veil;

  // The scan line: crisp gold with a thin dark edge (so it shows on pale maps too) and a soft glow.
  // The part not yet heard rests dimmer; on a line moving east it eases out before the map's own edge.
  if (uSweep > 0.5 && uHead < 900.0) {
    float d, unheard, on = 1.0;
    if (uScanLat > 0.5) {
      d = toParallel(uHeadAt.x, n);
      unheard = step(lat, uHead);
    } else {
      d = toMeridian(uHeadAt, n);
      on = smoothstep(0.0, 0.12, cosLat);
      unheard = step(uHead, lon) * (1.0 - smoothstep(120.0, 180.0, lon)) * smoothstep(0.0, 0.3, cosLat);
      if (uBox.x < 900.0) on *= step(uBox.y, lat) * step(lat, uBox.w);   // only across the window heard
    }
    col *= 1.0 - 0.38 * unheard * inside;
    col *= 1.0 - 0.5 * on * stroke(d, 5.0);
    col += (1.0 - col) * GOLD * on * (0.30 * exp(-d / 5.0) + 0.10 * exp(-d / 18.0));
    col = mix(col, vec3(1.0, 0.87, 0.58), on * stroke(d, 2.4));
  }
  if (uBox.x < 900.0) col = mix(col, vec3(0.92, 0.94, 0.97), 0.85 * stroke(toBox(uBox, lon, lat, n), 1.5));

  // Each note: a bright point where it sounded, and two thin ripples that spread over the ground.
  // On pale ground (El Niño, air quality) a light ring is lost: there it is wider, deeper in colour, with a
  // darker edge, and it fades more slowly. On dark ground nothing changes.
  float pale = smoothstep(0.15, 0.45, dot(col, vec3(0.30, 0.59, 0.11)));
  for (int k = 0; k < 6; k++) {
    float age = uPing[k].w;
    vec3 c = uPing[k].xyz;
    float near = dot(n, c);
    if (age >= 1.0 || near < 0.987) continue;          // cos 9 degrees: nothing drawn further out
    float gone = 1.0 - age;
    vec3 ink = mix(uPingCol[k], uPingCol[k] * uPingCol[k], pale);
    for (int j = 0; j < 2; j++) {
      float a = age - 0.2 * float(j);
      if (a <= 0.0) continue;
      float open = 1.0 - (1.0 - a) * (1.0 - a);         // quick at first, then slowing
      float d = px(near - cos(radians(0.6 + 7.0 * open)), c, n);
      float s = mix(gone * gone, pow(gone, 0.7), pale) * (j == 0 ? 1.0 : 0.55);
      col *= 1.0 - mix(0.45, 0.75, pale) * s * stroke(d, mix(4.0, 4.8, pale));   // a dark edge
      col = mix(col, ink, s * stroke(d, mix(1.8, 2.2, pale)));
    }
    if (c.z > 0.0) {
      float d = length(n.xy - c.xy) * uR;
      float s = mix(gone, pow(gone, 0.7), pale);
      col *= 1.0 - mix(0.45, 0.75, pale) * s * stroke(d, mix(9.0, 9.5, pale));
      col += (1.0 - col) * uPingCol[k] * 0.5 * gone * (1.0 - pale) * exp(-d / 6.0);
      col = mix(col, ink, s * stroke(d, mix(5.5, 6.0, pale)));
    }
  }

  // Listening cursor: one 10 degree cell.
  if (uCell.x < 900.0) {
    float d = toBox(uCell, lon, lat, n);
    col *= 1.0 - 0.5 * stroke(d, 4.5);
    col = mix(col, vec3(1.0, 0.86, 0.3), stroke(d, 2.2));
  }
  gl_FragColor = vec4(col, 1.0);
}`;

  // Behind the globe: its air fading out into space, and a few faint stars that never move.
  const SKY_VERT = `
attribute vec3 aPos;
void main() { gl_Position = vec4(aPos.xy, 0.9, 1.0); }`;
  const SKY_FRAG = `
precision highp float;
uniform vec2 uSize;            // canvas size in device pixels
uniform float uPx;
uniform float uR;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
void main() {
  vec2 q = (gl_FragCoord.xy - 0.5 * uSize) / uPx;      // CSS pixels from the globe's centre
  float r = length(q) / uR;
  float h = max(r - 1.0, 0.0);
  float lit = smoothstep(-1.0, 0.9, dot(normalize(q + 1e-4), vec2(-0.668, 0.744)));
  vec3 col = vec3(0.32, 0.60, 1.0) * (0.15 + 0.85 * lit) * (0.50 * exp(-h / 0.014) + 0.20 * exp(-h / 0.055));
  vec2 g = q / 30.0, id = floor(g);
  float pick = hash(id + 7.0);
  if (pick > 0.78 && r > 1.03) {
    vec2 at = 0.15 + 0.7 * vec2(hash(id + 3.1), hash(id + 11.7));
    float d = length(fract(g) - at) * 30.0, size = 0.45 + 0.35 * hash(id + 5.3);
    col += vec3(0.82, 0.88, 1.0) * (0.30 + 0.55 * hash(id + 1.9)) * exp(-d * d / (size * size));
  }
  col += (hash(gl_FragCoord.xy) - 0.5) / 255.0 * step(0.004, col.b);   // no banding in the glow
  gl_FragColor = vec4(col, max(col.b, max(col.r, col.g)));
}`;

  const deg = Math.PI / 180;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const wrap = (x) => ((x % 360) + 540) % 360 - 180;
  const ease = (rate, dt) => 1 - Math.exp(-rate * dt);   // the same movement at any frame rate
  // A note's colour by kind: a plain note, new light, dimmed light or warmer sea, cooler sea.
  const PING = [[1, 0.97, 0.90], [0.80, 0.70, 1], [1, 0.66, 0.42], [0.55, 0.82, 1]];
  const PING_MS = 1800;
  const LEVEL = 12;          // the usual tilt, in degrees: every sea in view, the north a little nearer

  function sphere(latSeg, lonSeg) {
    const pos = [], ll = [], idx = [];
    for (let i = 0; i <= latSeg; i++) {
      const lat = 90 - (180 * i) / latSeg;
      for (let j = 0; j <= lonSeg; j++) {
        const lon = -180 + (360 * j) / lonSeg;
        const cl = Math.cos(lat * deg);
        // lon 0 faces the viewer (+z), east is +x.
        pos.push(cl * Math.sin(lon * deg), Math.sin(lat * deg), cl * Math.cos(lon * deg));
        ll.push(lon, lat);
      }
    }
    for (let i = 0; i < latSeg; i++) {
      for (let j = 0; j < lonSeg; j++) {
        const a = i * (lonSeg + 1) + j, b = a + lonSeg + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    return { pos: new Float32Array(pos), ll: new Float32Array(ll), idx: new Uint16Array(idx) };
  }

  // Rotation matrices. yaw turns the globe about its axis, tilt nods it towards the viewer.
  function rotation(yaw, tilt) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), ct = Math.cos(tilt), st = Math.sin(tilt);
    // R = Rx(tilt) * Ry(yaw), column-major
    return [
      cy, st * sy, -ct * sy,
      0, ct, st,
      sy, -st * cy, ct * cy,
    ];
  }

  class Globe {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.onPick = opts.onPick || (() => {});
      this.leftLon = -180;
      this.yaw = -150;       // degrees of longitude facing the viewer
      this.tilt = LEVEL;
      this.targetYaw = null;
      this.spin = true;
      this.follow = false;   // turn with the scan
      this.fps = 30;         // 60 while it moves with the scan or a finger, if the machine keeps up
      this.pace = 30;        // average time between screen frames, in ms
      this.slowUntil = 0;
      this.nextDraw = 0;
      this.spinSpeed = 0;    // degrees a second, easing in and out of the idle turn
      this.throwYaw = 0;     // what is left of a drag after letting go
      this.throwTilt = 0;
      this.cell = [-1, -1];
      this.box = null;        // the window heard now: [west, south, east, north], or null for the whole map
      this.scanLat = false;   // true: headFn gives the latitude of a line moving south (sea heat)
      this.mix = 1;
      this.dataOn = true;
      this.scale = 0.9;
      this.full = false;      // true: the frame covers the whole planet (night lights)
      this.night = false;     // true: city lights, shown brighter by one fixed amount for every year
      this.headFn = null;     // sweep tracks: () => scan line longitude, or null when silent
      this.headSpeed = 0;
      this.pings = [];
      this.reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
      const gl = canvas.getContext("webgl", { antialias: true, alpha: true });
      if (!gl) throw new Error("WebGL is not available");
      this.gl = gl;
      this.init();
      this.bind();
      this.last = performance.now();
      this.loop = this.loop.bind(this);
      this.raf = requestAnimationFrame(this.loop);
    }

    init() {
      const gl = this.gl;
      const sh = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        return s;
      };
      const program = (vert, frag, names) => {
        const p = gl.createProgram(), u = {};
        gl.attachShader(p, sh(gl.VERTEX_SHADER, vert));
        gl.attachShader(p, sh(gl.FRAGMENT_SHADER, frag));
        gl.bindAttribLocation(p, 0, "aPos");
        gl.bindAttribLocation(p, 1, "aLL");
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
        for (const n of names) u[n] = gl.getUniformLocation(p, n);
        return { p, u };
      };
      this.sky = program(SKY_VERT, SKY_FRAG, ["uSize", "uPx", "uR"]);
      this.ball = program(VERT, FRAG, ["uScale", "uRot", "uData0", "uData1", "uEarth", "uMix", "uLeftLon", "uHead", "uHeadAt", "uCell", "uDataOn", "uPx", "uR", "uFull", "uNight", "uSweep", "uPing", "uPingCol", "uBox", "uScanLat"]);
      const m = sphere(96, 192);
      this.count = m.idx.length;
      const buf = (data) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return b; };
      this.buf = { pos: buf(m.pos), ll: buf(m.ll), quad: buf(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0])) };
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.idx, gl.STATIC_DRAW);
      this.tex = [this.texture(), this.texture(), this.texture()];
      gl.useProgram(this.ball.p);
      gl.uniform1i(this.ball.u.uData0, 0); gl.uniform1i(this.ball.u.uData1, 1); gl.uniform1i(this.ball.u.uEarth, 2);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);   // the far side is never seen: don't pay for it
      // Sharp, steady maps near the globe's edge, where they are seen at a slant.
      this.aniso = gl.getExtension("EXT_texture_filter_anisotropic");
    }

    texture() {
      const gl = this.gl;
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([42, 47, 56, 255]));
      return t;
    }

    upload(slot, img) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0 + slot);
      gl.bindTexture(gl.TEXTURE_2D, this.tex[slot]);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      // Smaller copies stop fine detail from shimmering as the globe turns, and give city lights
      // their bloom. WebGL makes them only for sizes that are powers of two (every map here is 2048 x 1024).
      const pot = (n) => n > 0 && (n & (n - 1)) === 0, ok = pot(img.width) && pot(img.height);
      if (ok) gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, ok ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, ok ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (ok && this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(2, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
      this.shown = null;   // draw again, even if nothing moved
    }

    setEarth(img) { this.upload(2, img); }

    // New data frame: the old one stays in slot 0 and fades out.
    setFrame(img) {
      if (img === this.current) return;
      const gl = this.gl;
      if (this.current) {
        [this.tex[0], this.tex[1]] = [this.tex[1], this.tex[0]];
        this.upload(1, img);
        this.mix = this.reduced.matches ? 1 : 0;
      } else {
        this.upload(0, img); this.upload(1, img); this.mix = 1;
      }
      this.current = img;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex[0]);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tex[1]);
    }

    // A note sounded at lon, lat. kind: 0 a note, 1 lavender (new light), 2 orange (dimmed, or warmer sea), 3 blue (cooler sea).
    ping(lon, lat, kind = 0) {
      this.pings.push({ lon, lat, kind, born: performance.now() });
      if (this.pings.length > 6) this.pings.shift();
    }
    lookAt(lon, lat) {
      this.targetYaw = lon;
      if (typeof lat === "number") this.targetTilt = clamp(lat, -60, 60);
    }

    // Back to the usual tilt, gently: a new track must not open over a pole because the last one ended there.
    level() { this.targetTilt = LEVEL; }

    bind() {
      const c = this.canvas;
      let down = null;
      c.addEventListener("pointerdown", (e) => {
        down = { x: e.clientX, y: e.clientY, yaw: this.yaw, tilt: this.tilt, moved: false, at: e.timeStamp };
        this.throwYaw = this.throwTilt = 0;
        c.setPointerCapture(e.pointerId);
      });
      c.addEventListener("pointermove", (e) => {
        if (!down) return;
        const dx = e.clientX - down.x, dy = e.clientY - down.y;
        if (Math.hypot(dx, dy) > 4) down.moved = true;
        if (!down.moved) return;
        // The place under the finger stays under it (at the middle of the globe).
        const k = 2 / (Math.max(200, Math.min(c.clientWidth, c.clientHeight)) * this.scale * deg);
        const yaw = wrap(down.yaw - dx * k), tilt = clamp(down.tilt + dy * k, -60, 60);
        const dt = Math.max(0.008, (e.timeStamp - down.at) / 1000);
        this.throwYaw += (clamp(wrap(yaw - this.yaw) / dt, -240, 240) - this.throwYaw) * 0.4;
        this.throwTilt += (clamp((tilt - this.tilt) / dt, -240, 240) - this.throwTilt) * 0.4;
        down.at = e.timeStamp;
        this.yaw = yaw;
        this.tilt = tilt;
        this.targetYaw = null; this.targetTilt = null;
        this.idleUntil = performance.now() + 4000;   // the listener's own view stays a while, then the scan takes over again
      });
      const up = (e) => {
        if (!down) return;
        if (!down.moved) {
          const hit = this.pick(e.clientX, e.clientY);
          if (hit) this.onPick(hit);
        }
        // Held still before letting go, or less motion wanted: it stays where it was put.
        if (this.reduced.matches || e.timeStamp - down.at > 80) this.throwYaw = this.throwTilt = 0;
        down = null;
      };
      c.addEventListener("pointerup", up);
      c.addEventListener("pointercancel", () => { down = null; });
      this.held = () => !!down;
    }

    // Screen point to longitude / latitude, or null if it misses the globe.
    pick(x, y) {
      const r = this.canvas.getBoundingClientRect();
      const s = Math.min(r.width, r.height) * this.scale / 2;
      const nx = (x - r.left - r.width / 2) / s, ny = -(y - r.top - r.height / 2) / s;
      const d2 = nx * nx + ny * ny;
      if (d2 > 1) return null;
      const v = [nx, ny, Math.sqrt(1 - d2)];
      const R = rotation(-this.yaw * deg, this.tilt * deg);
      // Inverse rotation = transpose. R is column-major: column k = R[3k..3k+2].
      const p = [0, 1, 2].map((k) => R[3 * k] * v[0] + R[3 * k + 1] * v[1] + R[3 * k + 2] * v[2]);
      const lat = Math.asin(clamp(p[1], -1, 1)) / deg;
      const lon = Math.atan2(p[0], p[2]) / deg;
      return { lon, lat };
    }

    resize() {
      const c = this.canvas;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      this.gl.viewport(0, 0, w, h);
      return [w, h];
    }

    // How often to draw: 60 a second while the globe moves with the scan or a finger, 30 while it only
    // idles, and 20 on a machine that can't keep up (it is left alone for 10 s before trying more again).
    setPace(now) {
      const gap = now - (this.lastTick ?? now);
      this.lastTick = now;
      if (gap > 0 && gap < 250) this.pace += (gap - this.pace) * 0.05;
      if (this.pace > 24) this.slowUntil = now + 10000;
      const moving = this.headLon < 900 || this.held() || this.throwYaw || this.throwTilt;
      this.fps = this.pace > 40 ? 20 : moving && now > this.slowUntil ? 60 : 30;
    }

    loop(now) {
      this.raf = requestAnimationFrame(this.loop);
      if (document.hidden) { this.last = this.lastTick = now; return; }
      this.setPace(now);
      // Draw at about this.fps, whatever the screen's refresh rate.
      if (now + 3 < this.nextDraw) return;
      const frameMs = 1000 / this.fps;
      this.nextDraw = this.nextDraw + frameMs < now ? now + frameMs : this.nextDraw + frameMs;
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      const still = this.reduced.matches;
      this.headLon = 999;
      if (this.headFn) {
        // Sweep tracks: the line's longitude comes straight from the audio clock.
        const l = this.headFn();
        const prev = this.headLon2;
        this.headLon = l == null ? 999 : l;
        // The scan's own speed, evened out: the audio clock moves in small steps.
        const speed = l != null && prev != null ? clamp(wrap(l - prev) / Math.max(dt, 1e-3), 0, 200) : 0;
        this.headSpeed = l == null ? 0 : (this.headSpeed || speed) + (speed - (this.headSpeed || speed)) * ease(6, dt);
        this.headLon2 = l;
      }
      // A finger on the globe, or just off it, comes before the scan.
      const own = this.held() || this.idleUntil > now;
      let spin = 0;
      if (own) {
        if (!this.held()) {
          this.yaw = wrap(this.yaw + this.throwYaw * dt);
          this.tilt = clamp(this.tilt + this.throwTilt * dt, -60, 60);
          const keep = Math.exp(-3.2 * dt);
          this.throwYaw = Math.abs(this.throwYaw) < 0.5 ? 0 : this.throwYaw * keep;
          this.throwTilt = Math.abs(this.throwTilt) < 0.5 ? 0 : this.throwTilt * keep;
        }
      } else if (this.scanLat && this.headLon < 900) {
        // A line moving south: tilt to keep it in view, and keep turning so every sea passes by.
        if (this.follow) this.targetTilt = clamp(this.headLon, -60, 60);
        if (this.spin && !still) spin = 9;
        this.targetYaw = null;
      } else if (!this.scanLat && this.follow && this.headLon < 900) {
        // Turn at the scan's own speed, plus a gentle pull to stay centred: steady, no hops.
        const diff = wrap(this.headLon - this.yaw);
        this.yaw = still ? wrap(this.headLon) : wrap(this.yaw + this.headSpeed * dt + diff * ease(3, dt));
        this.targetYaw = this.yaw;   // stay here when the music stops
      } else if (this.targetYaw !== null && this.targetYaw !== undefined) {
        const diff = wrap(this.targetYaw - this.yaw);
        this.yaw = wrap(this.yaw + (still ? diff : diff * ease(4, dt)));
        if (Math.abs(diff) < 0.05) this.yaw = this.targetYaw;
      } else if (this.spin && !still) {
        spin = 5;
      }
      this.spinSpeed = Math.abs(spin - this.spinSpeed) < 0.02 ? spin : this.spinSpeed + (spin - this.spinSpeed) * ease(1.5, dt);
      if (this.spinSpeed && !own) this.yaw = wrap(this.yaw + this.spinSpeed * dt);
      if (typeof this.targetTilt === "number" && !own) {
        const d = this.targetTilt - this.tilt;
        this.tilt += still || Math.abs(d) < 0.02 ? d : d * ease(4, dt);
      }
      this.mix = Math.min(1, this.mix + dt * 2);
      this.draw();
    }

    draw() {
      const gl = this.gl;
      const now = performance.now();
      const pings = new Float32Array(24), cols = new Float32Array(18);
      const R = rotation(-this.yaw * deg, this.tilt * deg);
      let live = false;
      for (let k = 0; k < 6; k++) {
        const p = this.pings[k];
        let age = p ? (now - p.born) / PING_MS : 1;
        if (this.reduced.matches) age = age < 0.7 ? 0.2 : 1;   // no growing rings: a steady one, then gone
        if (!p || age >= 1) { pings[k * 4 + 3] = 1; continue; }
        live = true;
        const cl = Math.cos(p.lat * deg), x = cl * Math.sin(p.lon * deg), y = Math.sin(p.lat * deg), z = cl * Math.cos(p.lon * deg);
        pings.set([R[0] * x + R[3] * y + R[6] * z, R[1] * x + R[4] * y + R[7] * z, R[2] * x + R[5] * y + R[8] * z, age], k * 4);
        cols.set(PING[p.kind] ?? PING[0], k * 3);
      }
      const [w, h] = this.resize();
      // Nothing has changed since the last picture: leave it up, and let the machine rest.
      const state = [w, h, this.yaw, this.tilt, this.mix, this.headLon, this.cell, this.box, this.full, this.night, this.dataOn, !!this.headFn, this.scanLat, live && !this.reduced.matches ? now : live].join();
      if (state === this.shown) return;
      this.shown = state;

      const dpr = w / Math.max(1, this.canvas.clientWidth), size = Math.min(w, h), radius = (this.scale * size) / 2 / dpr;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const u = this.ball.u, none = [999, 0, 0, 0];
      gl.useProgram(this.ball.p);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf.pos); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf.ll); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(u.uScale, (this.scale * size) / w, (this.scale * size) / h);
      gl.uniformMatrix3fv(u.uRot, false, new Float32Array(R));
      gl.uniform1f(u.uMix, this.mix * this.mix * (3 - 2 * this.mix));
      gl.uniform1f(u.uLeftLon, this.leftLon);
      gl.uniform1f(u.uHead, this.headLon);
      gl.uniform2f(u.uHeadAt, Math.sin(this.headLon * deg), Math.cos(this.headLon * deg));
      const west = this.leftLon + this.cell[0] * 10, north = 90 - this.cell[1] * 10;
      gl.uniform4fv(u.uCell, this.cell[0] < 0 ? none : [west, north - 10, west + 10, north]);
      gl.uniform1f(u.uDataOn, this.dataOn ? 1 : 0);
      gl.uniform1f(u.uPx, dpr);
      gl.uniform1f(u.uR, radius);
      gl.uniform1f(u.uFull, this.full ? 1 : 0);
      gl.uniform1f(u.uNight, this.night ? 1 : 0);
      gl.uniform1f(u.uSweep, this.headFn ? 1 : 0);
      gl.uniform4fv(u.uBox, this.box ?? none);
      gl.uniform1f(u.uScanLat, this.scanLat ? 1 : 0);
      gl.uniform4fv(u.uPing, pings);
      gl.uniform3fv(u.uPingCol, cols);
      gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0);

      // The sky last: the depth test keeps it to the pixels the globe left free.
      const sky = this.sky.u;
      gl.useProgram(this.sky.p);
      gl.disableVertexAttribArray(1);
      gl.enableVertexAttribArray(0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf.quad); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.uniform2f(sky.uSize, w, h); gl.uniform1f(sky.uPx, dpr); gl.uniform1f(sky.uR, radius);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    destroy() { cancelAnimationFrame(this.raf); }
  }

  window.Globe = Globe;
})();
