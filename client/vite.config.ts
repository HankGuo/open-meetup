import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import type { ProxyOptions } from 'vite';

const SERVER_PORT = process.env.PORT || '8090';
const SERVER_ORIGIN = `http://localhost:${SERVER_PORT}`;
const localAPIProxy: ProxyOptions = {
  target: SERVER_ORIGIN,
  changeOrigin: true,
  configure(proxy) {
    proxy.on('proxyReq', (proxyReq, request) => {
      if (request.headers.origin) proxyReq.setHeader('origin', SERVER_ORIGIN);
    });
  },
};

export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    // 开发模式下把 API/上传/健康检查代理到本地 PocketBase Go 服务端，
    // 让开发环境与单二进制生产环境（同源部署）行为一致
    proxy: {
      '/api': localAPIProxy,
      '/uploads': localAPIProxy,
      '/health': localAPIProxy,
    },
  },
  plugins: [react()],
  test: {
    coverage: {
      provider: 'v8',
      reportsDirectory: '../.tmp/coverage/client',
      reporter: ['text', 'json-summary', 'lcov'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/main.tsx', 'src/types.ts', 'src/vite-env.d.ts'],
      thresholds: {
        statements: 80,
        branches: 75,
        functions: 74,
        lines: 80,
      },
    },
  },
});
