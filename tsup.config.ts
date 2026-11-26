import { defineConfig } from 'tsup';

// dist/bot.js is committed: the reusable workflow runs it from the action checkout, with no install step.
export default defineConfig({
  entry: { bot: 'src/main.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  bundle: true,
  clean: true,
  sourcemap: false,
  splitting: false,
});
