import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // GitHub Pages serves the repo at /perpcopilot/
  base: process.env.PAGES_BASE || '/perpcopilot/',
  define: {
    'process.env': {},
  },
  build: {
    target: 'es2020',
  },
});
