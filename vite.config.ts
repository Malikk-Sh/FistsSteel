import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [{
    name: 'audio-credits',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type:'asset', fileName:'AUDIO_CREDITS.md', source:readFileSync('AUDIO_CREDITS.md','utf8') });
    },
  }],
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
    // физический модуль Rapier (wasm встроен) — самый большой кусок; отдельные чанки кэшируются независимо
    chunkSizeWarningLimit: 4500,
    rollupOptions: {
      output: {
        manualChunks: {
          rapier: ['@dimforge/rapier3d-compat'],
          three: ['three'],
        },
      },
    },
  },
  server: { host: true },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 120000,
  },
} as any);
