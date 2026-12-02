// One-time, lossless mechanical extraction of the developer-kit payload.
// Run from any directory; re-running verifies the existing seed, without reset.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const templatePath = path.join(__dirname, 'library.html');
const seedPath = path.join(__dirname, 'seed.json');
const html = fs.readFileSync(templatePath, 'utf8');
const pattern = /(<script id="sop-data" type="application\/json">)([\s\S]*?)(<\/script>)/;
const match = html.match(pattern);
if (!match) throw new Error('Data script not found');
const data = JSON.parse(match[2]);
if (!data.sops) {
  if (!JSON.parse(fs.readFileSync(seedPath, 'utf8')).sops) throw new Error('Seed missing');
  console.log('Seed already extracted.');
} else {
  if (fs.existsSync(seedPath)) throw new Error('Refusing to overwrite existing seed');
  fs.writeFileSync(seedPath, JSON.stringify(data), { flag: 'wx' });
  fs.writeFileSync(templatePath, html.replace(pattern, (_, start, payload, end) => start + '{}' + end));
  console.log(`Extracted ${data.sops.length} SOPs; template contains no embedded data.`);
}

// Reference-desk records were constants in the standalone script; move those
// records too, leaving only presentation and interaction code in the template.
let template = fs.readFileSync(templatePath, 'utf8');
const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
let changed = false;
for (const key of ['DEPTS', 'PEOPLE', 'SETUP', 'LOOSE', 'DOCREFS']) {
  const regex = new RegExp('^const ' + key + '=(.*);$', 'm');
  const declaration = template.match(regex);
  if (!declaration) throw new Error('Missing reference declaration: ' + key);
  if (declaration[1] === 'DATA.referenceData.' + key) continue;
  const value = vm.runInNewContext('(' + declaration[1] + ')', {}, { timeout: 1000 });
  seed.referenceData ||= {};
  if (seed.referenceData[key]) throw new Error('Refusing to overwrite existing reference seed: ' + key);
  seed.referenceData[key] = value;
  template = template.replace(regex, 'const ' + key + '=DATA.referenceData.' + key + ';');
  changed = true;
}
if (changed) {
  fs.writeFileSync(seedPath, JSON.stringify(seed));
  fs.writeFileSync(templatePath, template);
  console.log('Reference-desk records extracted into seed data.');
}
