// Run after npm run build. Make the same dist portable over file://, without a service worker.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { build } from 'vite';

const read = (path) => readFileSync(join('dist', path), 'utf8');
const mime = { '.woff2': 'font/woff2', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg' };
function uri(path) {
  const type = mime[extname(path)];
  if (!type) throw Error('Unsupported asset ' + path);
  return 'data:' + type + ';base64,' + readFileSync(join('dist', path)).toString('base64');
}

const index = read('index.html');
const entry = index.match(/<script [^>]*src="\.\/(assets\/[^"]+\.js)"/)[1];
const styles = index.match(/<link rel="stylesheet" [^>]*href="\.\/(assets\/[^"]+\.css)"/)[1];
const css = read(styles).replace(/url\(\.\.\/([^)]+)\)/g, (_, path) => 'url(' + uri(path) + ')');
const audio = {};
for (const file of readdirSync('dist/audio', { recursive: true })) {
  if (file.endsWith('.mp3')) {
    const name = 'audio/' + file.replaceAll('\\', '/');
    audio['./' + name] = uri(name);
  }
}
if (!Object.keys(audio).length) throw Error('Missing audio library');

const bundled = await build({
  configFile: false,
  publicDir: false,
  build: {
    write: false,
    target: 'es2022',
    minify: false,
    rollupOptions: {
      input: 'dist/' + entry,
      output: { format: 'iife', inlineDynamicImports: true },
    },
  },
});
const code = bundled.output.find((chunk) => chunk.isEntry).code;
if (!code.includes('./AUDIO_CREDITS.md')) throw Error('Missing credits link');
// This fetch binding is scoped to the inline module, not installed on window.
const moduleText = `
const tracks=${JSON.stringify(audio)};
const fetch=(path,options)=>globalThis.fetch(tracks[path] ?? path,options);
const credits=URL.createObjectURL(new Blob([${JSON.stringify(read('AUDIO_CREDITS.md'))}],{type:'text/plain;charset=utf-8'}));
${code.replace(/['"]\.\/AUDIO_CREDITS\.md['"]/g, 'credits')}
`;
const html = index
  .replace(/<link rel="(?:modulepreload|preload)"[^>]*>/g, '')
  .replace('./art/mark.svg', uri('art/mark.svg'))
  .replace(/<link rel="stylesheet"[^>]*>/, () => '<style>' + css + '</style>')
  .replace(
    /<script type="module"[^>]*><\/script>/,
    () => '<script type="module">' + moduleText.replace(/<\/script/gi, '<\\/script') + '</script>',
  )
  .replace('</body>', () => '<!-- ' + read('fonts/Oswald-OFL.txt').replaceAll('--', '—') + ' -->\n</body>');
const output = process.argv[2] || 'FistsSteel.html';
writeFileSync(output, html);
console.log(output, Object.keys(audio).length, 'tracks');
