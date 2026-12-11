// Hängt in allen HTML-Dateien unter site/ (auch Unterordner wie site/de/) an styles.css und app.js einen
// Inhalts-Hash (?v=…), damit Browser nach einer Änderung nie das alte Stylesheet mit neuem HTML mischen
// (die Domain schickt max-age=14400). Pfade wie "styles.css", "../styles.css" oder "/styles.css" bleiben
// erhalten, nur der ?v=-Teil wird gesetzt. Aufruf: npm run site
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const dir = path.join(__dirname, '..', 'site');
const hashes = {};
for (const name of ['styles.css', 'app.js']) {
  hashes[name] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex').slice(0, 10);
  console.log(`${name} → ?v=${hashes[name]}`);
}

function htmlFiles(d) {
  const out = [];
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) out.push(...htmlFiles(p));
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

for (const file of htmlFiles(dir)) {
  const rel = path.relative(dir, file).split(path.sep).join('/');
  let html = fs.readFileSync(file, 'utf8');
  let hits = 0;
  for (const [name, hash] of Object.entries(hashes)) {
    // nur ganze Dateinamen (davor Anführungszeichen oder /), damit z. B. "mystyles.css" nicht getroffen wird
    const re = new RegExp(`(["/])${name.replace('.', '\\.')}(\\?v=[0-9a-f]*)?"`, 'g');
    html = html.replace(re, (_, pre) => { hits++; return `${pre}${name}?v=${hash}"`; });
  }
  if (!hits) throw new Error(`${rel} bindet weder styles.css noch app.js ein.`);
  fs.writeFileSync(file, html);
  console.log(`  ${rel}: ${hits} Verweis(e) gesetzt`);
}
