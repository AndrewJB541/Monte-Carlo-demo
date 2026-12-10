(() => {
  "use strict";

  const $ = (s, el = document) => el.querySelector(s);
  const LABEL = { plain: "Plain", antithetic: "Antithetic", control: "Control variate", combined: "Antithetic + control" };
  const CSV_NAME = { plain: "plain", antithetic: "antithetic", control: "control", combined: "anti_control" };
  const COLOR = { plain: "var(--s1)", antithetic: "var(--s2)", control: "var(--s3)", combined: "var(--s4)" };

  // ---- number formatting --------------------------------------------------------------------------

  const commas = (x) => Math.round(x).toLocaleString("en-US");
  function sig(x, n = 3) {
    if (!Number.isFinite(x)) return "–";
    if (Math.abs(x) >= 10 ** n) return commas(x);
    return x.toLocaleString("en-US", { minimumSignificantDigits: n, maximumSignificantDigits: n });
  }
  const fixed = (x, d) => (Number.isFinite(x) ? x.toFixed(d) : "–");
  function rate(x) {
    if (x >= 1e9) return `${sig(x / 1e9)} G`;
    return `${sig(x / 1e6)} M`;
  }

  // ---- the form -----------------------------------------------------------------------------------

  const form = $("#form");
  const worker = new Worker("js/worker.js?v=1");
  let results = {}, points = {}, option = null;

  function readForm() {
    const f = new FormData(form);
    const num = (k) => Number(f.get(k));
    const o = {
      product: f.get("product"), type: f.get("type"), spot: num("spot"), strike: num("strike"),
      rate: num("rate"), vol: num("vol"), maturity: num("maturity"), dates: Math.round(num("dates")),
    };
    let n = num("paths");
    // keep a run to about 2e7 draws per method, so an Asian with many dates stays quick
    let capped = false;
    if (o.product === "asian" && n * o.dates > 2e7) {
      n = Math.max(1000, 2 * Math.floor(2e7 / o.dates / 2));
      capped = true;
    }
    return { option: o, n, seed: Math.max(0, Math.floor(num("seed"))), capped };
  }

  function syncProduct() {
    const asian = new FormData(form).get("product") === "asian";
    document.querySelectorAll(".asian-only").forEach((el) => { el.hidden = !asian; });
  }
  form.addEventListener("change", (e) => { if (e.target.name === "product") syncProduct(); });
  syncProduct();

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const job = readForm();
    option = job.option;
    results = {};
    points = {};
    $("#run").disabled = true;
    $("#status").textContent = job.capped
      ? `Running with N = ${commas(job.n)} (capped so N × m stays near 2×10⁷)…`
      : "Running…";
    renderReference(job);
    renderResults();
    renderChart();
    worker.postMessage(job);
  });

  worker.onmessage = (e) => {
    const m = e.data;
    if (m.kind === "result") {
      results[m.method] = m;
      renderResults();
    } else if (m.kind === "point") {
      (points[m.method] ||= []).push({ n: m.n, se: m.se });
      renderChart();
    } else if (m.kind === "done") {
      $("#run").disabled = false;
      $("#status").textContent = "";
    } else if (m.kind === "error") {
      $("#run").disabled = false;
      $("#status").textContent = m.message;
    }
  };

  function renderReference(job) {
    const o = job.option, el = $("#reference");
    try {
      if (o.product === "european") {
        el.innerHTML = `Black-Scholes price: <b>${fixed(MC.blackScholes(o), 6)}</b>. Error / SE is each estimate's distance from it in standard errors; about 95% of runs land within ±2.`;
        $("#err-head").textContent = "Error / SE";
      } else {
        el.innerHTML = `No closed form exists. The control variate's mean, the geometric-average price, is <b>${fixed(MC.geometricAsian(o), 6)}</b>; the arithmetic price is always ${o.type === "call" ? "above" : "below"} it. Distance column: each estimate against the combined one, in standard errors of the difference.`;
        $("#err-head").textContent = "vs combined / SE";
      }
    } catch (err) {
      el.textContent = err.message;
    }
  }

  function renderResults() {
    const body = $("#results tbody");
    const rows = MC.METHODS.map((m) => {
      const r = results[m];
      if (!r) return `<tr><td><span class="sw" style="background:${COLOR[m]}"></span>${LABEL[m]}</td><td class="dim" colspan="6">…</td></tr>`;
      let err = "–";
      if (option.product === "european") err = r.se > 0 ? fixed((r.price - MC.blackScholes(option)) / r.se, 2) : "exact";
      else if (results.combined && m !== "combined") {
        const c = results.combined, s = Math.hypot(r.se, c.se);
        err = s > 0 ? fixed((r.price - c.price) / s, 2) : "–";
      }
      const plain = results.plain;
      const vrf = plain && r.se > 0 ? (plain.se * plain.se) / (r.se * r.se) : (r.se === 0 ? Infinity : NaN);
      return `<tr><td><span class="sw" style="background:${COLOR[m]}"></span>${LABEL[m]}</td>
        <td>${fixed(r.price, 6)}</td><td>${r.se === 0 ? "0 (exact)" : r.se.toExponential(3)}</td>
        <td>${fixed(r.price - 1.96 * r.se, 4)} – ${fixed(r.price + 1.96 * r.se, 4)}</td>
        <td>${err}</td><td>${m === "plain" ? "1×" : vrf === Infinity ? "exact" : `${sig(vrf)}×`}</td>
        <td>${r.ms < 1000 ? `${Math.round(r.ms)} ms` : `${(r.ms / 1000).toFixed(1)} s`}</td></tr>`;
    });
    body.innerHTML = rows.join("");
  }

  // ---- the convergence chart (SVG, log-log) --------------------------------------------------------

  const legend = $("#legend");
  legend.innerHTML = MC.METHODS.map((m) => `<span style="--c:${COLOR[m]}">${LABEL[m]}</span>`).join("");

  function renderChart() {
    const box = $("#chart");
    const series = MC.METHODS.filter((m) => points[m] && points[m].length);
    const all = series.flatMap((m) => points[m]).filter((p) => p.se > 0);
    const W = 900, H = 340, L = 64, R = 150, T = 12, B = 40;
    if (!all.length) {
      box.innerHTML = `<svg viewBox="0 0 ${W} ${H}"><text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="var(--muted)" font-size="14">${option ? "Computing…" : "Price an option to draw its convergence."}</text></svg>`;
      return;
    }
    const lx = (n) => Math.log10(n), ly = (s) => Math.log10(s);
    const xs = all.map((p) => lx(p.n)), ys = all.map((p) => ly(p.se));
    const x0 = Math.floor(Math.min(...xs)), x1 = Math.ceil(Math.max(...xs));
    const y0 = Math.floor(Math.min(...ys)), y1 = Math.ceil(Math.max(...ys));
    const sx = (v) => L + ((v - x0) / Math.max(x1 - x0, 1e-9)) * (W - L - R);
    const sy = (v) => T + ((y1 - v) / Math.max(y1 - y0, 1e-9)) * (H - T - B);
    const sup = (k) => `10<tspan dy="-6" font-size="10">${k}</tspan>`;
    let g = "";
    for (let k = x0; k <= x1; ++k) {
      g += `<line x1="${sx(k)}" x2="${sx(k)}" y1="${T}" y2="${H - B}" stroke="var(--line)"/>`;
      g += `<text x="${sx(k)}" y="${H - B + 22}" text-anchor="middle" fill="var(--ink2)" font-size="12">${sup(k)}</text>`;
    }
    for (let k = y0; k <= y1; ++k) {
      g += `<line x1="${L}" x2="${W - R}" y1="${sy(k)}" y2="${sy(k)}" stroke="var(--line)"/>`;
      g += `<text x="${L - 8}" y="${sy(k) + 4}" text-anchor="end" fill="var(--ink2)" font-size="12">${sup(k)}</text>`;
    }
    g += `<line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="var(--axis)"/>`;
    g += `<text x="${(L + W - R) / 2}" y="${H - 4}" text-anchor="middle" fill="var(--ink2)" font-size="12">paths N</text>`;
    g += `<text transform="translate(14 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle" fill="var(--ink2)" font-size="12">standard error</text>`;
    // the N^-1/2 rate, through plain's first point
    const p0 = (points.plain || [])[0];
    if (p0 && p0.se > 0) {
      const a = lx(p0.n), b = ly(p0.se) + 0.15, a2 = Math.min(x1, a + 2);
      g += `<line x1="${sx(a)}" y1="${sy(b)}" x2="${sx(a2)}" y2="${sy(b - (a2 - a) / 2)}" stroke="var(--muted)" stroke-dasharray="4 4"/>`;
      g += `<text x="${sx(a + 0.35) + 4}" y="${sy(b - 0.175) - 6}" fill="var(--muted)" font-size="12">slope −½</text>`;
    }
    const ends = [];
    for (const m of series) {
      const pts = points[m].filter((p) => p.se > 0);
      if (!pts.length) continue;
      const d = pts.map((p, i) => `${i ? "L" : "M"}${sx(lx(p.n)).toFixed(1)},${sy(ly(p.se)).toFixed(1)}`).join("");
      g += `<path d="${d}" fill="none" stroke="${COLOR[m]}" stroke-width="2"/>`;
      for (const p of pts) g += `<circle cx="${sx(lx(p.n))}" cy="${sy(ly(p.se))}" r="4" fill="${COLOR[m]}" stroke="var(--surface)" stroke-width="2"/>`;
      const last = pts[pts.length - 1];
      ends.push({ m, y: sy(ly(last.se)), x: sx(lx(last.n)) });
    }
    // direct labels, nudged apart so they never overlap
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; ++i) if (ends[i].y - ends[i - 1].y < 15) ends[i].y = ends[i - 1].y + 15;
    for (const e of ends) g += `<text x="${e.x + 10}" y="${e.y + 4}" fill="var(--ink2)" font-size="12">${LABEL[e.m]}</text>`;
    g += `<line id="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" stroke="var(--axis)" visibility="hidden"/>`;
    g += `<rect id="hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent"/>`;
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" font-family="system-ui, sans-serif">${g}</svg><div class="tip" hidden></div>`;

    const svg = $("svg", box), tip = $(".tip", box), cross = $("#cross", box);
    const sizes = [...new Set(all.map((p) => p.n))].sort((a, b) => a - b);
    $("#hit", box).addEventListener("mousemove", (ev) => {
      const r = svg.getBoundingClientRect();
      const vx = ((ev.clientX - r.left) / r.width) * W;
      let best = sizes[0];
      for (const n of sizes) if (Math.abs(sx(lx(n)) - vx) < Math.abs(sx(lx(best)) - vx)) best = n;
      const px = sx(lx(best));
      cross.setAttribute("x1", px); cross.setAttribute("x2", px); cross.setAttribute("visibility", "visible");
      const rows = MC.METHODS.map((m) => {
        const p = (points[m] || []).find((q) => q.n === best);
        return p ? `<div><span class="sw" style="background:${COLOR[m]};display:inline-block;width:8px;height:8px;margin-right:6px"></span>${LABEL[m]}: ${p.se.toExponential(2)}</div>` : "";
      }).join("");
      tip.innerHTML = `<div><b>N = ${commas(best)}</b></div>${rows}`;
      tip.hidden = false;
      const left = (px / W) * r.width;
      tip.style.left = `${Math.min(left + 12, r.width - tip.offsetWidth - 4)}px`;
      tip.style.top = "8px";
    });
    $("#hit", box).addEventListener("mouseleave", () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); });
  }
  renderChart();
  form.requestSubmit();  // price the default option, so the table and chart aren't empty on arrival

  // ---- committed results (the library's results/*.csv) ----------------------------------------------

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

  const cell = (r) => `${sig(+r.vrf_measured)}× <span class="muted">(${sig(+r.efficiency)}×)</span>`;

  function strikeTable(rows, key = "") {
    const head = `<thead><tr><th>Option</th><th>Antithetic</th><th>Control variate</th><th>Antithetic + control</th></tr></thead>`;
    const body = [];
    for (const t of ["call", "put"]) {
      for (const k of ["80", "100", "120"]) {
        const by = (m) => rows.find((r) => r.type === t && r.strike === k && r.method === m);
        body.push(`<tr><td>${t === "call" ? "Call" : "Put"}, K = ${k}${key}</td><td>${cell(by("antithetic"))}</td><td>${cell(by("control"))}</td><td>${cell(by("anti_control"))}</td></tr>`);
      }
    }
    return head + `<tbody>${body.join("")}</tbody>`;
  }

  async function loadResults() {
    const [summary, asian, conv, gpu, gpuAsian, fp32, asianFp32] = await Promise.all(
      ["summary", "asian", "convergence", "gpu_throughput", "gpu_asian_throughput", "gpu_fp32", "gpu_asian_fp32"].map(csv));

    $("#summary").innerHTML = strikeTable(summary.rows);

    const showAsian = (m) => {
      $("#asian-table").innerHTML = strikeTable(asian.rows.filter((r) => r.dates === m));
      document.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.m === m)));
    };
    document.querySelectorAll(".chip").forEach((c) => c.addEventListener("click", () => showAsian(c.dataset.m)));
    showAsian("12");

    // European throughput at N = 1e9 against one core (convergence table, N = 1e7)
    const cpu = Object.fromEntries(conv.rows.filter((r) => r.paths === "10000000").map((r) => [r.method, 1e7 / +r.seconds]));
    const g = (p, m) => gpu.rows.find((r) => r.precision === p && r.method === m && r.paths === "1000000000");
    $("#gpu-table").innerHTML = `<thead><tr><th>European, N = 10⁹, paths/s</th><th>One CPU core</th><th>GPU FP64</th><th>GPU FP32</th></tr></thead><tbody>` +
      MC.METHODS.map((m) => {
        const c = cpu[CSV_NAME[m]], a = +g("fp64", CSV_NAME[m]).paths_per_second, b = +g("fp32", CSV_NAME[m]).paths_per_second;
        return `<tr><td>${LABEL[m]}</td><td>${rate(c)}</td><td>${rate(a)} <span class="muted">(${Math.round(a / c)}×)</span></td><td>${rate(b)} <span class="muted">(${Math.round(b / c)}×)</span></td></tr>`;
      }).join("") + "</tbody>";
    const worst = (rows) => Math.max(...rows.map((r) => Math.abs(+r.bias_over_se)));
    $("#gpu-note").textContent = `End to end: allocation, launches, copies and the final merge included. FP32 computes draws, prices and payoffs in single precision and keeps the statistics in FP64; it ships because it moves the price by at most ${worst(fp32.rows).toFixed(3)} standard errors over ${fp32.rows.length} runs of 10⁹ paths.`;

    const cpuAsian = (m, meth) => {
      const r = asian.rows.find((x) => x.type === "call" && x.strike === "100" && x.dates === m && x.method === meth);
      return (+m * 1e9) / +r.ns_per_payoff;
    };
    const ga = (p, m, meth) => gpuAsian.rows.find((r) => r.precision === p && r.dates === m && r.method === meth);
    const rowsA = [];
    for (const m of ["12", "250"]) {
      for (const meth of ["plain", "anti_control"]) {
        const c = cpuAsian(m, meth), f64 = +ga("fp64", m, meth).draws_per_second;
        const k32 = ga("fp32", m, meth), f32 = (+k32.paths * +m) / +k32.kernel_seconds;
        rowsA.push(`<tr><td>m = ${m}, ${meth === "plain" ? "plain" : "antithetic + control"}</td><td>${rate(c)}</td><td>${rate(f64)} <span class="muted">(${Math.round(f64 / c)}×)</span></td><td>${rate(f32)} <span class="muted">(${commas(f32 / c)}×)</span></td></tr>`);
      }
    }
    $("#gpu-asian-table").innerHTML = `<thead><tr><th>Asian ATM call, path-dates/s</th><th>One CPU core</th><th>GPU FP64, end to end</th><th>GPU FP32, kernel only</th></tr></thead><tbody>${rowsA.join("")}</tbody>`;
    $("#fp32-note").textContent = `FP32 runs here last 6–32 ms, and host overhead adds about as much again, so FP32 is quoted kernel-only. Its largest effect on an Asian price: ${worst(asianFp32.rows).toFixed(4)} standard errors over ${asianFp32.rows.length} runs of 1.2×10⁹ path-dates.`;

    const sm = summary.meta, gm = gpu.meta;
    $("#meta").textContent = `CPU tables on an ${sm.cpu}, one P-core, ${sm.compiler} ${sm.flags.trim()}, ${sm.os}; GPU tables on an ${gm.gpu}, driver ${gm["nvidia driver"]}, CUDA ${gm["cuda runtime"]}. Every number above is read from the library's committed results/*.csv.`;
  }
  loadResults().catch((err) => { $("#meta").textContent = `could not load results: ${err.message}`; });

  // ---- self-check: this engine against the C++ library ------------------------------------------

  function checks() {
    const out = [];
    const add = (name, ok, detail) => out.push({ name, ok, detail });
    const kat = [
      [[0, 0, 0, 0], 0, 0, [0x6627e8d5, 0xe169c58d, 0xbc57ac4c, 0x9b00dbd8]],
      [[0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff], 0xffffffff, 0xffffffff, [0x408f276d, 0x41c83b0e, 0xa20bc7c6, 0x6d5451fd]],
      [[0x243f6a88, 0x85a308d3, 0x13198a2e, 0x03707344], 0xa4093822, 0x299f31d0, [0xd16cfe09, 0x94fdcceb, 0x5001e420, 0x24126ea1]],
    ];
    const w = new Uint32Array(4);
    add("Philox4x32-10 matches Random123's three known-answer vectors",
      kat.every(([c, k0, k1, want]) => { MC.philox(c[0], c[1], c[2], c[3], k0, k1, w); return want.every((v, i) => w[i] === v); }), "bit for bit");
    const pin = (g, want) => Math.max(...want.map((v) => Math.abs(g.next() - v)));
    const d1 = pin(new MC.Normals(42, 0), [0.28704190043009475, -1.4521371470450297, 2.2482116342226286, 0.034864603124465453]);
    add("European stream: the C++ test pins for seed 42, block 0", d1 <= 1e-14, `max diff ${d1.toExponential(1)}`);
    const d2 = pin(new MC.Normals(42, 3, MC.PATH_LAYOUT), [3.193299603454288, 0.67506975788035328, -0.23122982310258605, -0.61059405885489126]);
    add("Asian path stream: the C++ test pins for seed 42, path 3", d2 <= 1e-14, `max diff ${d2.toExponential(1)}`);
    const cdfRef = [[-37, 5.725571222524577e-300], [-5, 2.866515718791939e-07], [-1.96, 0.024997895148220435], [1.96, 0.9750021048517795]];
    const dc = Math.max(...cdfRef.map(([x, p]) => Math.abs(MC.cdf(x) / p - 1)));
    add("Normal CDF against mpmath at 50 digits, x = −37 to 1.96", dc <= 1e-12, `max rel ${dc.toExponential(1)}`);
    const bs = [[100, 100, 0.05, 0.2, 1, 10.450583572185568, 5.573526022256968], [50, 100, -0.02, 0.8, 5, 23.70156393669572, 84.21865574426049], [42, 40, 0.1, 0.2, 0.5, 4.759422392871533, 0.8085993729000936]];
    let db = 0;
    for (const [spot, strike, rate, vol, maturity, call, put] of bs) {
      const o = { product: "european", spot, strike, rate, vol, maturity };
      db = Math.max(db, Math.abs(MC.blackScholes({ ...o, type: "call" }) / call - 1), Math.abs(MC.blackScholes({ ...o, type: "put" }) / put - 1));
    }
    add("Black-Scholes against mpmath", db <= 1e-9, `max rel ${db.toExponential(1)}`);
    const geo = [[80, 21.399530204886428, 0.08647566914832167], [100, 5.9402002216334955, 3.6517341759096698], [120, 0.5975006906761401, 17.333623134966594]];
    let dg = 0;
    for (const [strike, call, put] of geo) {
      const o = { product: "asian", spot: 100, strike, rate: 0.05, vol: 0.2, maturity: 1, dates: 12 };
      dg = Math.max(dg, Math.abs(MC.geometricAsian({ ...o, type: "call" }) / call - 1), Math.abs(MC.geometricAsian({ ...o, type: "put" }) / put - 1));
    }
    add("Geometric Asian closed form against mpmath (m = 12)", dg <= 1e-9, `max rel ${dg.toExponential(1)}`);
    // arithmetic Asian, m = 2: the quadrature reference, within 4.8 standard errors
    const ar = MC.price({ product: "asian", type: "call", spot: 100, strike: 80, rate: 0.05, vol: 0.2, maturity: 1, dates: 2 }, "combined", 100000, 11);
    const z = Math.abs(ar.price - 22.94634986674931) / ar.se;
    add("Arithmetic Asian (m = 2) against the quadrature reference", z <= 4.8, `${z.toFixed(2)} SE`);
    return out;
  }

  async function runChecks() {
    const list = $("#selfcheck");
    const items = checks();
    const ref = await (await fetch("data/cpp_reference.json?v=1")).json();
    let worstP = 0, worstS = 0;
    for (const r of ref) {
      const est = MC.price(r, MC.METHODS[r.method], r.paths, r.seed);
      worstP = Math.max(worstP, Math.abs(est.price / r.price - 1));
      worstS = Math.max(worstS, r.se > 0 ? Math.abs(est.se / r.se - 1) : est.se);
      await new Promise((res) => setTimeout(res));  // keep the page responsive
    }
    items.push({ name: `The C++ library's estimates: ${ref.length} runs, European and Asian, every method`, ok: worstP <= 1e-12 && worstS <= 1e-10,
      detail: `price ${worstP.toExponential(1)}, SE ${worstS.toExponential(1)} relative` });
    list.innerHTML = items.map((c) => `<li><span class="${c.ok ? "ok" : "fail"}">${c.ok ? "pass" : "FAIL"}</span><span>${c.name}</span><span class="detail">${c.detail}</span></li>`).join("");
  }
  setTimeout(() => runChecks().catch((err) => { $("#selfcheck").innerHTML = `<li><span class="fail">FAIL</span>${err.message}</li>`; }), 300);
})();
