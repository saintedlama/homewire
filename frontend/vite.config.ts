import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";

const proxyPort = Number(process.env.PROXY_PORT || 7420);
const vitePort = Number(process.env.PORT || 5173);

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: vitePort,
    strictPort: true,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${proxyPort}`,
        changeOrigin: true,
      },
    },
  },
});
