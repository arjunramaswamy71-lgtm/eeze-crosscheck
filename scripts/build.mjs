import { build } from "esbuild";
await build({
  entryPoints: ["src/index.ts"], outfile: "dist/server.mjs", bundle: true, platform: "node", format: "esm", target: "node20", minify: false, legalComments: "eof",
  // pngjs and friends are CommonJS and expect `require` to exist.
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
});
console.log("Built dist/server.mjs");
