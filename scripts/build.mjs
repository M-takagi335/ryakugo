import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const dictionary = 'node_modules/kuromoji';
await mkdir('dist/vendor', { recursive: true });
await Promise.all([
  cp('app', 'dist', { recursive: true }),
  cp(dictionary + '/dict', 'dist/vendor/dict', { recursive: true }),
  ...['build/kuromoji.js','LICENSE-2.0.txt','NOTICE.md'].map(file =>
    cp(dictionary + '/' + file, 'dist/vendor/' + file.split('/').at(-1)))
]);
const files = (await readdir('app')).filter(file => file !== 'sw.js');
const assets = ['./', ...files.map(file => './' + file), './vendor/kuromoji.js',
  ...(await readdir('dist/vendor/dict')).map(file => './vendor/dict/' + file)];
const hash = createHash('sha256');
for (const file of assets.slice(1)) hash.update(await readFile('dist/' + file));
const worker = await readFile('app/sw.js', 'utf8');
hash.update(worker);
const version = hash.digest('hex').slice(0, 16);
const versioned = path => path + '?v=' + version;
const entrypoints = new Set(['./style.css', './app.js']);
const html = await readFile('dist/index.html', 'utf8');
await writeFile('dist/index.html', html.replace(/\.\/(?:style\.css|app\.js)/g, versioned));
await writeFile('dist/sw.js', worker.replace('__VERSION__', version)
  .replace('/* assets */[]', JSON.stringify(assets.map(path => entrypoints.has(path) ? versioned(path) : path))));
