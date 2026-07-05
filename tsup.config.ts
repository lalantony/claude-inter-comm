import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    'cli': 'src/cli/index.ts',
    'mcp-server': 'src/server/index.ts',
    'hook': 'src/hooks/index.ts',
  },
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  bundle: true,
  clean: true,
  minify: false,
  sourcemap: false,
  splitting: false,
  // Bundle everything (zero runtime node_modules — required for the plugin channel).
  noExternal: [/.*/],
  // Shebang is only meaningful for cli.js (the bin entry); harmless on the
  // other bundles, which are always invoked as `node <file>`.
  banner: () => ({ js: '#!/usr/bin/env node' }),
});
