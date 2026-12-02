import { copyFile, mkdir } from 'node:fs/promises';

const vendor = new URL('../public/vendor/', import.meta.url);
await mkdir(vendor, { recursive: true });
for (const [source, target] of [
  ['jspdf/dist/jspdf.umd.min.js', 'jspdf.umd.min.js'],
  ['jspdf/LICENSE', 'jspdf-LICENSE'],
  ['@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2', 'manrope.woff2'],
  ['@fontsource-variable/manrope/LICENSE', 'manrope-LICENSE']
]) {
  await copyFile(new URL('../node_modules/' + source, import.meta.url), new URL(target, vendor));
}
