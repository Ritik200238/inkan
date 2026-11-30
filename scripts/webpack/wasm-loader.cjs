// Load a wasm-bindgen "bundler" module the way the browser can, not the way webpack parses.
//
// SPDX-License-Identifier: Apache-2.0
//
// Midnight's ledger and on-chain runtime are wasm-bindgen packages built for
// bundlers: their JS does `import * as wasm from "./x_bg.wasm"` and expects the
// bundler to instantiate the module. Webpack's own WebAssembly parser
// (@webassemblyjs) cannot read these binaries ("parseVec could not cast the
// value"), so `experiments.asyncWebAssembly` fails on them.
//
// This loader does what vite-plugin-wasm does for the Vite apps in Midnight's
// examples. At build time it asks V8 (through Node's WebAssembly API, which does
// understand these binaries) for the module's imports and exports, and emits a JS
// module that, in the browser:
//
//   1. imports every JS module the wasm imports from (the `_bg.js` glue, snippets);
//   2. fetches the .wasm, served as a plain asset, and instantiates it;
//   3. re-exports each export by name, so `wasm.memory` and friends resolve.
//
// The .wasm bytes themselves are untouched.

const path = require('node:path');

/** @this {import('webpack').LoaderContext<{}>} */
module.exports = function wasmLoader(source) {
  const bytes = Buffer.isBuffer(source) ? source : Buffer.from(source);
  const mod = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(mod);
  const exports = WebAssembly.Module.exports(mod);

  const file = path.basename(this.resourcePath);
  const moduleNames = [...new Set(imports.map((i) => i.module))];
  const importLines = moduleNames.map((m, i) => `import * as __m${i} from ${JSON.stringify(m)};`);
  const importObject = moduleNames.map((m, i) => `${JSON.stringify(m)}: __m${i}`).join(', ');

  const valid = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
  const exportLines = exports.map((e) =>
    valid.test(e.name)
      ? `export const ${e.name} = __exports[${JSON.stringify(e.name)}];`
      : `// export ${JSON.stringify(e.name)} has no JS identifier; reach it through the default export`,
  );

  return [
    ...importLines,
    `const __url = new URL(${JSON.stringify(`./${file}?wasm-asset`)}, import.meta.url);`,
    // Streaming compilation needs the server to say application/wasm; when it does
    // not, compile from the bytes instead of failing.
    'const __response = await fetch(__url);',
    'if (!__response.ok) throw new Error(`could not load ${__url}: HTTP ${__response.status}`);',
    `const { instance: __instance } = await (typeof WebAssembly.instantiateStreaming === 'function' && __response.headers.get('content-type') === 'application/wasm'`,
    `  ? WebAssembly.instantiateStreaming(__response, { ${importObject} })`,
    `  : WebAssembly.instantiate(await __response.arrayBuffer(), { ${importObject} }));`,
    'const __exports = __instance.exports;',
    ...exportLines,
    'export default __exports;',
    '',
  ].join('\n');
};

// The loader needs the binary, not a UTF-8 string.
module.exports.raw = true;
