export async function createPixQr(payload) {
  const { qrcode } = typeof document === 'undefined'
    ? await import('qrcode-generator')
    : await import('../vendor/qrcode-generator.mjs');
  const code = qrcode(0, 'M');
  code.addData(payload, 'Byte');
  code.make();
  return { size: code.getModuleCount(), isDark: code.isDark };
}
