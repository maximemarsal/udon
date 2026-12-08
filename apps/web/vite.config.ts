import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const server = process.env.SERVER_URL ?? "http://localhost:3000";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          // React and the router change with their own releases, not with ours: kept apart, they stay
          // in the browser's cache when a new version of the application is deployed.
          groups: [{ name: "react", test: /[\\/]node_modules[\\/](react|react-dom|scheduler|@tanstack[\\/][^\\/]+)[\\/]/ }],
        },
      },
    },
  },
  server: {
    port: Number(process.env.PORT ?? 5173),
    strictPort: true,
    // In development the browser talks to Vite only; API calls and both WebSockets are forwarded.
    proxy: { "/api": { target: server, ws: true } },
  },
});
