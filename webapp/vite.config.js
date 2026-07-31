import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// En dev sur le PC, /api est proxifié vers le Pi.
const PI = "http://raspberrypi.local:8080";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": { target: PI, changeOrigin: true, ws: true },
    },
  },
});
