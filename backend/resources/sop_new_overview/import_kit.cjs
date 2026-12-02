// Import the user-supplied kit directly. Never read SOP Main's resources or DB.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const root = path.resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('Usage: node import_kit.cjs <developer-kit directory>');
const sourcePath = path.join(root, 'outputs', 'dress-outlet-sop-library.html');
const bytes = fs.readFileSync(sourcePath);
const source = bytes.toString('utf8');
const pattern = /(<script id="sop-data" type="application\/json">)([\s\S]*?)(<\/script>)/;
const match = source.match(pattern);
if (!match) throw new Error('Source data script missing');
const data = JSON.parse(match[2]);
let template = source.replace(pattern, (_, start, payload, end) => start + '{}' + end);
data.referenceData = {};
for (const key of ['DEPTS', 'PEOPLE', 'SETUP', 'LOOSE', 'DOCREFS']) {
  const declaration = new RegExp('^const ' + key + '=(.*);$', 'm');
  const found = template.match(declaration);
  if (!found) throw new Error('Source reference missing: ' + key);
  data.referenceData[key] = vm.runInNewContext('(' + found[1] + ')', {}, { timeout: 1000 });
  template = template.replace(declaration, 'const ' + key + '=DATA.referenceData.' + key + ';');
}
const departments = ['Retail Customer Service', 'Wholesale'];
const selected = data.sops.filter(s => departments.includes(s.department));
if (selected.length !== 41) throw new Error('Unexpected department records; review source before importing');
const hash = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const seed = JSON.stringify(data);
const provenance = {
  sourceDirectory: root,
  sourceFile: 'outputs/dress-outlet-sop-library.html',
  sourceSha256: hash(bytes),
  templateSha256: hash(template),
  seedSha256: hash(seed),
  version: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
  departments,
  procedureIds: selected.map(s => s.id),
  steps: selected.reduce((n, s) => n + s.steps.length, 0),
  subtasks: selected.reduce((n, s) => n + s.subtasks.length, 0),
};
// Extraction changes only the data placeholders. All source HTML, CSS, popup
// renderers, reporting logic and event handlers otherwise remain byte-for-byte.
fs.writeFileSync(path.join(__dirname, 'library.html'), template);
fs.writeFileSync(path.join(__dirname, 'seed.json'), seed);
fs.writeFileSync(path.join(__dirname, 'provenance.json'), JSON.stringify(provenance, null, 2) + '\n');
console.log(JSON.stringify({ sourceSha256: provenance.sourceSha256, procedures: selected.length, steps: provenance.steps, subtasks: provenance.subtasks }));
