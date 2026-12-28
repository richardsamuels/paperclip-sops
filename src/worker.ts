import { definePlugin, runWorker } from "@paperclipai/plugin-sdk";
import { setup } from "./handlers.js";
const plugin = definePlugin({
  async setup(ctx) {
    setup(ctx);
  },
});
export default plugin;
runWorker(plugin, import.meta.url);
