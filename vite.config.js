import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [
    tailwindcss(),
    react()
  ],
  server: {
    host: '0.0.0.0',
    port: 3000,
    watch: {
      ignored: [
        // Single function covers all ignored paths — no need for redundant glob strings.
        (file) => /[\\/](data|server|scripts|scratch|\.agents|\.claude|temp_.*|SenseNova-Skills)[\\/]|\.(json|csv|xlsx|xls|log|md|txt)$/i.test(file)
      ],
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('error', (_err, _req, res) => {
            if (!res || res.headersSent || res.writableEnded) return;
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              error: 'Backend server is starting up or temporarily unreachable. Please retry in a few seconds.',
              code: 'BACKEND_UNAVAILABLE',
            }));
          });
        },
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-recharts': ['recharts'],
          'vendor-motion': ['framer-motion'],
          'vendor-icons': ['lucide-react'],
        },
      },
    },
    chunkSizeWarningLimit: 600,
  },
});
