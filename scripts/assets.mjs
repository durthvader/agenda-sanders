import { copyFile, mkdir } from 'node:fs/promises';

const vendor = new URL('../public/vendor/', import.meta.url);
await mkdir(vendor, { recursive: true });
for (const [source, target] of [
  ['jspdf/dist/jspdf.umd.min.js', 'jspdf.umd.min.js'],
  ['jspdf/LICENSE', 'jspdf-LICENSE'],
  ['write-excel-file/bundle/write-excel-file.min.js', 'write-excel-file.min.js'],
  ['write-excel-file/LICENSE', 'write-excel-file-LICENSE'],
  ['qrcode-generator/dist/qrcode.mjs', 'qrcode-generator.mjs'],
  ['@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2', 'manrope.woff2'],
  ['@fontsource-variable/manrope/LICENSE', 'manrope-LICENSE']
]) {
  await copyFile(new URL('../node_modules/' + source, import.meta.url), new URL(target, vendor));
}
await copyFile(new URL('../licenses/qrcode-generator-LICENSE', import.meta.url), new URL('qrcode-generator-LICENSE', vendor));
