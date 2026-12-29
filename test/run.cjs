// Browser test of the real page: keyboard only, every player key, speech text, sound level,
// error state, no keyboard trap, and axe (WCAG 2.2 AA rules) on every track.
// Usage: npm test. Fails (exit 1) on any check marked FAIL.
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const axeSource = fs.readFileSync(path.join(__dirname, "../node_modules/axe-core/axe.min.js"), "utf8");

const root = path.join(__dirname, "../public");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".jpg": "image/jpeg", ".webp": "image/webp", ".mp3": "audio/mpeg", ".mp4": "video/mp4" };
const server = http.createServer((q, r) => {
  if (q.url === "/favicon.ico") { r.writeHead(204); r.end(); return; }
  const f = path.join(root, q.url === "/" ? "index.html" : q.url.split("?")[0]);
  fs.readFile(f, (e, d) => {
    if (e) { r.writeHead(404); r.end(); return; }
    const type = types[path.extname(f)] || "application/octet-stream";
    const m = /^bytes=(\d*)-(\d*)$/.exec(q.headers.range || "");   // byte ranges, like GitHub Pages: videos need them
    if (m && (m[1] || m[2])) {
      const start = m[1] ? Number(m[1]) : Math.max(0, d.length - Number(m[2]));
      const end = m[1] && m[2] ? Math.min(d.length - 1, Number(m[2])) : d.length - 1;
      r.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${d.length}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1 });
      r.end(d.subarray(start, end + 1));
      return;
    }
    r.writeHead(200, { "Content-Type": type, "Accept-Ranges": "bytes" }); r.end(d);
  });
}).listen(8123);

let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` | ${detail}` : ""}`); };
const AXE = "axe.run(document, { runOnly: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice'] })";

(async () => {
  const launch = { args: ["--autoplay-policy=user-gesture-required", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] };
  let browser;
  try { browser = await chromium.launch(launch); }
  catch (e) { browser = await chromium.launch({ ...launch, channel: "chrome" }).catch(() => { throw e; }); }

  // ---- Error state: the track list cannot load.
  {
    const page = await browser.newPage();
    await page.route("**/api/tracks.json", (r) => r.fulfill({ status: 500, body: "" }));
    await page.goto("http://localhost:8123/");
    await page.waitForSelector("#alert:not([hidden])", { timeout: 8000 });
    const alert = await page.textContent("#alert");
    check("error state: alert with a way to retry", alert.includes("could not load") && await page.isVisible("#alert button"), alert.slice(0, 60));
    await page.close();
  }

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("http://localhost:8123/");
  await page.waitForFunction("window.ready === true", null, { timeout: 15000, polling: 100 });
  // Read the live region directly: page.textContent waits on animation frames, which a slow
  // machine with software WebGL (the globe) can starve for many seconds.
  // Every answer clears the region and fills it 60 ms later, so an empty region means the answer is
  // still coming: wait for it, however slow the machine. The short wait first is for the checks that
  // nothing is said.
  const live = async (ms = 200) => {
    await page.waitForTimeout(ms);
    await page.waitForFunction(() => document.getElementById("live").textContent.trim().length > 0, null, { timeout: 5000, polling: 50 }).catch(() => {});
    return (await page.evaluate(() => document.getElementById("live").textContent)).trim();
  };
  const spoken = () => live(0);
  // Where something else may be said first ("Loading sounds."): wait for the answer that starts like this.
  const heard = async (start) => {
    await page.waitForFunction((t) => document.getElementById("live").textContent.trim().startsWith(t), start, { timeout: 8000, polling: 50 }).catch(() => {});
    return live(0);
  };
  // A slow machine can go seconds without drawing. Hold every animation frame back, then let them go:
  // what is said and heard must not depend on them.
  const holdFrames = () => page.evaluate(() => {
    const draw = window.requestAnimationFrame, held = [];
    window.requestAnimationFrame = (cb) => { held.push(cb); return 0; };
    window.releaseFrames = () => { window.requestAnimationFrame = draw; for (const cb of held) draw.call(window, cb); };
  });
  const releaseFrames = () => page.evaluate(() => window.releaseFrames());
  // Buttons by keyboard, not mouse: the page scrolls smoothly after some steps, and a click aimed at
  // a moving button can miss it on a slow machine.
  const enter = async (selector) => { await page.focus(selector); await page.keyboard.press("Enter"); };
  check("ready message tells the next step", (await live(300)).includes("Press Tab to reach the player, then Space"), await live(0));
  check("no sound before a key press", await page.evaluate("EJ.Tone.getContext().state !== 'running' || !son.playing"));

  // ---- Keyboard only: the first Tab is the skip link, and it lands in the player's keyboard area.
  await page.keyboard.press("Tab");
  check("first Tab: skip link", await page.evaluate("document.activeElement.classList.contains('skip')"));
  await page.keyboard.press("Enter");
  await page.waitForTimeout(100);
  check("skip link focuses the keyboard area", await page.evaluate("document.activeElement.id === 'keys'"));

  // ---- Shortcuts are scoped to the player (WCAG 2.1.4): W outside the player does nothing.
  await page.evaluate(() => document.getElementById("title").setAttribute("tabindex", "-1"));
  await page.focus("#title");
  await page.evaluate(() => { document.getElementById("live").textContent = "x"; });
  await page.keyboard.press("w");
  check("W outside the player is ignored", (await live()) === "x");
  await page.focus("#keys");

  // ---- Play from the keyboard area, and hear it.
  await page.keyboard.press("Space");
  await page.waitForFunction("son.playing === true", null, { timeout: 15000, polling: 100 });
  check("Space plays", (await heard("Playing")).startsWith("Playing"), await live(0));
  await page.evaluate("window.meter = new EJ.Tone.Meter(); EJ.Tone.getDestination().connect(window.meter); window.peak = -Infinity; setInterval(() => { const v = window.meter.getValue(); if (v > window.peak) window.peak = v; }, 20);");
  await page.waitForTimeout(4000);
  const peak = await page.evaluate("Math.round(window.peak * 10) / 10");
  check("sound is playing, not clipping", peak > -40 && peak < 0, `peak ${peak} dB`);
  check("globe follows the scan line", await page.evaluate("window.globe ? window.globe.headLon < 900 : true"));
  // The scan line on the globe is one unbroken gold line: look along it, in the picture itself.
  const gold = await page.evaluate(() => {
    const g = window.globe;
    if (!g) return null;
    g.pings = [];                // a note's white ring may cross the line: not a break
    g.shown = null;
    g.draw();                    // the picture can only be read right after it is drawn
    const gl = g.gl, w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const d = Math.PI / 180, R = (Math.min(w, h) * g.scale) / 2, a = (g.headLon - g.yaw) * d, t = g.tilt * d;
    let seen = 0, broken = 0, first = null;
    for (let lat = -65; lat <= 65; lat += 0.2) {
      const x = Math.cos(lat * d) * Math.sin(a), y0 = Math.sin(lat * d), z0 = Math.cos(lat * d) * Math.cos(a);
      const y = Math.cos(t) * y0 - Math.sin(t) * z0, z = Math.sin(t) * y0 + Math.cos(t) * z0;
      if (z < 0.3) continue;
      const i = 4 * (Math.floor(h / 2 + y * R) * w + Math.floor(w / 2 + x * R));
      seen++;
      if (!(px[i] > 150 && px[i] > px[i + 2] + 30)) { broken++; first ??= [lat, px[i], px[i + 1], px[i + 2]]; }
    }
    return { seen, broken, first };
  });
  check("the scan line is unbroken on the globe", gold === null || (gold.seen > 200 && gold.broken === 0), JSON.stringify(gold));

  await page.keyboard.press("w");
  const w = await live();
  check("W: where am I", w.startsWith("You are in the player. Track 1 of") && w.includes("scan line is at"), w.slice(0, 120));
  await page.keyboard.press("ArrowRight");
  check("Right arrow: next map, named first", (await live()).startsWith("Next map. 2013, map 2 of 13"), await live(0));
  check("map slider follows", (await page.getAttribute("#map", "aria-valuetext")).startsWith("2013"));
  await page.keyboard.press("Home");
  check("Home: first map", (await live()).startsWith("First map. 2012, map 1"));
  await page.keyboard.press("ArrowLeft");
  check("Left arrow at the start says so", (await live()).startsWith("Previous map. Already at the first map"));
  await page.evaluate(() => { document.getElementById("keyecho").click(); document.getElementById("keys").focus(); });
  await page.keyboard.press("End");
  check("key names can be turned off", (await live()).startsWith("Change from 2012 to 2023, map 13"), await live(0));
  // Night lights' last map is NASA's change map, heard as the decade on the flat map alone.
  if (!(await page.evaluate("son.playing"))) await page.keyboard.press("Space");   // still playing from above, or start it
  await page.waitForFunction("son.playing", null, { timeout: 15000, polling: 100 });
  await page.waitForTimeout(1500);
  await page.keyboard.press("w");
  const dw = await live();
  check("the change map plays the decade on the flat map alone", dw.includes("Playing the decade") && /\d{4}: /.test(dw)
    && await page.evaluate("son.isDecade() && document.getElementById('stage').hidden && !document.getElementById('view-map').hidden"), dw.slice(0, 140));
  // The same with no frame drawn since the map changed: never the place on the map before.
  await page.keyboard.press("Home");
  await page.waitForFunction("son.playing && son.progress() > 0.05", null, { timeout: 15000, polling: 100 });
  await holdFrames();
  await page.keyboard.press("End");
  await page.waitForFunction("son.playing && son.isDecade() && son.progress() > 0.05", null, { timeout: 15000, polling: 100 });
  await page.keyboard.press("w");
  const hw = await live();
  check("W is right with no frame drawn: the decade", hw.includes("Playing the decade") && /\d{4}: /.test(hw), hw.slice(80, 220));
  await page.keyboard.press("Home");
  await page.waitForFunction("son.playing && !son.isDecade() && son.progress() > 0.3", null, { timeout: 15000, polling: 50 });
  // On a map too: the light it says is the light under the line, within the column it is crossing.
  const lw = await page.evaluate(async () => {
    const seg = son.player.segments[0], at = () => Math.floor(son.progress() * seg.steps);
    const from = at();
    document.getElementById("where").click();
    const to = at();
    await new Promise((r) => { const t = setInterval(() => { if (document.getElementById("live").textContent) { clearInterval(t); r(); } }, 20); });
    const want = [];
    for (let c = from; c <= to; c++) { const h = son.mapping.planStep(son.track, seg, c).hum, v = h.under ?? h.level; want.push(v > 0.05 ? `Under it: ${Math.round(v * 100)} percent` : "crossing a quiet stretch"); }
    return { said: document.getElementById("live").textContent, want };
  });
  check("W is right with no frame drawn: the light under the line", lw.want.some((x) => lw.said.includes(x)), `${lw.want.join(" or ")} | ${lw.said.slice(60, 230)}`);
  await releaseFrames();
  await page.evaluate(() => { document.getElementById("keyecho").click(); document.getElementById("keys").focus(); });
  await page.keyboard.press("Home");
  await page.keyboard.press("q");
  check("a key with no job says so", (await live()) === "Q does nothing here. Press H to hear the keys.", await live(0));
  await page.keyboard.press("h");
  check("H: every key", (await live()).startsWith("Player keys. Space: play or pause."));
  await page.keyboard.press("d");
  const d = await live();
  check("D: describe pauses and says the map", d.startsWith("Describe. Paused. 2012.") && d.endsWith("Press Space to play."), d.slice(0, 80));
  check("D paused the sound", !(await page.evaluate("son.playing")));
  await page.keyboard.press("s");
  check("S: what the sounds mean", (await live()).includes("scan line"));
  await page.keyboard.press("m");
  check("M: mono toggles", (await live()) === "Mono on." && await page.isChecked("#mono"));
  await page.keyboard.press("m");

  // ---- Buttons work the same; Space on a focused button is native.
  await page.focus("#where");
  await page.keyboard.press("Space");
  check("Where am I button", (await live()).startsWith("You are in the player"));

  // ---- Every track, by number key: loads, plays, and passes axe.
  await page.evaluate(axeSource);
  const ids = await page.evaluate(() => [...document.querySelectorAll('input[name="track"]')].map((r) => r.value));
  for (let k = 0; k < ids.length; k++) {
    await page.focus("#keys");
    if (k > 0) {
      await page.keyboard.press(String(k + 1));
      await page.waitForFunction(`window.son && son.score.id === "${ids[k]}" && !document.getElementById('play').disabled`, null, { timeout: 45000, polling: 100 });
      await page.waitForFunction(`document.getElementById("live").textContent.startsWith("Track ${k + 1} of")`, null, { timeout: 45000, polling: 50 }).catch(() => {});
      const announced = await live(0);   // one read: the live region is cleared for 60 ms before each message
      check(`key ${k + 1}: track ${ids[k]} chosen and announced`, announced.startsWith(`Track ${k + 1} of ${ids.length}`), announced);
      // The track before was left looking at Ulaanbaatar (below), or tipped by a line moving south: neither may stay.
      await page.waitForFunction("!window.globe || Math.abs(window.globe.tilt - 12) < 2", null, { timeout: 8000, polling: 50 }).catch(() => {});
      const tilt = await page.evaluate("window.globe ? window.globe.tilt : 12");
      check(`${ids[k]}: the globe opens the right way up`, Math.abs(tilt - 12) < 2, `tilt ${tilt.toFixed(1)} degrees`);
    }
    await page.keyboard.press("Space");
    await page.waitForFunction("son.playing", null, { timeout: 15000, polling: 100 });
    await page.evaluate("window.peak = -Infinity; window.framesSeen = 0");
    await page.waitForTimeout(2500);
    // NASA's video may still be loading on a slow machine: give it 5 s to come into step, then measure.
    if (ids[k] === "carbon-dioxide") await page.waitForFunction("(() => { const v = document.getElementById('video'); return !v.paused && !v.seeking && Math.abs(v.currentTime - son.mediaTime()) < 0.4; })()", null, { timeout: 5000, polling: 50 }).catch(() => {});
    const tp = await page.evaluate("Math.round(window.peak * 10) / 10");
    const extra = ids[k] === "carbon-dioxide"
      ? await page.evaluate("Math.abs(document.getElementById('video').currentTime - son.mediaTime()).toFixed(2)") : null;
    check(`${ids[k]}: plays`, tp > -40 && tp < 0, `peak ${tp} dB${extra !== null ? `, video off by ${extra} s` : ""}`);
    if (extra !== null) check(`${ids[k]}: NASA video in step with the sound`, Number(extra) < 0.4);
    await page.keyboard.press("w");
    const wk = await live();
    check(`${ids[k]}: where am I`, wk.includes(`Track ${k + 1} of`)
      && (ids[k] !== "ocean-currents" || /The scan line is at/.test(wk)), wk.slice(0, 140));
    if (["ocean-currents", "el-nino"].includes(ids[k])) {
      // A world map from NASA's film: our globe shows it (with the planet's own land), and the scan line moves west to east.
      const sweep = await page.evaluate(async () => {
        const a = son.headLon(); await new Promise((r) => setTimeout(r, 700)); const b = son.headLon();
        return { a, b, globe: !document.getElementById("globe").hidden, video: !document.getElementById("video-wrap").hidden, full: window.globe ? window.globe.full : false };
      });
      check(`${ids[k]}: globe with a scan line moving west to east`, sweep.globe && !sweep.video && !sweep.full && sweep.b > sweep.a,
        `${sweep.a?.toFixed(1)} to ${sweep.b?.toFixed(1)} degrees`);
    }
    if (ids[k] === "ocean-currents") check("ocean-currents: its guided lesson is shown, L in the help", await page.evaluate("!!window.lesson && !document.getElementById('lesson').hidden && !document.getElementById('to-lesson').hidden"));
    if (ids[k] === "el-nino") {
      // A place in the warm Pacific in 2026: said in degrees C from normal, warm or cool.
      const nino = await page.evaluate(async () => { const i = son.frames.findIndex((f) => f.when === "September 2026"); return son.probe(3, 9, i); });   // 145 degrees west, 5 south: the El Niño box
      check("el-nino: a spot is said in degrees from normal", /degrees C (warmer|cooler) than normal|close to normal/.test(nino || ""), nino);
      // A note's ripple, half-way through its life on this pale map: look along the ring, in the picture itself.
      const ring = await page.evaluate(() => {
        const g = window.globe;
        if (!g) return null;
        const was = { yaw: g.yaw, tilt: g.tilt, headLon: g.headLon, pings: g.pings, cell: g.cell };
        const gl = g.gl, d = Math.PI / 180, R = (Math.min(gl.drawingBufferWidth, gl.drawingBufferHeight) * g.scale) / 2;
        const look = (pings) => {
          Object.assign(g, { yaw: -125, tilt: 0, headLon: 999, cell: [-1, -1], pings, shown: null });
          g.draw();
          const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, px = new Uint8Array(w * h * 4), out = [];
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
          const r = Math.sin((0.6 + 7 * 0.75) * d) * R;      // where the ring is at half its life
          for (let a = 0; a < 360; a += 5) {
            const i = 4 * (Math.floor(h / 2 + r * Math.sin(a * d)) * w + Math.floor(w / 2 + r * Math.cos(a * d)));
            out.push([px[i], px[i + 1], px[i + 2]]);
          }
          return out;
        };
        const bare = look([]), rung = look([{ lon: -125, lat: 0, kind: 2, born: performance.now() - 900 }]);
        Object.assign(g, was, { shown: null });
        return bare.reduce((sum, c, k) => sum + Math.hypot(...c.map((v, j) => v - rung[k][j])), 0) / bare.length;
      });
      check("el-nino: a note's ripple stands out on the pale sea", ring === null || ring > 60, `colour change ${ring?.toFixed(0)}`);
    }
    // A line moving south (sea heat, score.sweep.scan): its latitude, degrees Celsius, and the ears turned round.
    const headLat = await page.evaluate("son.scan === 'south' ? son.headLat(true) : null");
    if (headLat !== null) {
      check(`${ids[k]}: the line moves south; W says its latitude, degrees Celsius and west = left`,
        headLat <= 90 && headLat >= -90 && /scan line is at \d+ degrees (north|south)|the equator/.test(wk)
        && wk.includes("degrees Celsius") && wk.includes("West is your left ear"), wk.slice(0, 220));
      check(`${ids[k]}: the globe draws a line of latitude`, await page.evaluate("!window.globe || window.globe.scanLat === true"));
      const tune = await page.evaluate(() => {
        const seg = son.player.segments[0], pitch = [];
        for (let s = 0; s < seg.steps; s++) for (const e of son.mapping.planStep(son.track, seg, s).events.slice(0, 1)) pitch.push(e.midi);
        const peak = pitch.indexOf(Math.max(...pitch));
        const rises = pitch.slice(0, peak + 1).filter((m, i, a) => i && m > a[i - 1]).length, falls = pitch.slice(peak).filter((m, i, a) => i && m < a[i - 1]).length;
        return { notes: pitch.length, low: Math.min(...pitch), high: Math.max(...pitch), first: pitch[0], rises, falls, at: peak / pitch.length };
      });
      check(`${ids[k]}: the temperature melody climbs to the tropics and falls again`, tune.notes >= 20 && tune.high - tune.low >= 12 && tune.rises >= 4 && tune.falls >= 4 && tune.at > 0.25 && tune.at < 0.75, JSON.stringify(tune));
    }
    await page.keyboard.press("Space");   // pause
    if (extra !== null) {
      // With no frame drawn since Space, the video still starts with the sound.
      await page.keyboard.press("Home");
      await holdFrames();
      await page.keyboard.press("Space");
      await page.waitForFunction("son.playing && son.mediaTime() > 1.5", null, { timeout: 15000, polling: 50 });
      const v = await page.evaluate("(() => { const v = document.getElementById('video'); return { paused: v.paused, off: +Math.abs(v.currentTime - son.mediaTime()).toFixed(2) }; })()");
      await page.keyboard.press("Space");
      await releaseFrames();
      check(`${ids[k]}: the video starts with the sound, with no frame drawn`, !v.paused && v.off < 0.4, JSON.stringify(v));
    }
    const axe = await page.evaluate(AXE);
    check(`${ids[k]}: axe`, axe.violations.length === 0, axe.violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ") || `${axe.passes.length} rules passed`);
    // Hear an example, then its meaning is spoken.
    const demo = await page.evaluate(() => { const b = document.querySelector("#demos button"); b.click(); return b.querySelector("b").textContent; });
    await page.waitForFunction("document.getElementById('live').textContent.length > 20 && !document.getElementById('live').textContent.startsWith('Paused')", null, { timeout: 8000, polling: 100 });
    check(`${ids[k]}: example "${demo}" plays and explains`, true, (await live(0)).slice(0, 60));
    // Explore one place.
    await enter("#places button:first-child");
    const pr = await heard("Ulaanbaatar.");
    check(`${ids[k]}: Ulaanbaatar button`, pr.startsWith("Ulaanbaatar.") && !!(await page.evaluate("window.lastProbe")), pr.slice(0, 110));
    // Offline render for Save as audio file.
    const wav = await page.evaluate(async () => {
      const b = await son.renderOffline(6);
      const l = b.getChannelData(0), r = b.getChannelData(1);
      let pk = 0, sum = 0;
      for (let i = 0; i < l.length; i++) { pk = Math.max(pk, Math.abs(l[i]), Math.abs(r[i])); sum += l[i] * l[i]; }
      return { peakDb: +(20 * Math.log10(pk)).toFixed(1), rmsDb: +(10 * Math.log10(sum / l.length)).toFixed(1) };
    });
    check(`${ids[k]}: audio file render`, wav.peakDb < 0 && wav.rmsDb > -50, JSON.stringify(wav));
    // About this track: what, who, when, where, why, how, and where it comes from. The numbers as CSV.
    const about = await page.evaluate(() => ({ dt: document.querySelectorAll("#about-list dt").length, chain: document.querySelectorAll("#about-chain li").length, hidden: document.getElementById("about-sound").hidden }));
    check(`${ids[k]}: About this track has the six answers and where it comes from`, !about.hidden && about.dt === 6 && about.chain >= 4, JSON.stringify(about));
    const [dl] = await Promise.all([page.waitForEvent("download"), enter("#csv")]);
    const csv = require("fs").readFileSync(await dl.path(), "utf8");
    check(`${ids[k]}: CSV has its source, units and rows`, dl.suggestedFilename() === `earth-jukebox-${ids[k]}.csv` && csv.startsWith("# ") && csv.includes("Units:") && csv.split("\n").length > 100, `${dl.suggestedFilename()}, ${csv.split("\n").length} lines`);
    // Compare with previous part: only where the track has it (lightning), by key C and the checkbox.
    const canCompare = await page.evaluate("son.canCompare");
    check(`${ids[k]}: compare control shown only where it works`, (await page.isVisible("#compare")) === canCompare);
    if (canCompare) {
      await page.focus("#keys");
      await page.keyboard.press("Home");
      await page.keyboard.press("c");
      const on = await live(300);
      check(`${ids[k]}: C turns on compare and explains the first part`, on.startsWith("Compare with previous part on") && on.includes("nothing to compare") && await page.isChecked("#compare"), on.slice(0, 90));
      await page.keyboard.press("ArrowRight");
      check(`${ids[k]}: compare names both parts (after the key's own name)`, /^Next map\. Part 2 of \d+ compared with Part 1\./.test(await live()), await live(0));
      await page.keyboard.press("d");
      check(`${ids[k]}: D describes the change`, /compared with Part 1\. Lightning grew in/.test(await live()), (await live(0)).slice(0, 90));
      const cmp = await page.evaluate(async () => { const b = await son.renderOffline(4); let pk = 0; for (const x of b.getChannelData(0)) pk = Math.max(pk, Math.abs(x)); return +(20 * Math.log10(pk)).toFixed(1); });
      check(`${ids[k]}: compare pass renders`, cmp < 0 && cmp > -40, `peak ${cmp} dB`);
      await page.keyboard.press("c");
      check(`${ids[k]}: C turns compare off`, (await live()).startsWith("Compare off") && !(await page.isChecked("#compare")));
    }
    // Listen to: where the track has layers (aerosols), a radio group of All and each layer, and
    // a letter for each in the player, never outside it.
    const lay = await page.evaluate(() => son.layers.map((L) => ({ id: L.id, name: L.name, key: L.key })));
    check(`${ids[k]}: Listen to shown only where it works`, (await page.isVisible("#listen-field")) === lay.length > 0);
    // Continuous sound: offered only where the track plays notes, and it reaches the engine.
    const notes = await page.evaluate("son.hasNotes");
    check(`${ids[k]}: Continuous offered only on note tracks`, (await page.isVisible("#continuous")) === notes);
    if (notes) {
      await page.evaluate(() => document.getElementById("continuous").click());
      const on = await page.evaluate("son.settings.continuous === true");
      await page.evaluate(() => document.getElementById("continuous").click());
      check(`${ids[k]}: Continuous turns on and off`, on && !(await page.evaluate("son.settings.continuous")));
    }
    if (lay.length) {
      const radios = await page.evaluate(() => [...document.querySelectorAll("#listen-field input")].map((r) => ({ id: r.id, type: r.type, name: r.name, checked: r.checked })));
      check(`${ids[k]}: Listen to is one radio group, All first and chosen`,
        (await page.textContent("#listen-field legend")).trim() === "Listen to" && radios.length === lay.length + 1
        && radios.every((r) => r.type === "radio" && r.name === "listen") && radios[0].id === "listen-all" && radios[0].checked,
        radios.map((r) => r.id).join(", "));
      await page.focus("#listen-all");
      await page.keyboard.press("ArrowRight");
      const moved = await spoken();
      check(`${ids[k]}: arrow key chooses ${lay[0].name} and says so`, moved.startsWith(`${lay[0].name} only.`)
        && await page.isChecked(`#listen-${lay[0].id}`) && await page.evaluate(`son.solo === "${lay[0].id}"`), moved);
      await page.focus("#keys");
      for (const L of lay) {
        await page.keyboard.press(L.key.toLowerCase());
        const said = await spoken();
        check(`${ids[k]}: ${L.key} chooses ${L.name}`, said.startsWith(`${L.name} only.`)
          && await page.isChecked(`#listen-${L.id}`) && await page.evaluate(`son.solo === "${L.id}"`), said);
      }
      await page.keyboard.press("w");
      const where = await live();
      check(`${ids[k]}: W says what you listen to and what is under the line`,
        where.includes(`Listening to ${lay[lay.length - 1].name.toLowerCase()} only`) && where.includes("scan line is at"), where.slice(0, 160));
      await page.keyboard.press("a");
      const all = await spoken();
      check(`${ids[k]}: A goes back to all`, /^All \w+ /.test(all) && await page.isChecked("#listen-all") && await page.evaluate("son.solo === null"), all);
      await page.keyboard.press("h");
      const help = await live();
      check(`${ids[k]}: H lists the letters`, help.includes("A: all") && lay.every((L) => help.includes(`${L.key}: ${L.name.toLowerCase()} only`)));
      await page.focus("#title");
      await page.evaluate(() => { document.getElementById("live").textContent = "x"; });
      await page.keyboard.press(lay[0].key.toLowerCase());
      check(`${ids[k]}: layer letters are ignored outside the player`, (await live()) === "x" && await page.evaluate("son.solo === null"));
    }
    // Region or stories (score.views): where the track has them, a radio group with "Whole map" first,
    // and a letter (R) in the player that moves to the next one, never outside it.
    const vw = await page.evaluate(() => ({ legend: son.score.views?.legend, key: son.score.views?.key, options: son.viewOptions.map((o) => ({ id: o.id, name: o.name })) }));
    check(`${ids[k]}: views shown only where they exist`, (await page.isVisible("#view-field")) === vw.options.length > 0);
    if (vw.options.length) {
      const first = vw.options[0];
      const radios = await page.evaluate(() => [...document.querySelectorAll("#view-field input")].map((r) => ({ id: r.id, type: r.type, name: r.name, checked: r.checked })));
      check(`${ids[k]}: ${vw.legend} is one radio group, Whole map first and chosen`,
        (await page.textContent("#view-field legend")).trim() === vw.legend && radios.length === vw.options.length + 1
        && radios.every((r) => r.type === "radio" && r.name === "view") && radios[0].id === "view-whole" && radios[0].checked,
        radios.map((r) => r.id).join(", "));
      await page.focus("#view-whole");
      await page.keyboard.press("ArrowRight");
      const moved = await spoken();
      check(`${ids[k]}: arrow key chooses ${first.name} and says so`, moved.startsWith(first.name) && moved.endsWith("Press Space to play.")
        && await page.isChecked(`#view-${first.id}`) && await page.evaluate(`son.view && son.view.id === "${first.id}"`), moved);
      // Play inside it: sound, and the scan line stays inside the window being heard.
      await page.focus("#keys");
      await page.keyboard.press("Space");
      await page.waitForFunction("son.playing", null, { timeout: 15000, polling: 100 });
      await page.evaluate("window.peak = -Infinity");
      await page.waitForTimeout(2500);
      const vp = await page.evaluate("Math.round(window.peak * 10) / 10");
      const inBox = await page.evaluate(() => { const b = son.boxOf(), l = son.headLon(true); return !!b && l >= b[0] - 0.01 && l <= b[2] + 0.01; });
      check(`${ids[k]}: ${first.name} plays inside its window`, vp > -45 && vp < 0 && inBox, `peak ${vp} dB`);
      await page.keyboard.press("w");
      const wv = await live();
      check(`${ids[k]}: W names ${first.name}`, wv.includes(`${vw.legend}: ${first.name}.`) && wv.includes("percent of the way across"), wv.slice(0, 160));
      await page.keyboard.press("d");
      const dv = await live();
      const when0 = await page.evaluate("son.frames[son.index].when");
      check(`${ids[k]}: D describes the map heard`, dv.startsWith(`Describe. Paused. ${when0}.`), dv.slice(0, 120));
      const render = await page.evaluate(async () => { const b = await son.renderOffline(4); let pk = 0; for (const x of b.getChannelData(0)) pk = Math.max(pk, Math.abs(x)); return +(20 * Math.log10(pk)).toFixed(1); });
      check(`${ids[k]}: ${first.name} renders to an audio file`, render < 0 && render > -60, `peak ${render} dB`);
      // R: every option in turn, then back to the whole map; named first ("Region. Ukraine, …").
      for (const o of vw.options.slice(1)) {
        await page.keyboard.press(vw.key.toLowerCase());
        const said = await spoken();
        check(`${ids[k]}: ${vw.key} moves to ${o.name}`, said.startsWith(`${vw.legend}. ${o.name}`) && await page.isChecked(`#view-${o.id}`), said.slice(0, 100));
      }
      await page.keyboard.press(vw.key.toLowerCase());
      const back = await spoken();
      check(`${ids[k]}: ${vw.key} comes back to the whole map`, back.startsWith(`${vw.legend}. Whole map`) && await page.isChecked("#view-whole")
        && await page.evaluate("son.view === null"), back.slice(0, 100));
      await page.keyboard.press("h");
      check(`${ids[k]}: H lists ${vw.key}`, (await live()).includes(`${vw.key}: ${vw.legend.toLowerCase()}: whole map`));
      // NASA's stories: one native button each; Enter on one plays that story at once, and it shows as pressed.
      const stories = await page.evaluate(() => [...document.querySelectorAll("#story-buttons button")].map((b) => b.id));
      const storyFrames = await page.evaluate(() => (son.viewOptions.find((o) => o.unit === "story")?.frames ?? []).map((f) => f.when));
      check(`${ids[k]}: a story button for each story, only where there are stories`, (await page.isVisible("#story-list")) === storyFrames.length > 0 && stories.length === storyFrames.length, stories.join(", "));
      if (stories.length > 1) {
        await page.focus(`#${stories[1]}`);
        await page.keyboard.press("Enter");
        await page.waitForFunction("son.playing", null, { timeout: 15000, polling: 100 });
        const said = await spoken();
        check(`${ids[k]}: Enter on a story button plays "${storyFrames[1]}"`, said.startsWith(`Playing ${storyFrames[1]}.`) && await page.evaluate("son.index === 1 && son.view && son.view.unit === 'story'")
          && (await page.getAttribute(`#${stories[1]}`, "aria-pressed")) === "true", said.slice(0, 90));
        const notes = await page.evaluate(() => { let n = 0; for (const seg of son.player.segments) for (let c = 0; c < seg.steps; c++) n += son.mapping.planStep(son.track, seg, c).events.filter((e) => e.voice === "story").length; return n; });
        check(`${ids[k]}: every story has its own instrument's notes`, notes > 60, `${notes} notes in all`);
        await page.focus("#keys");
        await page.keyboard.press("Space");   // pause
        await page.keyboard.press(vw.key.toLowerCase());   // back to the whole map
        await live(500);                                    // let its answer be spoken before the next check
      }
      check(`${ids[k]}: Mystery place only where there is a decade`, (await page.isVisible("#mystery")) === (await page.evaluate("son.whole.chapters.some((c) => c.frames.some((f) => f.decade))")));
      if (await page.isVisible("#mystery")) {
        await enter("#mystery-play");
        const asked = await spoken();
        check(`${ids[k]}: a mystery place names nothing, then asks`, /^Play a mystery place\. A mystery place: twelve notes/.test(asked) && await page.isVisible("#mystery-guess"), asked.slice(0, 90));
        await page.evaluate(() => document.querySelector("#mystery-options input").click());
        await page.waitForTimeout(300);
        const res = await page.evaluate(() => document.getElementById("mystery-result").textContent);
        check(`${ids[k]}: the guess is answered and the place revealed`, /^(Yes!|Not quite: you chose .+\.) It was .+\. .*light/.test(res), res.slice(0, 120));
      }
      check(`${ids[k]}: the flat map shows every window`, await page.evaluate(() => document.getElementById("view-map").hidden || document.querySelectorAll("#view-map-boxes .view-box").length >= 1));
      await page.focus("#title");
      await page.evaluate(() => { document.getElementById("live").textContent = "x"; });
      await page.keyboard.press(vw.key.toLowerCase());
      check(`${ids[k]}: ${vw.key} is ignored outside the player`, (await live()) === "x" && await page.evaluate("son.view === null"));
    }
  }

  // ---- The globe rests: with nothing moving, it is not drawn again and again (older laptops, batteries).
  const rests = await page.evaluate(async () => {
    const g = window.globe;
    if (!g) return 0;
    const spin = g.spin, draw = g.gl.drawElements.bind(g.gl);
    let n = 0;
    g.spin = false; g.targetYaw = g.targetTilt = null; g.pings = [];
    await new Promise((r) => setTimeout(r, 6000));   // the idle turn and the last fade ease out
    g.gl.drawElements = (...a) => { n++; draw(...a); };
    await new Promise((r) => setTimeout(r, 1500));
    delete g.gl.drawElements;
    g.spin = spin;
    return n;
  });
  check("the globe rests when nothing moves", rests <= 1, `${rests} drawings in 1.5 s`);

  // ---- Guide me: the page one part at a time. Never plays sound; Escape closes it and gives focus back.
  await enter("#guide-start");
  const g1 = await page.evaluate(() => ({ open: !document.getElementById("guide").hidden, count: document.getElementById("guide-count").textContent, focus: document.activeElement.id, ring: !!document.querySelector(".guide-ring"), playing: !!(window.son && son.playing) }));
  check("Guide me opens at step 1, rings the real part and takes focus into the panel", g1.open && /^Step 1 of \d+/.test(g1.count) && g1.focus === "guide-next" && g1.ring && !g1.playing, JSON.stringify(g1));
  await page.keyboard.press("Enter");
  check("Guide me: Next goes to step 2", (await page.textContent("#guide-count")).startsWith("Step 2 of"));
  await page.keyboard.press("Escape");
  const g2 = await page.evaluate(() => ({ hidden: document.getElementById("guide").hidden, focus: document.activeElement.id, ring: !!document.querySelector(".guide-ring") }));
  check("Escape closes the guide and returns focus to its button", g2.hidden && g2.focus === "guide-start" && !g2.ring, JSON.stringify(g2));

  // ---- Play the whole jukebox: names track 1, then Escape stops it and it never moves on.
  await enter("#show");
  await page.waitForFunction("document.getElementById('live').textContent.startsWith('Track 1 of')", null, { timeout: 30000, polling: 100 });
  check("the whole jukebox names each track first", (await live(0)).includes("NASA's source:"), (await live(0)).slice(0, 100));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(8000);
  check("Escape stops the whole jukebox for good", (await page.evaluate("window.son.score.id")) === ids[0] && !(await page.evaluate("son.playing")));

  // ---- Sliders keep their own arrow keys and speak each spot.
  await page.focus("#lon");
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(400);
  await page.waitForFunction(() => /degrees/.test(document.getElementById("live").textContent), null, { timeout: 15000, polling: 100 }).catch(() => {});
  check("west-east slider: arrow key plays a spot", /degrees/.test(await live(0)), (await live(0)).slice(0, 90));

  // ---- Escape stops everything, from anywhere.
  await page.focus("#keys");
  await page.keyboard.press("Space");
  await page.waitForFunction("son.playing", null, { timeout: 10000, polling: 100 });
  await page.focus("#volume");
  await page.keyboard.press("Escape");
  check("Escape stops sound and says so", (await live()) === "Stopped." && !(await page.evaluate("son.playing")));

  // ---- No keyboard trap: Tab visits every control and leaves the page.
  // Start on the skip link, then Tab until focus leaves the page: every stop is recorded.
  await page.focus(".skip");
  const seen = ["skip"];
  for (let i = 0; i < 150; i++) {
    await page.keyboard.press("Tab");
    const id = await page.evaluate(() => { const a = document.activeElement; return a === document.body ? "BODY" : a.classList.contains("skip") ? "skip" : a.id || a.textContent.trim().slice(0, 20) || a.tagName; });
    if (id === "BODY" || id === "skip") break;
    seen.push(id);
  }
  // Every enabled control (Previous and Next are disabled on a one-map track), and the Listen to
  // group where it is shown (Tab lands on its chosen radio).
  const want = await page.evaluate(() => [
    ...["keys", "play", "prev", "next", "where", "describe", "help", "lon", "lat", "volume", "announce", "mono", "speak", "save"].filter((id) => !document.getElementById(id).disabled),
    ...(document.getElementById("listen-field").hidden ? [] : [document.querySelector("#listen-field input:checked").id]),
    ...(document.getElementById("view-field").hidden ? [] : [document.querySelector("#view-field input:checked").id]),
  ]);
  const missing = want.filter((x) => !seen.includes(x));
  check("Tab walks the whole page without a trap", !missing.length && seen.length < 150, `${seen.length} stops${missing.length ? `, never reached: ${missing}` : ""}`);
  // Every focused control shows a visible focus ring.
  await page.focus("#play");
  const ring = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  check("focus ring visible", ring !== "none", ring);

  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  server.close();
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); server.close(); process.exit(1); });
