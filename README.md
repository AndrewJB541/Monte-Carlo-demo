# mcpricer demo

A live page for [mcpricer](https://andrewjb541.github.io/Monte-Carlo-demo/), a C++17 and CUDA Monte Carlo
pricer for European and arithmetic-average Asian options. It runs the library's estimators in the
browser and shows the library's committed benchmark results.

**Live:** https://andrewjb541.github.io/Monte-Carlo-demo/

The library itself is in a private repository. This repository holds only the page:

- `js/engine.js`: a line-for-line JavaScript port of the C++ engine. It uses the same Philox4x32-10
  stream, the same AS241 normal sampler, the same block-by-block Welford statistics, and the four
  estimators for both products. For the same seed it returns the C++ library's estimate. The page
  checks this on load against 16 values computed by the C++ build (`data/cpp_reference.json`): the
  price agrees to about 1e-15 and the SE exactly.
- `js/worker.js`: runs the engine off the page's thread.
- `js/app.js`: the form, the convergence chart, the tables and the self-check.
- `data/*.csv`, `img/*.png`: the library's `results/` from v1.2, unchanged.

There is no build step. To serve it locally:

```
python -m http.server 8000
```

MIT licence.
