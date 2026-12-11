// One simulation thread. The page starts several and gives each its own job:
//   race: one estimator at N, reporting the running estimate at the sample counts in `at`
//   runs: one estimator at N for each seed in `seeds` (independent runs)
importScripts("engine.js?v=2");

onmessage = (e) => {
  const { kind, job, option, method, n } = e.data;
  try {
    if (kind === "race") {
      const t0 = performance.now();
      const r = MC.price(option, method, n, e.data.seed, (samples, est) => {
        postMessage({ kind: "tick", job, method, samples, price: est.price, se: est.se, ms: performance.now() - t0 });
      }, e.data.at);
      postMessage({ kind: "final", job, method, price: r.price, se: r.se, ms: performance.now() - t0 });
    } else if (kind === "runs") {
      for (const seed of e.data.seeds) {
        const r = MC.price(option, method, n, seed);
        postMessage({ kind: "run", job, seed, price: r.price, se: r.se });
      }
      postMessage({ kind: "runs-done", job });
    }
  } catch (err) {
    postMessage({ kind: "error", job, message: err.message });
  }
};
