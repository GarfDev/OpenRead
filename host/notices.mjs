// Run from host/ after a locked build. Collect licenses from
// the exact target's cached crates, without downloading unrelated packages.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
const screen = process.argv.includes('--screen')
const target = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: (.+)$/m)[1]
const bundled = new Set(
  execFileSync(
    'cargo',
    [
      'tree',
      '--locked',
      '--target',
      screen ? 'wasm32-unknown-unknown' : target,
      '-p',
      screen ? 'openread-screen' : 'openread-host',
      '--prefix',
      'none',
      '--format',
      '{p}',
    ],
    { encoding: 'utf8' },
  )
    .split('\n')
    .map((row) => row.split(' ')[0]),
)
const { packages } = JSON.parse(
  execFileSync(
    'cargo',
    [
      'metadata',
      '--format-version',
      '1',
      '--manifest-path',
      'Cargo.toml',
      '--locked',
      ...(screen ? [] : ['--offline']),
      '--filter-platform',
      target,
    ],
    { encoding: 'utf8', maxBuffer: 8000000 },
  ),
)
for (const pkg of packages.filter((p) => p.source && bundled.has(p.name))) {
  const root = dirname(pkg.manifest_path)
  const licenses = readdirSync(root, { withFileTypes: true }).filter(
    (e) => e.isFile() && /^(license|notice|copying)/i.test(e.name),
  )
  // Several rust-bitcoin crates declare CC0 without bundling its legal text.
  if (!licenses.length && pkg.license === 'CC0-1.0') {
    const source = packages.find((p) => p.name === 'secp256k1' && p.license === pkg.license)
    const text = readFileSync(join(dirname(source.manifest_path), 'LICENSE'), 'utf8')
    if (!text.includes('CC0 1.0 Universal')) throw Error('Expected CC0 license')
    console.log(pkg.name + ' ' + pkg.version + ' (CC0-1.0)\n' + text)
    continue
  }
  if (!licenses.length) throw Error('Check licenses for ' + pkg.name)
  console.log(pkg.name + ' ' + pkg.version + ' (' + pkg.license + ')')
  for (const file of licenses.sort((a, b) => a.name.localeCompare(b.name)))
    console.log(readFileSync(join(root, file.name), 'utf8'))
}
