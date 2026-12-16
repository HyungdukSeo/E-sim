// Babel config used ONLY to transpile server/ into dist-server/ for the
// dev/web deployment target (nana: RHEL 6.4, glibc 2.12), which can only
// run Node 10.24.1 (newer official Node builds need glibc 2.17+, and the
// build toolchain there — gcc 4.4.7 — can't compile Node 14+'s C++14
// sources either: both paths were verified directly against that host).
// Node 10 has no optional chaining (?.), nullish coalescing (??), or
// native ESM — all three are used throughout server/*.js (import/export,
// plus 170+ ?. call sites) since the normal dev/Electron path runs on a
// current Node. This config targets Node 10 so those get downleveled to
// equivalent old-style JS without hand-editing the source, and converts
// ESM to CommonJS (Node 10 has no stable native ESM) via preset-env's
// default modules:"auto" behavior under Babel's CommonJS-only environment.
//
// NOT used for the Electron build (dev/mac) or local dev — those run on a
// current Node directly from server/*.js, unmodified.
module.exports = {
  presets: [
    [
      '@babel/preset-env',
      {
        targets: { node: '10' },
        modules: 'commonjs',
        // preset-env only downlevels SYNTAX (?., ??, import/export) — it
        // never touches runtime methods that didn't exist yet on Node 10's
        // V8 (String.prototype.matchAll is ES2020; Node 10 ships an ES2019
        // engine). Confirmed the hard way: the untouched build ran, then
        // crashed on the server's very first real request with
        // "title.matchAll is not a function". useBuiltIns:'usage' scans
        // actual usage across server/*.js and auto-injects just the
        // needed core-js polyfills (matchAll here, but catches
        // Object.fromEntries/Array.flat/etc. the same way if ever added).
        useBuiltIns: 'usage',
        corejs: 3
      }
    ]
  ],
  // preset-env converts import/export but leaves import.meta untouched (it's
  // not part of the ES2015+ syntax preset-env downlevels, since it has no
  // CommonJS equivalent of its own) — used in 4 places across server/*.js
  // purely to recover __filename/__dirname from import.meta.url, which
  // CommonJS already provides natively. This plugin rewrites those call
  // sites to the CommonJS globals directly.
  plugins: ['babel-plugin-transform-import-meta']
};
