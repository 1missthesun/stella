# psychoscript-web (vendored)

PsychoScript compiled to WebAssembly, the language Stella Views run in on the web (`../view-worker.ts`).

- Source: [1missthesun/psychoscript](https://github.com/1missthesun/psychoscript) branch `stella-views-perf`, commit
  `bad669396ab8e8957a8fdcf084b2c82eb1513201` (the one the desktop engine pins, `psychoscript-mobile` in
  `engine/Cargo.toml`: anomalyco/psychoscript dev b39f44e merged onto six perf commits from upstream's
  `opencode-carrier`), plus branch `web`'s `rust/crates/psychoscript-web` and `web/` at
  `e16ce7e65168f94e47efd092a61eb8b46e40e530`, with `psychoscript-web.patch` on top: the crate joins the workspace and
  drops `Runtime::typed_arrays(true)`, as typed arrays are always on at that commit. The language crate there already
  has the browser's clocks (`src/time.rs`) and yielding, so a view runs the same on both.
- `psychoscript_web_bg.wasm`: `web/scripts/build-wasm.sh` (release, thin LTO, wasm-bindgen 0.2.130, wasm-opt from
  binaryen version_133), sha256 `8f5e8e195a985be5d1852e75f475774c3c3abee0f270c3e846c1721da23cd0c0`.
- `psychoscript_web.js`: its wasm-bindgen 0.2.130 glue (`web/wasm/psychoscript_web.js`), unchanged but for the header.
- `psychoscript_web.d.ts`: types for the parts the worker uses.

To update: check out the new commit, add `rust/crates/psychoscript-web` and `web/` from branch `web`, apply
`psychoscript-web.patch` (or its equivalent), then run `web/scripts/build-wasm.sh` and copy `web/wasm/`'s
`psychoscript_web_bg.wasm` and `psychoscript_web.js`. Replace both together: the glue's imports are tied to the module.
