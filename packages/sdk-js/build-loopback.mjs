// Compile against the exact offline artifacts of the host build, never its application code.
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
const artifacts = execFileSync(
  'cargo',
  [
    'build',
    '--locked',
    '--offline',
    '--manifest-path',
    process.argv[2] || 'apps/host/Cargo.toml',
    '--message-format=json',
  ],
  { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
)
  .trim()
  .split('\n')
  .map(JSON.parse)
  .filter((m) => m.reason === 'compiler-artifact')
const host = artifacts.find((a) => a.target.name === 'openread-host').executable
const out = join(dirname(host), 'sdk-loopback')
const args = ['--edition=2024', join(import.meta.dirname, 'loopback.rs'), '-o', out]
for (const dir of new Set(artifacts.flatMap((m) => m.filenames.map(dirname))))
  args.push('-Ldependency=' + dir)
for (const name of ['async_trait', 'rtc_ice', 'rustls', 'serde_json', 'tokio', 'webrtc']) {
  const paths = artifacts
    .filter((m) => m.target.name === name)
    .flatMap((m) => m.filenames.filter((f) => /\.(rlib|dylib|so)$/.test(f)))
  if (paths.length !== 1) throw Error('Expected a single artifact for ' + name)
  args.push('--extern', name + '=' + paths[0])
}
execFileSync('rustc', args, { stdio: 'inherit' })
console.log(out)
