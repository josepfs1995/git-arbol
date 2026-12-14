// Genera build/icon.png y build/icon.ico a partir de un SVG, renderizándolo con Electron.
// Uso: npx electron build/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a3142"/><stop offset="1" stop-color="#151922"/></linearGradient></defs>
  <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#bg)"/>
  <g fill="none" stroke-width="16" stroke-linecap="round">
    <path d="M88 200 V56" stroke="#4c9aff"/>
    <path d="M88 168 C88 128 168 140 168 100 V72" stroke="#4cc38a"/>
    <path d="M88 132 C88 108 132 112 132 88" stroke="#a974ff" opacity=".0"/>
  </g>
  <circle cx="88" cy="56" r="20" fill="#151922" stroke="#4c9aff" stroke-width="12"/>
  <circle cx="88" cy="200" r="20" fill="#151922" stroke="#4c9aff" stroke-width="12"/>
  <circle cx="168" cy="72" r="20" fill="#151922" stroke="#4cc38a" stroke-width="12"/>
  <circle cx="88" cy="128" r="14" fill="#4c9aff"/>
</svg>`;

function ico(pngs) {
  // ICO con imágenes PNG embebidas (soportado desde Windows Vista).
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let off = head.length;
  pngs.forEach(({ size, buf }, i) => {
    const o = 6 + i * 16;
    head.writeUInt8(size >= 256 ? 0 : size, o); head.writeUInt8(size >= 256 ? 0 : size, o + 1);
    head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(buf.length, o + 8); head.writeUInt32LE(off, o + 12);
    off += buf.length;
  });
  return Buffer.concat([head, ...pngs.map(p => p.buf)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 256, height: 256, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,' + encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`));
  await new Promise(r => setTimeout(r, 500));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 256, height: 256 });
  const base = img.resize({ width: 256, height: 256, quality: 'best' });
  const out = path.join(__dirname);
  fs.writeFileSync(path.join(out, 'icon.png'), base.toPNG());
  const sizes = [256, 64, 48, 32, 16];
  fs.writeFileSync(path.join(out, 'icon.ico'), ico(sizes.map(size => ({ size, buf: base.resize({ width: size, height: size, quality: 'best' }).toPNG() }))));
  console.log('icono generado');
  app.quit();
});
