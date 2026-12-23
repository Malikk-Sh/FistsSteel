// The app's own snapshot decoder for the message taps inside a test page (window.Wire).
import { build } from 'esbuild';
const { outputFiles } = await build({
  entryPoints: ['src/duel/Wire.ts'],
  bundle: true,
  format: 'iife',
  globalName: 'Wire',
  footer: { js: 'window.Wire = Wire;' },
  write: false,
});
export const wireScript = { content: outputFiles[0].text };
