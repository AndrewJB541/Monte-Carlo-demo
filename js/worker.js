// Runs the engine off the page's thread: the four estimators at the chosen N, then a convergence
// sweep (SE against N), posting each result as it lands.
importScripts("engine.js?v=1");

let current = 0;

onmessage = (e) => {
  const job = ++current;
  const { option, n, seed } = e.data;
  const post = (msg) => { if (job === current) postMessage({ job, ...msg }); };
  try {
    for (const method of MC.METHODS) {
      const t0 = performance.now();
      const r = MC.price(option, method, n, seed);
      post({ kind: "result", method, ...r, ms: performance.now() - t0 });
    }
    // half-decades from 1,000 up to N; even sizes so every method accepts them
    const sizes = [];
    for (let k = 3; ; k += 0.5) {
      const size = 2 * Math.round(Math.pow(10, k) / 2);
      if (size > n) break;
      sizes.push(size);
    }
    if (sizes[sizes.length - 1] !== n) sizes.push(n);
    for (const size of sizes) {
      for (const method of MC.METHODS) {
        const r = MC.price(option, method, size, seed);
        post({ kind: "point", method, n: size, se: r.se, price: r.price });
      }
    }
    post({ kind: "done" });
  } catch (err) {
    post({ kind: "error", message: err.message });
  }
};
