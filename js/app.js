(() => {
  "use strict";

  const $ = (s, el = document) => el.querySelector(s);
  const LABEL = { plain: "Plain", antithetic: "Antithetic", control: "Control variate", combined: "Antithetic + control" };
  const CSV_NAME = { plain: "plain", antithetic: "antithetic", control: "control", combined: "anti_control" };
  const SERIES = { plain: "--s1", antithetic: "--s2", control: "--s3", combined: "--s4" };
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const commas = (x) => Math.round(x).toLocaleString("en-US");
  function sig(x, n = 3) {
    if (!Number.isFinite(x)) return "–";
    if (Math.abs(x) >= 10 ** n) return commas(x);
    return x.toLocaleString("en-US", { minimumSignificantDigits: n, maximumSignificantDigits: n });
  }
  const fixed = (x, d) => (Number.isFinite(x) ? x.toFixed(d) : "–");
  const rate = (x) => (x >= 1e9 ? `${sig(x / 1e9)} G` : x >= 1e6 ? `${sig(x / 1e6)} M` : `${sig(x / 1e3)} k`);

  // ---- the option ---------------------------------------------------------------------------------

  const form = $("#option");
  function readOption() {
    const f = new FormData(form);
    const num = (k) => Number(f.get(k));
    return {
      product: f.get("product"), type: f.get("type"), spot: num("spot"), strike: num("strike"),
      rate: num("rate"), vol: num("vol"), maturity: num("maturity"),
      dates: f.get("product") === "asian" ? Math.max(2, Math.min(250, Math.round(num("dates")))) : 1,
    };
  }
  const european = (o) => ({ ...o, product: "european", dates: 1 });
  const payoff = (o, s) => Math.max(o.type === "call" ? s - o.strike : o.strike - s, 0);

  function syncProduct() {
    const asian = new FormData(form).get("product") === "asian";
    document.querySelectorAll(".asian-only").forEach((el) => { el.hidden = !asian; });
  }
  form.addEventListener("change", (e) => { if (e.target.name === "product") syncProduct(); });
  syncProduct();

  function showTruth(o) {
    const el = $("#truth");
    if (o.product === "european") {
      el.innerHTML = `Black-Scholes price: <b>${fixed(MC.blackScholes(o), 4)}</b>. Every estimate below should land on it, within its error bar.`;
    } else {
      el.innerHTML = `No formula exists for this price. The control variate uses the same option on the geometric average, whose price is exact: <b>${fixed(MC.geometricAsian(o), 4)}</b>; the arithmetic ${o.type === "call" ? "call is always worth more" : "put is always worth less"}.`;
    }
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    let o;
    try {
      o = readOption();
      MC.blackScholes(o);
      if (!(o.spot > 0 && o.strike > 0 && o.vol >= 0 && o.maturity > 0)) throw new Error("Spot, strike and years must be positive, volatility not negative.");
    } catch (err) {
      $("#truth").textContent = err.message;
      return;
    }
    showTruth(o);
    drawPaths(o);
    runRace(o);
    runMany(o);
  });

  // ---- Figure 1: paths and where they end -----------------------------------------------------------

  let pathAnim = 0;
  function setupCanvas(c) {
    const dpr = window.devicePixelRatio || 1;
    const r = c.getBoundingClientRect();
    c.width = Math.round(r.width * dpr);
    c.height = Math.round(r.height * dpr);
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g, w: r.width, h: r.height };
  }

  function drawPaths(o) {
    cancelAnimationFrame(pathAnim);
    const shown = 300, histN = 20000;
    const m = o.product === "asian" ? o.dates : 1;
    const per = o.product === "asian" ? Math.max(1, Math.ceil(120 / m)) : 120;  // steps between dates
    const steps = o.product === "asian" ? m * per : 120;
    const pts = MC.samplePaths(o, shown, steps, 101);
    const under = MC.underlyings(o, histN, 202);
    const df = Math.exp(-o.rate * o.maturity);

    // what each drawn path pays on
    const pays = new Float64Array(shown);
    for (let p = 0; p < shown; ++p) {
      if (o.product === "asian") {
        let s = 0;
        for (let i = 1; i <= m; ++i) s += pts[p * (steps + 1) + i * per];
        pays[p] = s / m;
      } else pays[p] = pts[p * (steps + 1) + steps];
    }
    // vertical scale: central 99% of path points and outcomes, and the strike
    const sorted = Float64Array.from(under).sort();
    let lo = Math.min(sorted[Math.floor(0.005 * histN)], o.strike, o.spot);
    let hi = Math.max(sorted[Math.floor(0.995 * histN)], o.strike, o.spot);
    for (let i = 0; i < pts.length; i += 7) { lo = Math.min(lo, pts[i]); hi = Math.max(hi, pts[i]); }
    const pad = 0.04 * (hi - lo);
    lo = Math.max(0, lo - pad); hi += pad;

    const fan = setupCanvas($("#fan")), hist = setupCanvas($("#hist"));
    const L = 52, T = 10, B = 30;
    const y = (s) => T + ((hi - s) / (hi - lo)) * (fan.h - T - B);
    const x = (i) => L + (i / steps) * (fan.w - L - 8);
    const ink2 = css("--ink2"), muted = css("--muted"), rule = css("--rule"), itm = css("--itm"), otm = css("--otm"), ink = css("--ink");
    const font = `12px ${css("--sans")}`;

    function frame(upto) {
      const g = fan.g;
      g.clearRect(0, 0, fan.w, fan.h);
      g.font = font;
      g.fillStyle = ink2;
      g.textAlign = "right";
      for (const t of niceTicks(lo, hi, 5)) {
        g.strokeStyle = rule; g.lineWidth = 1;
        g.beginPath(); g.moveTo(L, y(t)); g.lineTo(fan.w - 8, y(t)); g.stroke();
        g.fillText(Number.isInteger(t) ? String(t) : sig(t, 3), L - 6, y(t) + 4);
      }
      g.textAlign = "left";
      g.fillText("today", x(0), fan.h - 10);
      g.textAlign = "right";
      g.fillText(`${o.maturity} year${o.maturity === 1 ? "" : "s"}`, x(steps), fan.h - 10);
      g.textAlign = "center";
      if (o.product === "asian") {
        g.strokeStyle = muted;
        for (let i = 1; i <= m; ++i) { g.beginPath(); g.moveTo(x(i * per), fan.h - B); g.lineTo(x(i * per), fan.h - B + 5); g.stroke(); }
        g.fillText("averaging dates", (x(0) + x(steps)) / 2, fan.h - 10);
      }
      g.lineWidth = 1;
      for (let p = 0; p < upto; ++p) {
        const win = payoff(o, pays[p]) > 0;
        g.strokeStyle = win ? itm : otm;
        g.globalAlpha = win ? 0.45 : 0.35;
        g.beginPath();
        g.moveTo(x(0), y(pts[p * (steps + 1)]));
        for (let i = 1; i <= steps; ++i) g.lineTo(x(i), y(pts[p * (steps + 1) + i]));
        g.stroke();
      }
      g.globalAlpha = 1;
      g.setLineDash([5, 4]);
      g.strokeStyle = ink; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(L, y(o.strike)); g.lineTo(fan.w, y(o.strike)); g.stroke();
      g.setLineDash([]);
      g.textAlign = "left"; g.fillStyle = ink;
      g.fillText(`strike ${sig(o.strike, 3)}`, L + 6, y(o.strike) - 6);
    }

    // sideways histogram on the same vertical scale
    const bins = 50, counts = new Array(bins).fill(0);
    for (const s of under) {
      const k = Math.floor(((s - lo) / (hi - lo)) * bins);
      if (k >= 0 && k < bins) counts[k]++;
    }
    const most = Math.max(...counts);
    const h = hist.g;
    h.clearRect(0, 0, hist.w, hist.h);
    for (let k = 0; k < bins; ++k) {
      const s0 = lo + (k / bins) * (hi - lo), s1 = lo + ((k + 1) / bins) * (hi - lo);
      const win = payoff(o, (s0 + s1) / 2) > 0;
      h.fillStyle = win ? itm : otm;
      const top = y(s1), bottom = y(s0);
      h.fillRect(2, top + 0.5, (counts[k] / most) * (hist.w - 12), Math.max(1, bottom - top - 1));
    }
    h.setLineDash([5, 4]); h.strokeStyle = ink; h.lineWidth = 1.5;
    h.beginPath(); h.moveTo(0, y(o.strike)); h.lineTo(hist.w, y(o.strike)); h.stroke();
    h.setLineDash([]);

    let inMoney = 0, sum = 0;
    for (const s of under) { const v = payoff(o, s); if (v > 0) ++inMoney; sum += v; }
    const est = (df * sum) / histN;
    const exact = o.product === "european" ? `; Black-Scholes gives ${fixed(MC.blackScholes(o), 3)}` : "";
    $("#fig1-caption").textContent = `Left: ${shown} simulated paths over ${o.maturity} year${o.maturity === 1 ? "" : "s"}, blue where the option ends in the money. Right: where ${commas(histN)} paths end${o.product === "asian" ? " on average" : ""}, on the same scale. ${fixed((100 * inMoney) / histN, 1)}% finish in the money, and the average discounted payoff over these ${commas(histN)} paths is ${fixed(est, 3)}${exact}.`;

    if (reduceMotion) { frame(shown); return; }
    let upto = 0;
    const tick = () => {
      upto = Math.min(shown, upto + 8);
      frame(upto);
      if (upto < shown) pathAnim = requestAnimationFrame(tick);
    };
    tick();
  }

  function niceTicks(lo, hi, count) {
    const step0 = (hi - lo) / count;
    const mag = 10 ** Math.floor(Math.log10(step0));
    const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= step0);
    const out = [];
    for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) out.push(+t.toFixed(10));
    return out;
  }

  // ---- Figure 2: four estimators on four threads -----------------------------------------------------

  let raceWorkers = [];
  const raceData = {};

  function buildPanels() {
    $("#race").innerHTML = MC.METHODS.map((m) => `<div class="panel" id="panel-${m}">
      <h4><span style="color:var(${SERIES[m]})">■</span> ${LABEL[m]}</h4>
      <div class="read" id="read-${m}">waiting</div><div class="plot" id="plot-${m}"></div></div>`).join("");
  }
  buildPanels();

  function runRace(o) {
    raceWorkers.forEach((w) => w.terminate());
    raceWorkers = [];
    const n = Number($("#race-n").value);
    // keep an Asian run near 1.2e7 draws per thread
    const paths = o.product === "asian" ? Math.max(2000, 2 * Math.floor(Math.min(n, 1.2e7 / o.dates) / 2)) : n;
    // a fixed vertical scale: the plain estimator's 95% band at 1,000 paths, around the price
    const center = o.product === "european" ? MC.blackScholes(o) : MC.price(o, "combined", 20000, 9).price;
    const halfband = 1.96 * MC.price(o, "plain", 1000, 9).se * 1.15;
    const start = performance.now();
    let finished = 0;
    $("#race-status").textContent = `4 threads running, ${commas(paths)} paths each…`;
    $("#fig2-caption").textContent = o.product === "european"
      ? "The dashed line is the Black-Scholes price."
      : `No exact price exists for the Asian option; the dashed line is a separate high-accuracy estimate (${fixed(center, 4)}).`;
    for (const m of MC.METHODS) {
      const paired = m === "antithetic" || m === "combined";
      const samples = paired ? paths / 2 : paths;
      const at = [];
      for (let s = paired ? 250 : 500; s < samples; s = Math.ceil(s * 1.15)) at.push(s);
      raceData[m] = { o, ticks: [], final: null, paths, paired, center, halfband };
      const w = new Worker("js/worker.js?v=2");
      w.onmessage = (e) => {
        const d = e.data, r = raceData[m];
        if (d.kind === "tick") r.ticks.push({ n: d.samples * (paired ? 2 : 1), price: d.price, se: d.se, ms: d.ms });
        else if (d.kind === "final") {
          r.final = { n: paths, price: d.price, se: d.se, ms: d.ms };
          r.ticks.push(r.final);
          if (++finished === 4) {
            $("#race-status").textContent = `Done: 4 threads, ${((performance.now() - start) / 1000).toFixed(1)} s wall time.`;
          }
        } else if (d.kind === "error") $("#race-status").textContent = d.message;
        schedule();
      };
      w.postMessage({ kind: "race", job: 1, option: o, method: m, n: paths, seed: 42, at });
      raceWorkers.push(w);
    }
    schedule();
  }

  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; drawRace(); });
  }

  function drawRace() {
    for (const m of MC.METHODS) {
      const r = raceData[m];
      if (!r) continue;
      const W = 240, H = 190, L = 6, R = 14, T = 8, B = 22;
      const x0 = Math.log10(1000), x1 = Math.log10(r.paths);
      const sx = (n) => L + ((Math.log10(n) - x0) / Math.max(x1 - x0, 1e-9)) * (W - L - R);
      const ylo = r.center - r.halfband, yhi = r.center + r.halfband;
      const sy = (v) => T + ((yhi - Math.min(yhi, Math.max(ylo, v))) / (yhi - ylo)) * (H - T - B);
      const pts = r.ticks.filter((t) => t.n >= 1000);
      const color = `var(${SERIES[m]})`;
      let svg = `<rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="none" stroke="var(--rule)"/>`;
      for (let k = Math.ceil(x0); k <= Math.floor(x1); ++k) {
        svg += `<line x1="${sx(10 ** k)}" x2="${sx(10 ** k)}" y1="${T}" y2="${H - B}" stroke="var(--rule)"/>`;
        svg += `<text x="${sx(10 ** k)}" y="${H - 6}" font-size="11" text-anchor="middle" fill="var(--muted)">10${k === 3 ? "³" : k === 4 ? "⁴" : k === 5 ? "⁵" : k === 6 ? "⁶" : k === 7 ? "⁷" : ""}</text>`;
      }
      if (pts.length) {
        const up = pts.map((p) => `${sx(p.n).toFixed(1)},${sy(p.price + 1.96 * p.se).toFixed(1)}`);
        const down = pts.slice().reverse().map((p) => `${sx(p.n).toFixed(1)},${sy(p.price - 1.96 * p.se).toFixed(1)}`);
        svg += `<polygon points="${up.concat(down).join(" ")}" fill="${color}" opacity="0.22"/>`;
        svg += `<polyline points="${pts.map((p) => `${sx(p.n).toFixed(1)},${sy(p.price).toFixed(1)}`).join(" ")}" fill="none" stroke="${color}" stroke-width="2"/>`;
      }
      svg += `<line x1="${L}" x2="${W - R}" y1="${sy(r.center)}" y2="${sy(r.center)}" stroke="var(--ink)" stroke-dasharray="4 3"/>`;
      $(`#plot-${m}`).innerHTML = `<svg viewBox="0 0 ${W} ${H}" font-family="system-ui, sans-serif">${svg}</svg>`;
      const last = r.ticks[r.ticks.length - 1];
      $(`#read-${m}`).innerHTML = last
        ? `${commas(last.n)} paths${r.final ? ` · ${rate(r.paths / (r.final.ms / 1000))}/s` : ""}<br>${fixed(last.price, 4)} ± ${fixed(1.96 * last.se, 4)} (95%)`
        : "starting";
    }
  }

  // ---- Figure 3: two hundred independent runs on a thread pool ---------------------------------------

  const RUNS = 200;
  const POOL = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
  let runWorkers = [], runs = [], runCtx = null;
  const scaleCache = new Map();

  function runMany(opt) {
    runWorkers.forEach((w) => w.terminate());
    runWorkers = [];
    const o = european(opt);
    const method = $("#runs-method").value, n = Number($("#runs-n").value);
    const truth = MC.blackScholes(o);
    // fixed scale per option and N: about 4 plain standard errors either side
    const key = JSON.stringify([o.type, o.spot, o.strike, o.rate, o.vol, o.maturity, n]);
    if (!scaleCache.has(key)) {
      const sd = MC.price(o, "plain", 50000, 77).se * Math.sqrt(50000);
      scaleCache.set(key, 5.5 * sd / Math.sqrt(n));
    }
    runCtx = { o, method, n, truth, half: scaleCache.get(key), start: performance.now(), done: 0 };
    runs = [];
    $("#runs-status").textContent = `${POOL} threads running ${RUNS} runs…`;
    const seeds = Array.from({ length: RUNS }, (_, i) => 1000 + i);
    for (let t = 0; t < POOL; ++t) {
      const w = new Worker("js/worker.js?v=2");
      w.onmessage = (e) => {
        const d = e.data;
        if (d.kind === "run") { runs.push({ seed: d.seed, price: d.price, se: d.se }); scheduleRuns(); }
        else if (d.kind === "runs-done" && ++runCtx.done === POOL) {
          $("#runs-status").textContent = `Done: ${RUNS} runs on ${POOL} threads in ${((performance.now() - runCtx.start) / 1000).toFixed(1)} s.`;
        }
      };
      w.postMessage({ kind: "runs", job: 1, option: o, method, n, seeds: seeds.filter((_, i) => i % POOL === t) });
      runWorkers.push(w);
    }
    scheduleRuns();
  }

  let runsPending = false;
  function scheduleRuns() {
    if (runsPending) return;
    runsPending = true;
    requestAnimationFrame(() => { runsPending = false; drawRuns(); });
  }

  function drawRuns() {
    const c = runCtx;
    if (!c) return;
    const W = 920, H = 320, L = 56, R = 8, T = 28, B = 10;
    const lo = c.truth - c.half, hi = c.truth + c.half;
    const sy = (v) => T + ((hi - Math.min(hi, Math.max(lo, v))) / (hi - lo)) * (H - T - B);
    const bw = (W - L - R) / RUNS;
    let svg = "";
    for (const t of niceTicks(lo, hi, 5)) {
      svg += `<line x1="${L}" x2="${W - R}" y1="${sy(t)}" y2="${sy(t)}" stroke="var(--rule)"/>`;
      svg += `<text x="${L - 6}" y="${sy(t) + 4}" font-size="12" text-anchor="end" fill="var(--ink2)">${fixed(t, 2)}</text>`;
    }
    let cover = 0, seSum = 0, mean = 0;
    runs.forEach((r, i) => {
      const a = r.price - 1.96 * r.se, b = r.price + 1.96 * r.se;
      const hit = a <= c.truth && c.truth <= b;
      cover += hit;
      seSum += r.se;
      mean += r.price;
      const xm = L + (i + 0.5) * bw;
      svg += `<line x1="${xm.toFixed(1)}" x2="${xm.toFixed(1)}" y1="${sy(b).toFixed(1)}" y2="${sy(a).toFixed(1)}" stroke="${hit ? "var(--ink2)" : "var(--miss)"}" stroke-width="${Math.max(1.5, bw - 1.5).toFixed(1)}" opacity="${hit ? 0.55 : 0.95}"><title>seed ${r.seed}: ${fixed(r.price, 4)} ± ${fixed(1.96 * r.se, 4)}</title></line>`;
    });
    svg += `<line x1="${L}" x2="${W - R}" y1="${sy(c.truth)}" y2="${sy(c.truth)}" stroke="var(--ink)" stroke-width="1.5"/>`;
    // key above the plot, clear of the bars
    svg += `<line x1="${L}" x2="${L + 22}" y1="12" y2="12" stroke="var(--ink)" stroke-width="1.5"/><text x="${L + 28}" y="16" font-size="12" fill="var(--ink2)">Black-Scholes ${fixed(c.truth, 4)}</text>`;
    svg += `<line x1="${L + 200}" x2="${L + 200}" y1="5" y2="19" stroke="var(--ink2)" stroke-width="3" opacity="0.55"/><text x="${L + 208}" y="16" font-size="12" fill="var(--ink2)">95% interval containing it</text>`;
    svg += `<line x1="${L + 400}" x2="${L + 400}" y1="5" y2="19" stroke="var(--miss)" stroke-width="3"/><text x="${L + 408}" y="16" font-size="12" fill="var(--ink2)">missing it</text>`;
    $("#intervals").innerHTML = `<svg viewBox="0 0 ${W} ${H}" font-family="system-ui, sans-serif" role="img" aria-label="${runs.length} confidence intervals">${svg}</svg>`;
    if (runs.length) {
      mean /= runs.length;
      let sd = 0;
      for (const r of runs) sd += (r.price - mean) ** 2;
      sd = Math.sqrt(sd / Math.max(1, runs.length - 1));
      $("#fig3-caption").textContent = `${LABEL[c.method]}, ${commas(c.n)} paths per run: ${cover} of ${runs.length} intervals contain the true price (${fixed((100 * cover) / runs.length, 1)}%; with an honest error bar, 184 to 196 of 200 in most repeats). The estimates' actual spread is ${fixed(sd, 4)} against an average reported standard error of ${fixed(seSum / runs.length, 4)}.`;
    }
  }

  $("#race-run").addEventListener("click", () => runRace(readOption()));
  $("#runs-run").addEventListener("click", () => runMany(readOption()));
  $("#runs-method").addEventListener("change", () => runMany(readOption()));
  $("#runs-n").addEventListener("change", () => runMany(readOption()));
  window.addEventListener("resize", () => { clearTimeout(window.__rz); window.__rz = setTimeout(() => drawPaths(readOption()), 150); });

  // ---- results from the library (its committed results/*.csv) ----------------------------------------

  async function csv(name) {
    const text = await (await fetch(`data/${name}.csv?v=1`)).text();
    const meta = {}, lines = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line) continue;
      if (line.startsWith("#")) {
        const i = line.indexOf(":");
        meta[line.slice(2, i).trim()] = line.slice(i + 1).trim();
      } else lines.push(line.split(","));
    }
    const head = lines.shift();
    return { meta, rows: lines.map((l) => Object.fromEntries(head.map((h, i) => [h, l[i]]))) };
  }

  const cell = (r) => `${sig(+r.vrf_measured)}× <span class="paren">(${sig(+r.efficiency)}×)</span>`;
  function strikeTable(rows) {
    const body = [];
    for (const t of ["call", "put"])
      for (const k of ["80", "100", "120"]) {
        const by = (m) => rows.find((r) => r.type === t && r.strike === k && r.method === m);
        body.push(`<tr><td>${t === "call" ? "Call" : "Put"}, strike ${k}</td><td>${cell(by("antithetic"))}</td><td>${cell(by("control"))}</td><td>${cell(by("anti_control"))}</td></tr>`);
      }
    return `<thead><tr><th>Option</th><th>Antithetic</th><th>Control variate</th><th>Antithetic + control</th></tr></thead><tbody>${body.join("")}</tbody>`;
  }

  async function loadResults() {
    const [summary, asian, conv, gpu, gpuAsian, fp32, asianFp32] = await Promise.all(
      ["summary", "asian", "convergence", "gpu_throughput", "gpu_asian_throughput", "gpu_fp32", "gpu_asian_fp32"].map(csv));
    $("#summary").innerHTML = strikeTable(summary.rows);
    const showAsian = (m) => {
      $("#asian-table").innerHTML = strikeTable(asian.rows.filter((r) => r.dates === m));
      document.querySelectorAll(".seg-btn").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.m === m)));
    };
    document.querySelectorAll(".seg-btn").forEach((b) => b.addEventListener("click", () => showAsian(b.dataset.m)));
    showAsian("12");

    const cpu = Object.fromEntries(conv.rows.filter((r) => r.paths === "10000000").map((r) => [r.method, 1e7 / +r.seconds]));
    const g = (p, m) => gpu.rows.find((r) => r.precision === p && r.method === m && r.paths === "1000000000");
    $("#gpu-table").innerHTML = `<thead><tr><th>European, paths per second</th><th>One CPU core</th><th>GPU, FP64</th><th>GPU, FP32</th></tr></thead><tbody>` +
      MC.METHODS.map((m) => {
        const c = cpu[CSV_NAME[m]], a = +g("fp64", CSV_NAME[m]).paths_per_second, b = +g("fp32", CSV_NAME[m]).paths_per_second;
        return `<tr><td>${LABEL[m]}</td><td>${rate(c)}</td><td>${rate(a)} <span class="paren">(${Math.round(a / c)}×)</span></td><td>${rate(b)} <span class="paren">(${Math.round(b / c)}×)</span></td></tr>`;
      }).join("") + "</tbody>";
    const cpuAsian = (m, meth) => (+m * 1e9) / +asian.rows.find((x) => x.type === "call" && x.strike === "100" && x.dates === m && x.method === meth).ns_per_payoff;
    const ga = (p, m, meth) => gpuAsian.rows.find((r) => r.precision === p && r.dates === m && r.method === meth);
    const rowsA = [];
    for (const m of ["12", "250"])
      for (const meth of ["plain", "anti_control"]) {
        const c = cpuAsian(m, meth), f64 = +ga("fp64", m, meth).draws_per_second;
        const k32 = ga("fp32", m, meth), f32 = (+k32.paths * +m) / +k32.kernel_seconds;
        rowsA.push(`<tr><td>${m} dates, ${meth === "plain" ? "plain" : "antithetic + control"}</td><td>${rate(c)}</td><td>${rate(f64)} <span class="paren">(${Math.round(f64 / c)}×)</span></td><td>${rate(f32)} <span class="paren">(${commas(f32 / c)}×)</span></td></tr>`);
      }
    $("#gpu-asian-table").innerHTML = `<thead><tr><th>Asian, path-dates per second</th><th>One CPU core</th><th>GPU, FP64</th><th>GPU, FP32 (kernel)</th></tr></thead><tbody>${rowsA.join("")}</tbody>`;
    const worst = (rows) => Math.max(...rows.map((r) => Math.abs(+r.bias_over_se)));
    $("#gpu-note").textContent = `European figures are end to end at 10⁹ paths. FP32 keeps the statistics in FP64; it moves a price by at most ${worst(fp32.rows).toFixed(3)} standard errors (European, ${fp32.rows.length} runs) and ${worst(asianFp32.rows).toFixed(4)} (Asian, ${asianFp32.rows.length} runs). Asian FP32 runs are a few milliseconds long, so they are quoted kernel-only.`;
    const sm = summary.meta, gm = gpu.meta;
    $("#meta").textContent = `Benchmarks: ${sm.cpu}, ${sm.compiler}; ${gm.gpu}, CUDA ${gm["cuda runtime"]}.`;
  }
  loadResults().catch((err) => { $("#meta").textContent = `Could not load the results: ${err.message}`; });

  // ---- self-check: this engine against the C++ library -------------------------------------------------

  function checks() {
    const out = [];
    const add = (name, ok, detail) => out.push({ name, ok, detail });
    const kat = [
      [[0, 0, 0, 0], 0, 0, [0x6627e8d5, 0xe169c58d, 0xbc57ac4c, 0x9b00dbd8]],
      [[0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff], 0xffffffff, 0xffffffff, [0x408f276d, 0x41c83b0e, 0xa20bc7c6, 0x6d5451fd]],
      [[0x243f6a88, 0x85a308d3, 0x13198a2e, 0x03707344], 0xa4093822, 0x299f31d0, [0xd16cfe09, 0x94fdcceb, 0x5001e420, 0x24126ea1]],
    ];
    const w = new Uint32Array(4);
    add("Random numbers: Philox4x32-10 against Random123's known answers",
      kat.every(([c, k0, k1, want]) => { MC.philox(c[0], c[1], c[2], c[3], k0, k1, w); return want.every((v, i) => w[i] === v); }), "bit for bit");
    const pin = (g, want) => Math.max(...want.map((v) => Math.abs(g.next() - v)));
    const d1 = pin(new MC.Normals(42, 0), [0.28704190043009475, -1.4521371470450297, 2.2482116342226286, 0.034864603124465453]);
    const d2 = pin(new MC.Normals(42, 3, MC.PATH_LAYOUT), [3.193299603454288, 0.67506975788035328, -0.23122982310258605, -0.61059405885489126]);
    add("Normal draws: the C++ library's pinned values", Math.max(d1, d2) <= 1e-14, `max diff ${Math.max(d1, d2).toExponential(1)}`);
    const cdfRef = [[-37, 5.725571222524577e-300], [-5, 2.866515718791939e-07], [-1.96, 0.024997895148220435], [1.96, 0.9750021048517795]];
    const dc = Math.max(...cdfRef.map(([x, p]) => Math.abs(MC.cdf(x) / p - 1)));
    add("Normal CDF against mpmath at 50 digits", dc <= 1e-12, `max rel ${dc.toExponential(1)}`);
    const bs = [[100, 100, 0.05, 0.2, 1, 10.450583572185568, 5.573526022256968], [50, 100, -0.02, 0.8, 5, 23.70156393669572, 84.21865574426049], [42, 40, 0.1, 0.2, 0.5, 4.759422392871533, 0.8085993729000936]];
    let db = 0;
    for (const [spot, strike, rate_, vol, maturity, call, put] of bs) {
      const o = { product: "european", spot, strike, rate: rate_, vol, maturity };
      db = Math.max(db, Math.abs(MC.blackScholes({ ...o, type: "call" }) / call - 1), Math.abs(MC.blackScholes({ ...o, type: "put" }) / put - 1));
    }
    add("Black-Scholes against mpmath", db <= 1e-9, `max rel ${db.toExponential(1)}`);
    const geo = [[80, 21.399530204886428, 0.08647566914832167], [100, 5.9402002216334955, 3.6517341759096698], [120, 0.5975006906761401, 17.333623134966594]];
    let dg = 0;
    for (const [strike, call, put] of geo) {
      const o = { product: "asian", spot: 100, strike, rate: 0.05, vol: 0.2, maturity: 1, dates: 12 };
      dg = Math.max(dg, Math.abs(MC.geometricAsian({ ...o, type: "call" }) / call - 1), Math.abs(MC.geometricAsian({ ...o, type: "put" }) / put - 1));
    }
    add("Geometric Asian price against mpmath", dg <= 1e-9, `max rel ${dg.toExponential(1)}`);
    const ar = MC.price({ product: "asian", type: "call", spot: 100, strike: 80, rate: 0.05, vol: 0.2, maturity: 1, dates: 2 }, "combined", 100000, 11);
    const z = Math.abs(ar.price - 22.94634986674931) / ar.se;
    add("Arithmetic Asian (2 dates) against the integration reference", z <= 4.8, `${z.toFixed(2)} standard errors`);
    return out;
  }

  async function runChecks() {
    const items = checks();
    const ref = await (await fetch("data/cpp_reference.json?v=1")).json();
    let worstP = 0, worstS = 0;
    for (const r of ref) {
      const est = MC.price(r, MC.METHODS[r.method], r.paths, r.seed);
      worstP = Math.max(worstP, Math.abs(est.price / r.price - 1));
      worstS = Math.max(worstS, r.se > 0 ? Math.abs(est.se / r.se - 1) : est.se);
      await new Promise((res) => setTimeout(res));
    }
    items.push({ name: `Estimates: the C++ library's own, ${ref.length} runs, every method and product`, ok: worstP <= 1e-12 && worstS <= 1e-10,
      detail: `price ${worstP.toExponential(1)}, SE ${worstS.toExponential(1)}` });
    $("#selfcheck").innerHTML = items.map((c) => `<li><span class="${c.ok ? "ok" : "fail"}">${c.ok ? "pass" : "FAIL"}</span><span>${c.name}</span><span class="detail">${c.detail}</span></li>`).join("");
  }

  // on arrival: simulate the default option, then check the engine once the simulations are under way
  form.requestSubmit();
  setTimeout(() => runChecks().catch((err) => { $("#selfcheck").innerHTML = `<li><span class="fail">FAIL</span>${err.message}</li>`; }), 1500);
})();
