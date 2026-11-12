// Gibt den Dashboard-Link mit Zugangsschlüssel aus. Aufruf: npm run dashboard   (--open öffnet den Browser)
require('./lib/env');
const { execFile } = require('child_process');
const dash = require('./dashboard/key');

const url = dash.link();
console.log(`\nDashboard: ${url}\n(Der Bot muss laufen. Link nicht weitergeben – er enthält den Zugangsschlüssel.)\n`);
if (process.argv.includes('--open')) {
  if (process.platform === 'win32') execFile('rundll32', ['url.dll,FileProtocolHandler', url]);
  else execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [url]);
}
