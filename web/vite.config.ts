import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';
import { ICON_NAMES } from './src/icon-names';

export const MATERIAL_SYMBOLS_PLACEHOLDER = '__MATERIAL_SYMBOLS_URL__';
const MATERIAL_SYMBOLS_CSS = 'https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,400,0..1,0';

/**
 * The full Material Symbols font is over 1 MB. Google Fonts serves only the glyphs named in
 * `icon_names`, which it requires in alphabetical order.
 */
function materialSymbolsSubset(): Plugin {
  const href = `${MATERIAL_SYMBOLS_CSS}&amp;icon_names=${[...ICON_NAMES].sort().join(',')}`;
  return {
    name: 'material-symbols-subset',
    transformIndexHtml: {
      // Before Vite resolves relative URLs, which would otherwise turn the placeholder into a local path.
      order: 'pre',
      handler(html) {
        if (!html.includes(MATERIAL_SYMBOLS_PLACEHOLDER)) {
          throw new Error(`index.html must link the icon font with href="${MATERIAL_SYMBOLS_PLACEHOLDER}".`);
        }
        return html.replace(MATERIAL_SYMBOLS_PLACEHOLDER, href);
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), materialSymbolsSubset()],
  test: {
    exclude: [...configDefaults.exclude, 'e2e/**'],
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/react/') || id.includes('/node_modules/react-dom/') || id.includes('/node_modules/scheduler/')) {
            return 'react-vendor';
          }
          if (id.includes('/node_modules/@supabase/')) return 'supabase';
        },
      },
    },
  },
  server: {
    host: 'localhost',
    port: 5173,
    strictPort: true,
  },
});
