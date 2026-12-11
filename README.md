# mcpricer demo

A live page for mcpricer, a C++17 and CUDA Monte Carlo pricer for European and arithmetic-average
Asian options. It runs the simulations in the browser, on several threads at once:

1. **Simulating the price.** Hundreds of simulated price paths, coloured by whether the option ends
   in the money, beside the distribution of where 20,000 paths end.
2. **Four estimators, four threads.** Plain Monte Carlo, antithetic variates, a control variate and
   both combined, each on its own Web Worker. Each shows its running estimate and 95% band as paths
   accumulate.
3. **Two hundred runs at once.** Independent seeds split across a worker pool, each drawn as a 95%
   interval against the Black-Scholes price, to test whether the error bar is honest.

It then shows the library's committed benchmark results (CPU and GPU), and checks its own engine
against the C++ library on every load.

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
