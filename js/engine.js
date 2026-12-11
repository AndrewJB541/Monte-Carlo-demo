// The pricer's engine in JavaScript: a line-for-line port of the C++ library (mcpricer v1.2), so
// the browser draws the same random numbers and merges the same blocks for the same seed.
// Runs in a worker and in the page (for the self-check).

const MC = (() => {
  "use strict";

  // ---- Philox4x32-10 (Salmon et al. 2011) --------------------------------------------------------

  // high 32 bits of a 32 x 32 multiply, exactly, from 16-bit halves (every partial fits a double)
  function mulhi(a, b) {
    const ah = a >>> 16, al = a & 0xffff, bh = b >>> 16, bl = b & 0xffff;
    const mid1 = ah * bl, mid2 = al * bh;
    const carry = (((al * bl) >>> 16) + (mid1 & 0xffff) + (mid2 & 0xffff)) >>> 16;
    return (ah * bh + (mid1 >>> 16) + (mid2 >>> 16) + carry) >>> 0;
  }

  function philox(c0, c1, c2, c3, k0, k1, out) {
    for (let r = 0; r < 10; ++r) {
      if (r > 0) {
        k0 = (k0 + 0x9e3779b9) >>> 0;
        k1 = (k1 + 0xbb67ae85) >>> 0;
      }
      const hi0 = mulhi(0xd2511f53, c0), lo0 = Math.imul(0xd2511f53, c0) >>> 0;
      const hi1 = mulhi(0xcd9e8d57, c2), lo1 = Math.imul(0xcd9e8d57, c2) >>> 0;
      c0 = (hi1 ^ c1 ^ k0) >>> 0;
      c1 = lo1;
      c2 = (hi0 ^ c3 ^ k1) >>> 0;
      c3 = lo0;
    }
    out[0] = c0; out[1] = c1; out[2] = c2; out[3] = c3;
    return out;
  }

  const TWO32 = 4294967296;
  const BLOCK = 65536;       // draws per European block
  const PATH_BLOCK = 4096;   // paths per Asian block
  const BLOCK_LAYOUT = 0, PATH_LAYOUT = 1;  // counter word 1 (PLAN.md D19)

  // ---- normals: 52-bit uniforms and Wichura's AS241 --------------------------------------------

  const A = [3.3871328727963666080e0, 1.3314166789178437745e+2, 1.9715909503065514427e+3, 1.3731693765509461125e+4,
    4.5921953931549871457e+4, 6.7265770927008700853e+4, 3.3430575583588128105e+4, 2.5090809287301226727e+3];
  const B = [1.0, 4.2313330701600911252e+1, 6.8718700749205790830e+2, 5.3941960214247511077e+3,
    2.1213794301586595867e+4, 3.9307895800092710610e+4, 2.8729085735721942674e+4, 5.2264952788528545610e+3];
  const C = [1.42343711074968357734e0, 4.63033784615654529590e0, 5.76949722146069140550e0, 3.64784832476320460504e0,
    1.27045825245236838258e0, 2.41780725177450611770e-1, 2.27238449892691845833e-2, 7.74545014278341407640e-4];
  const D = [1.0, 2.05319162663775882187e0, 1.67638483018380384940e0, 6.89767334985100004550e-1,
    1.48103976427480074590e-1, 1.51986665636164571966e-2, 5.47593808499534494600e-4, 1.05075007164441684324e-9];
  const E = [6.65790464350110377720e0, 5.46378491116411436990e0, 1.78482653991729133580e0, 2.96560571828504891230e-1,
    2.65321895265761230930e-2, 1.24266094738807843860e-3, 2.71155556874348757815e-5, 2.01033439929228813265e-7];
  const F = [1.0, 5.99832206555887937690e-1, 1.36929880922735805310e-1, 1.48753612908506148525e-2,
    7.86869131145613259100e-4, 1.84631831751005468180e-5, 1.42151175831644588870e-7, 2.04426310338993978564e-15];

  function horner(c, x) {
    let acc = c[c.length - 1];
    for (let i = c.length - 2; i >= 0; --i) acc = acc * x + c[i];
    return acc;
  }

  function quantile(u) {
    const q = u - 0.5;
    if (q >= -0.425 && q <= 0.425) {
      const r = 0.180625 - q * q;
      return q * horner(A, r) / horner(B, r);
    }
    let r = q < 0 ? u : 1 - u;
    if (!(r > 0)) return r === 0 ? (q < 0 ? -Infinity : Infinity) : NaN;
    r = Math.sqrt(-Math.log(r));
    const x = r <= 5 ? horner(C, r - 1.6) / horner(D, r - 1.6) : horner(E, r - 5) / horner(F, r - 5);
    return q < 0 ? -x : x;
  }

  // top 52 bits of the 64-bit word hi:lo, strictly inside (0, 1)
  function uniform(hi, lo) {
    return (hi * 1048576 + (lo >>> 12) + 0.5) * 2.220446049250313e-16;  // 2^-52
  }

  // the draws of one block (or, with PATH_LAYOUT, one path), in order
  class Normals {
    constructor(seed, block, layout = BLOCK_LAYOUT) {
      this.k0 = seed % TWO32 >>> 0;
      this.k1 = Math.floor(seed / TWO32) >>> 0;
      this.b0 = block % TWO32 >>> 0;
      this.b1 = Math.floor(block / TWO32) >>> 0;
      this.layout = layout;
      this.pair = 0;
      this.spare = 0;
      this.odd = false;
      this.w = new Uint32Array(4);
    }
    next() {
      if (this.odd) {
        this.odd = false;
        return this.spare;
      }
      const w = philox(this.pair++, this.layout, this.b0, this.b1, this.k0, this.k1, this.w);
      this.spare = quantile(uniform(w[2], w[3]));
      this.odd = true;
      return quantile(uniform(w[0], w[1]));
    }
  }

  // ---- statistics: Welford with the Chan-Golub-LeVeque merge -------------------------------------

  class Moments {
    constructor() { this.n = 0; this.mean = 0; this.m2 = 0; }
    add(v) {
      ++this.n;
      const d = v - this.mean;
      this.mean += d / this.n;
      this.m2 += d * (v - this.mean);
    }
    merge(o) {
      if (o.n === 0) return;
      const na = this.n, nb = o.n, nt = na + nb, d = o.mean - this.mean;
      this.mean += d * (nb / nt);
      this.m2 += o.m2 + d * d * (na * nb / nt);
      this.n += o.n;
    }
    variance() { return (this.m2 < 0 ? 0 : this.m2) / (this.n - 1); }
    clone() { const c = new Moments(); c.n = this.n; c.mean = this.mean; c.m2 = this.m2; return c; }
  }

  class Comoments {
    constructor() { this.y = new Moments(); this.x = new Moments(); this.cxy = 0; }
    add(yv, xv) {
      const dx = xv - this.x.mean;
      this.x.add(xv);
      this.y.add(yv);
      this.cxy += dx * (yv - this.y.mean);
    }
    merge(o) {
      if (o.y.n === 0) return;
      const na = this.y.n, nb = o.y.n;
      this.cxy += o.cxy + (o.x.mean - this.x.mean) * (o.y.mean - this.y.mean) * (na * nb / (na + nb));
      this.x.merge(o.x);
      this.y.merge(o.y);
    }
    clone() { const c = new Comoments(); c.y = this.y.clone(); c.x = this.x.clone(); c.cxy = this.cxy; return c; }
  }

  // ---- closed forms ------------------------------------------------------------------------------

  const SQRT2PI = Math.sqrt(2 * Math.PI);
  const pdf = (x) => Math.exp(-0.5 * x * x) / SQRT2PI;

  // Phi(x): a power series near 0, a continued fraction for the Mills ratio in the tails
  function cdf(x) {
    if (Number.isNaN(x)) return NaN;
    const ax = Math.abs(x);
    if (ax < 3) {
      let term = ax, sum = ax;
      for (let k = 1; k < 200 && term > 1e-17 * sum; ++k) {
        term *= (ax * ax) / (2 * k + 1);
        sum += term;
      }
      const half = pdf(ax) * sum;
      return x >= 0 ? 0.5 + half : 0.5 - half;
    }
    // Lentz for R(t) = 1 / (t + 1 / (t + 2 / (t + 3 / ...))), so Phi(-t) = pdf(t) R(t)
    let f = ax, c = ax, d = 0;
    for (let k = 1; k < 500; ++k) {
      d = ax + k * d;
      d = d === 0 ? 1e-300 : 1 / d;
      c = ax + k / c;
      const delta = c * d;
      f *= delta;
      if (Math.abs(delta - 1) < 1e-16) break;
    }
    const tail = pdf(ax) / f;
    return x < 0 ? tail : 1 - tail;
  }

  function validate(o) {
    const bad = (cond, field) => { if (cond) throw new Error(`${field} is out of range`); };
    bad(!(o.spot > 0) || !Number.isFinite(o.spot), "spot");
    bad(!(o.strike > 0) || !Number.isFinite(o.strike), "strike");
    bad(!Number.isFinite(o.rate), "rate");
    bad(!(o.vol >= 0) || !Number.isFinite(o.vol), "volatility");
    bad(!(o.maturity >= 0) || !Number.isFinite(o.maturity), "maturity");
    if (o.product === "asian") bad(!(o.dates >= 1 && o.dates <= 100000) || !Number.isInteger(o.dates), "dates");
  }

  function blackScholes(o) {
    const call = o.type === "call";
    const pvK = o.strike * Math.exp(-o.rate * o.maturity);
    const v = o.vol * Math.sqrt(o.maturity);
    if (v === 0) return call ? Math.max(o.spot - pvK, 0) : Math.max(pvK - o.spot, 0);
    const a = (Math.log(o.spot / o.strike) + o.rate * o.maturity) / v, h = 0.5 * v;
    return call ? o.spot * cdf(a + h) - pvK * cdf(a - h) : pvK * cdf(h - a) - o.spot * cdf(-a - h);
  }

  // the same option on the geometric average (Kemna and Vorst), as src/asian.cpp folds it
  function geometricAsian(o) {
    const call = o.type === "call", m = o.dates;
    const v = o.vol * Math.sqrt(o.maturity);
    const c = Math.sqrt((m + 1) * (2 * m + 1) / (6 * m * m));
    const sd = v * c;
    const shape = m === 1 ? 0 : (m * m - 1) / (12 * m * m);
    const pvK = o.strike * Math.exp(-o.rate * o.maturity);
    const g = -o.rate * o.maturity * (m - 1) / (2 * m) - (shape === 0 ? 0 : v * v * shape);
    const pvF = o.spot * Math.exp(g);
    if (sd === 0) return call ? Math.max(pvF - pvK, 0) : Math.max(pvK - pvF, 0);
    const a = (Math.log(o.spot / o.strike) + o.rate * o.maturity * (m + 1) / (2 * m)) / sd -
      (shape === 0 ? 0 : v * shape / c);
    const d1 = a + 0.5 * sd, d2 = a - 0.5 * sd;
    return call ? pvF * cdf(d1) - pvK * cdf(d2) : pvK * cdf(-d2) - pvF * cdf(-d1);
  }

  // ---- estimators ----------------------------------------------------------------------------------

  const METHODS = ["plain", "antithetic", "control", "combined"];

  function payoff(call, strike, s) {
    const d = call ? s - strike : strike - s;
    return d < 0 ? 0 : d;
  }

  // N payoff evaluations: N draws, or N/2 pairs (D3: odd N throws, as in C++)
  function draws(method, n) {
    const min = { plain: 2, antithetic: 4, control: 3, combined: 6 }[method];
    const paired = method === "antithetic" || method === "combined";
    if (!Number.isInteger(n) || n < min || (paired && n % 2)) throw new Error(`${method} needs ${paired ? "an even " : ""}N of at least ${min}`);
    return paired ? n / 2 : n;
  }

  function finish(method, n, stats, controlMean) {
    if (method === "plain" || method === "antithetic") {
      const se = Math.sqrt(stats.variance() / stats.n);
      return { price: stats.mean, se, samples: stats.n, beta: NaN };
    }
    // Y - beta (X - E[X]), beta fitted; n - 2 degrees of freedom; no fit when X has no spread
    const c = stats, k = c.y.n;
    const sxx = c.x.m2, sxy = c.cxy, syy = c.y.m2;
    const fit = sxx > 1e-24 * c.x.mean * c.x.mean * (k - 1);
    const beta = fit ? sxy / sxx : 0;
    const ss = syy - 2 * beta * sxy + beta * beta * sxx;
    const se = Math.sqrt((ss < 0 ? 0 : ss) / (k - (fit ? 2 : 1)) / k);
    return { price: c.y.mean - beta * (c.x.mean - controlMean), se, samples: k, beta };
  }

  // report(samples, estimate) is called whenever `samples` reaches the next entry of `at`: a running
  // estimate over everything so far. It doesn't change the final answer.
  function snapshot(method, n, total, acc, controlMean) {
    const t = total.clone();
    t.merge(acc);
    return finish(method, n, t, controlMean);
  }

  function european(o, method, n, seed, report, at) {
    const draw = draws(method, n);
    let next = 0;
    const call = o.type === "call", K = o.strike, S0 = o.spot;
    const volT = o.vol * Math.sqrt(o.maturity);
    const drift = o.rate * o.maturity - 0.5 * volT * volT;
    const df = Math.exp(-o.rate * o.maturity);
    const cv = method === "control" || method === "combined";
    const total = cv ? new Comoments() : new Moments();
    for (let b = 0, done = 0; done < draw; ++b, done += BLOCK) {
      const g = new Normals(seed, b);
      const m = Math.min(BLOCK, draw - done);
      const acc = cv ? new Comoments() : new Moments();
      for (let i = 0; i < m; ++i) {
        const z = g.next();
        if (method === "plain") acc.add(df * payoff(call, K, S0 * Math.exp(drift + volT * z)));
        else if (method === "antithetic") {
          acc.add(0.5 * df * (payoff(call, K, S0 * Math.exp(drift + volT * z)) + payoff(call, K, S0 * Math.exp(drift + volT * -z))));
        } else if (method === "control") {
          const s = S0 * Math.exp(drift + volT * z);
          acc.add(df * payoff(call, K, s), df * s);
        } else {
          const up = S0 * Math.exp(drift + volT * z), down = S0 * Math.exp(drift + volT * -z);
          acc.add(0.5 * df * (payoff(call, K, up) + payoff(call, K, down)), 0.5 * df * (up + down));
        }
        if (report && next < at.length && done + i + 1 === at[next]) report(at[next++], snapshot(method, n, total, acc, S0));
      }
      total.merge(acc);
    }
    return finish(method, n, total, S0);
  }

  function asian(o, method, n, seed, report, at) {
    const paths = draws(method, n);
    let next = 0;
    const mean = method === "control" || method === "combined" ? geometricAsian(o) : 0;
    const call = o.type === "call", K = o.strike, S0 = o.spot, m = o.dates;
    const vol = o.vol * Math.sqrt(o.maturity / m);
    const drift = o.rate * o.maturity / m - 0.5 * vol * vol;
    const df = Math.exp(-o.rate * o.maturity);
    const cv = method === "control" || method === "combined";
    const paired = method === "antithetic" || method === "combined";
    const total = cv ? new Comoments() : new Moments();
    for (let done = 0; done < paths; done += PATH_BLOCK) {
      const end = Math.min(paths, done + PATH_BLOCK);
      const acc = cv ? new Comoments() : new Moments();
      for (let p = done; p < end; ++p) {
        const g = new Normals(seed, p, PATH_LAYOUT);
        let xu = 0, xd = 0, su = 0, sd = 0, sxu = 0, sxd = 0;
        for (let i = 0; i < m; ++i) {
          const z = g.next();
          xu += drift + vol * z;
          su += Math.exp(xu);
          sxu += xu;
          if (paired) {
            xd += drift - vol * z;
            sd += Math.exp(xd);
            sxd += xd;
          }
        }
        const up = S0 * (su / m);
        if (method === "plain") acc.add(df * payoff(call, K, up));
        else if (method === "antithetic") acc.add(0.5 * df * (payoff(call, K, up) + payoff(call, K, S0 * (sd / m))));
        else if (method === "control") acc.add(df * payoff(call, K, up), df * payoff(call, K, S0 * Math.exp(sxu / m)));
        else {
          const down = S0 * (sd / m);
          acc.add(0.5 * df * (payoff(call, K, up) + payoff(call, K, down)),
            0.5 * df * (payoff(call, K, S0 * Math.exp(sxu / m)) + payoff(call, K, S0 * Math.exp(sxd / m))));
        }
        if (report && next < at.length && p + 1 === at[next]) report(at[next++], snapshot(method, n, total, acc, mean));
      }
      total.merge(acc);
    }
    return finish(method, n, total, mean);
  }

  // `at` counts samples: draws, or pairs for the paired methods
  function price(o, method, n, seed, report = null, at = []) {
    validate(o);
    const r = o.product === "asian" ? asian(o, method, n, seed, report, at) : european(o, method, n, seed, report, at);
    if (!Number.isFinite(r.price) || !Number.isFinite(r.se)) throw new Error("the estimate overflowed");
    return r;
  }

  // For the pictures: `count` GBM paths sampled exactly at `steps` equal times (path layout, so a
  // European path is just an Asian one with more dates), and the value each path pays on: S_T, or
  // the average over the option's own dates for an Asian.
  function samplePaths(o, count, steps, seed) {
    const vol = o.vol * Math.sqrt(o.maturity / steps);
    const drift = o.rate * o.maturity / steps - 0.5 * vol * vol;
    const points = new Float64Array(count * (steps + 1));
    for (let p = 0; p < count; ++p) {
      const g = new Normals(seed, p, PATH_LAYOUT);
      let x = 0;
      points[p * (steps + 1)] = o.spot;
      for (let i = 1; i <= steps; ++i) {
        x += drift + vol * g.next();
        points[p * (steps + 1) + i] = o.spot * Math.exp(x);
      }
    }
    return points;
  }

  // what each of `count` paths pays on, for the histogram: S_T, or the Asian's average
  function underlyings(o, count, seed) {
    const out = new Float64Array(count);
    const m = o.product === "asian" ? o.dates : 1;
    const vol = o.vol * Math.sqrt(o.maturity / m);
    const drift = o.rate * o.maturity / m - 0.5 * vol * vol;
    for (let p = 0; p < count; ++p) {
      const g = new Normals(seed, p, PATH_LAYOUT);
      let x = 0, sum = 0;
      for (let i = 0; i < m; ++i) {
        x += drift + vol * g.next();
        sum += Math.exp(x);
      }
      out[p] = o.spot * (sum / m);
    }
    return out;
  }

  return { philox, quantile, uniform, Normals, Moments, cdf, blackScholes, geometricAsian, price, METHODS,
    PATH_LAYOUT, samplePaths, underlyings, draws };
})();

if (typeof module !== "undefined") module.exports = MC;
