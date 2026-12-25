import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'MRV_');
  const backendOrigin = `http://127.0.0.1:${env.MRV_WEB_PORT ?? '8022'}`;
  const base = env.MRV_BASE_PATH || '/static/';
  return {
    base,
    plugins: [react()],
    resolve: { dedupe: ['react', 'react-dom', 'remotion'] },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 30,
              },
              {
                name: 'vendor-lucide',
                test: /node_modules[\\/]lucide-react[\\/]/,
                priority: 25,
              },
              {
                name: 'vendor-remotion-player',
                test: /node_modules[\\/]@remotion[\\/]player[\\/]/,
                priority: 28,
              },
              {
                name: 'vendor-remotion-media',
                test: /node_modules[\\/]@remotion[\\/]/,
                priority: 26,
              },
              {
                name: 'vendor-remotion',
                test: /node_modules[\\/]remotion[\\/]/,
                priority: 25,
              },
              {
                name: 'vendor-three',
                test: /node_modules[\\/]three[\\/]/,
                priority: 25,
              },
              {
                name: 'vendor-ui',
                test: /node_modules[\\/]@andeus[\\/]/,
                priority: 20,
              },
            ],
          },
        },
      },
    },
    server: {
      proxy: {
        '/api': backendOrigin,
        '/covers': backendOrigin,
      },
    },
  };
});
