// Run from host/ after a locked build. Collect licenses from
// the exact target's cached crates, without downloading unrelated packages.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
const target = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: (.+)$/m)[1]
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
      '--offline',
      '--filter-platform',
      target,
    ],
    { encoding: 'utf8', maxBuffer: 8000000 },
  ),
)
for (const pkg of packages.filter((p) => p.source)) {
  const root = dirname(pkg.manifest_path)
  const licenses = readdirSync(root, { withFileTypes: true }).filter(
    (e) => e.isFile() && /^(license|notice|copying)/i.test(e.name),
  )
  if (!licenses.length) throw Error('Check licenses for ' + pkg.name)
  console.log(pkg.name + ' ' + pkg.version + ' (' + pkg.license + ')')
  for (const file of licenses) console.log(readFileSync(join(root, file.name), 'utf8'))
}
