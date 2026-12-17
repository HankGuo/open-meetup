import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const SERVER_PORT = process.env.PORT || '8090';
const SERVER_ORIGIN = `http://localhost:${SERVER_PORT}`;

export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    // 开发模式下把 API/上传/健康检查代理到本地 PocketBase Go 服务端，
    // 让开发环境与单二进制生产环境（同源部署）行为一致
    proxy: {
      '/api': { target: SERVER_ORIGIN, changeOrigin: true },
      '/uploads': { target: SERVER_ORIGIN, changeOrigin: true },
      '/health': { target: SERVER_ORIGIN, changeOrigin: true },
    },
  },
  plugins: [react()],
});
