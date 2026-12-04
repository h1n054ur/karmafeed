// Wrangler bundles these: a .wasm import is a compiled WebAssembly.Module, a .ttf (see "rules" in wrangler.jsonc) an
// ArrayBuffer.
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
declare module "*.ttf" {
  const data: ArrayBuffer;
  export default data;
}
