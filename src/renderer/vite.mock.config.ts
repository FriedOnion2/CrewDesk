// 在普通浏览器里预览界面：window.aiwg 不存在时 bridge 自动换成 mock。
// 用法（在仓库根目录）：npx vite --config src/renderer/vite.mock.config.ts
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root,
  plugins: [react()],
  server: { port: 5199 },
  build: { emptyOutDir: true },
});
