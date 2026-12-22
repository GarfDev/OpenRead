import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'
const bundle = await build({
  entryPoints: ['apps/web/app.js'],
  bundle: true,
  write: false,
  minify: true,
  legalComments: 'inline',
})
const html = await readFile('apps/web/index.html', 'utf8')
const packages = [
  'trystero',
  '@trystero-p2p/core',
  '@trystero-p2p/nostr',
  '@noble/secp256k1',
  'nostr-tools',
  '@noble/curves',
  '@noble/ciphers',
  '@noble/hashes',
  '@scure/base',
]
const notices = await Promise.all(
  packages.map(
    async (pkg) => pkg + '\n' + (await readFile('node_modules/' + pkg + '/LICENSE', 'utf8')),
  ),
)
const license = await readFile('LICENSE', 'utf8')
const script = bundle.outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script')
if (!html.includes('<!--bundle-->')) throw Error('Missing script placeholder')
// Build a byte-identical offline copy from a fixed template, never from
// the live DOM, which may contain private filenames and peer data.
const shell = html.replace(
  /<!doctype html>/i,
  () => '<!doctype html>\n<!--\nOpenRead\n' + license + '\n' + notices.join('\n') + '-->',
)
const template = JSON.stringify(shell).replaceAll('<', '\\u003c')
const setup = `const original = ${template}.replace('<!--bundle-->', () => document.currentScript.outerHTML);
document.getElementById('appFile').href = URL.createObjectURL(new Blob([original], {type:'text/html;charset=utf-8'}));`
await writeFile(
  'OpenRead.html',
  shell.replace('<!--bundle-->', () => '<script>' + setup + '\n' + script + '</script>'),
)
