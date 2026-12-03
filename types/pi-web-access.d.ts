// `pi-web-access` publishes its extension as compiled JS without a `types` field.
// The only part this app uses is the default export: pi's `(pi: ExtensionAPI) => void`
// extension factory.
declare module "pi-web-access/dist/index.js" {
  import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
  const factory: (pi: ExtensionAPI) => void | Promise<void>;
  export default factory;
}
