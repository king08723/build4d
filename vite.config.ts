import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes('node_modules')) {
              if (id.includes('three')) return 'vendor-three';
              if (id.includes('xlsx')) return 'vendor-xlsx';
              if (
                id.includes('jspdf') ||
                id.includes('fflate') ||
                id.includes('canvg') ||
                id.includes('svgpath') ||
                id.includes('html2canvas') ||
                id.includes('dompurify') ||
                id.includes('core-js') ||
                id.includes('rgbcolor') ||
                id.includes('stackblur') ||
                id.includes('raf') ||
                id.includes('performance-now')
              ) {
                return undefined;
              }
              if (id.includes('@flatten-js')) return 'vendor-geometry';
              if (id.includes('lucide-react') || id.includes('motion')) return 'vendor-ui';
              if (id.includes('react') || id.includes('zustand') || id.includes('scheduler')) {
                return 'vendor-react';
              }
              return 'vendor-misc';
            }
            if (
              id.includes('/src/lib/dxfExporter') ||
              id.includes('/src/lib/boqCalculator') ||
              id.includes('/src/lib/boqExcelExporter') ||
              id.includes('/src/lib/pythonReferenceExport')
            ) {
              return 'bim-exporters';
            }
            if (
              id.includes('/src/lib/rules/') ||
              id.includes('/src/lib/wallGeometry') ||
              id.includes('/src/lib/ergonomicSolver') ||
              id.includes('/src/lib/ceilingSolver') ||
              id.includes('/src/lib/pavingSolver') ||
              id.includes('/src/lib/mepAutoGenerator') ||
              id.includes('/src/lib/constructionSync') ||
              id.includes('/src/lib/roomTopology')
            ) {
              return 'bim-solvers';
            }
            if (
              id.includes('/src/components/CadCanvas') ||
              id.includes('/src/components/RightInspector') ||
              id.includes('/src/components/LeftSidebar')
            ) {
              return 'cad-workspace';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
