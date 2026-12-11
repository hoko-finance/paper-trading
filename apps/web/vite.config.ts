import { execFileSync } from 'node:child_process';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { type ManifestOptions, VitePWA } from 'vite-plugin-pwa';
import { LANGS } from './src/i18n/lang';
import { buildInfoDefines, readGitHead } from './src/lib/build-info';
import { parseExchangeSignupConfig } from './src/lib/exchange-signup';
import {
  DEFAULT_MANIFEST_LANG,
  localizedManifest,
  MANIFEST_FILE,
  manifestIcons,
  PAPER_MANIFEST_FILE,
  paperManifest,
} from './src/lib/pwa-manifest';

const ROOT_ENV_DIR = path.resolve(import.meta.dirname, '../..');

function posthogDefines(mode: string): Record<string, string> {
  const env = loadEnv(mode, ROOT_ENV_DIR, '');
  return {
    __POSTHOG_TOKEN__: JSON.stringify(env.POSTHOG_PROJECT_TOKEN ?? ''),
    __POSTHOG_HOST__: JSON.stringify(
      env.POSTHOG_WEB_API_HOST ||
        env.POSTHOG_API_HOST ||
        'https://us.i.posthog.com',
    ),
    __TELEMETRY_DISABLED__: JSON.stringify(env.TELEMETRY_DISABLED ?? ''),
  };
}

function exchangeSignupDefines(mode: string): Record<string, string> {
  const env = loadEnv(mode, ROOT_ENV_DIR, '');
  const config = parseExchangeSignupConfig(env.EXCHANGE_SIGNUP_LINKS ?? '');
  return { __EXCHANGE_SIGNUP_LINKS__: JSON.stringify(JSON.stringify(config)) };
}

const BASE_MANIFEST = {
  id: '/',
  name: 'Hoko Terminal',
  short_name: 'Hoko Terminal',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  orientation: 'any',
  background_color: '#0C1014',
  theme_color: '#0C1014',
  categories: ['finance'],
  icons: manifestIcons(),
} satisfies Partial<ManifestOptions>;

function localizedManifests(): Plugin {
  return {
    name: 'hoko:localized-manifests',
    apply: 'build',
    generateBundle() {
      for (const lang of LANGS) {
        if (lang === DEFAULT_MANIFEST_LANG) continue;
        this.emitFile({
          type: 'asset',
          fileName: MANIFEST_FILE[lang],
          source: JSON.stringify({
            ...BASE_MANIFEST,
            ...localizedManifest(lang),
          }),
        });
      }
      for (const lang of LANGS) {
        this.emitFile({
          type: 'asset',
          fileName: PAPER_MANIFEST_FILE[lang],
          source: JSON.stringify({
            ...BASE_MANIFEST,
            ...paperManifest(lang),
          }),
        });
      }
    },
  };
}

const CHUNK_BUDGET_KB = 850;

const VENDOR_CHUNK_BUDGET_KB: Record<string, number> = {
  'vendor-vela': 1700,
};

function chunkSizeBudget(): Plugin {
  return {
    name: 'hoko:chunk-size-budget',
    apply: 'build',
    writeBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type !== 'chunk') continue;
        const kb = Buffer.byteLength(file.code) / 1000;
        const budget = VENDOR_CHUNK_BUDGET_KB[file.name] ?? CHUNK_BUDGET_KB;
        if (kb > budget) {
          this.warn(
            `${file.fileName} 为 ${kb.toFixed(2)} kB，超出预算 ${budget} kB` +
              '（预算与理由见 vite.config.ts 的 chunkSizeBudget）',
          );
        }
      }
    },
  };
}

export default defineConfig(({ mode, command }) => ({
  define: {
    ...posthogDefines(mode),
    ...exchangeSignupDefines(mode),
    ...buildInfoDefines({
      command,
      readHead: () => readGitHead(execFileSync, import.meta.dirname),
      now: () => new Date(),
    }),
  },
  envDir: path.resolve(import.meta.dirname, '../..'),
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',

      registerType: 'prompt',

      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest,woff2,mp3}'],
        globIgnores: ['charting_library/**', 'config.js'],
        rollupFormat: 'iife',
      },

      manifest: {
        ...BASE_MANIFEST,
        ...localizedManifest(DEFAULT_MANIFEST_LANG),
      },
      manifestFilename: MANIFEST_FILE[DEFAULT_MANIFEST_LANG],

      devOptions: {
        enabled: process.env.PWA_DEV === '1',
        type: 'module',
        navigateFallback: 'index.html',
      },
    }),
    localizedManifests(),
    chunkSizeBudget(),
  ],
  build: {
    chunkSizeWarningLimit: Math.max(
      CHUNK_BUDGET_KB,
      ...Object.values(VENDOR_CHUNK_BUDGET_KB),
    ),
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor-react',
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
            },
            {
              name: 'vendor-posthog',
              test: /node_modules[\\/]posthog-js[\\/]/,
            },
            {
              name: 'vendor-vela',
              test: /node_modules[\\/]@luxalgo[\\/]vela[\\/]/,
              includeDependenciesRecursively: false,
            },
          ],
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
  server: {
    port: process.env.PORT ? Number(process.env.PORT) : undefined,
    proxy: {
      '^/api(/|$)': {
        target: `http://localhost:${process.env.API_PORT ?? 3001}`,
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api/, ''),
        ws: true,
      },
      '^/\\.well-known/(oauth-|openid-configuration$)': {
        target: `http://localhost:${process.env.API_PORT ?? 3001}`,
        changeOrigin: true,
      },
    },
  },
}));
