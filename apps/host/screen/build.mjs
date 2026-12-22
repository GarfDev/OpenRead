import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { homedir } from 'node:os'

const target = 'wasm32-unknown-unknown'
const home = process.env.CARGO_HOME || resolve(homedir(), '.cargo')
execFileSync(
  'cargo',
  ['build', '--locked', '-p', 'openread-screen', '--target', target, '--release'],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      // Keep the original virtual paths in the reproducible scanner.
      CARGO_ENCODED_RUSTFLAGS: [
        `--remap-path-prefix=${process.cwd()}=/host`,
        // Match the published scanner even when Cargo's cache lives outside the checkout.
        `--remap-path-prefix=${home}=/host/target/toolchain/cargo`,
      ].join('\x1f'),
    },
  },
)
const wasm = readFileSync(`target/${target}/release/openread_screen.wasm`)
const licenses = execFileSync(process.execPath, ['notices.mjs', '--screen'], { encoding: 'utf8' })
if (!licenses.includes('rawzip ') || !licenses.includes('miniz_oxide '))
  throw Error('Missing licenses')
writeFileSync(
  '../web/screen.generated.js',
  `/*!\n${licenses.replaceAll('*/', '* /')}*/\nexport default '${wasm.toString('base64')}'\n`,
)
