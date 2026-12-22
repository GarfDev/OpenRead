// Test-only UDP TURN host. Reuse the locked build's crypto and protocol crates offline.
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

function compile(binary) {
  const host = join(import.meta.dirname, '../../apps/host')
  const tools = join(import.meta.dirname, '../../host/target/toolchain')
  const env = { ...process.env }
  if (!env.CARGO_HOME && existsSync(join(tools, 'cargo/bin/cargo'))) {
    env.CARGO_HOME = join(tools, 'cargo')
    env.RUSTUP_HOME ??= join(tools, 'rustup')
    env.PATH = join(tools, 'cargo/bin') + delimiter + env.PATH
  }

  // Cargo identifies the exact artifacts even when several builds share a target directory.
  const output = execFileSync(
    'cargo',
    [
      'build',
      '--locked',
      '--offline',
      '--manifest-path',
      join(host, 'Cargo.toml'),
      '--message-format=json',
    ],
    { env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  )
  const artifacts = output
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((m) => m.reason === 'compiler-artifact')
  const args = ['--edition=2024', '--crate-name', 'local_turn', '-', '-o', binary]
  for (const dir of new Set(artifacts.flatMap((m) => m.filenames.map(dirname))))
    args.push('-Ldependency=' + dir)
  let example
  for (const name of ['turn', 'shared', 'stun']) {
    const crates = artifacts.filter((m) => m.target.name === 'rtc_' + name)
    const lib = crates[0]?.filenames.find((path) => path.endsWith('.rlib'))
    if (crates.length !== 1 || !lib) throw Error('Expected one locked rtc-' + name + ' library')
    args.push('--extern', (name === 'turn' ? 'rtc_turn' : name) + '=' + lib)
    if (name === 'turn')
      example = join(dirname(crates[0].manifest_path), 'examples/turn_server_udp.rs')
  }
  const source = readFileSync(example, 'utf8')
  // Pin the exact example before selecting lines. Its stock relay binds all interfaces.
  if (
    createHash('sha256').update(source).digest('hex') !==
    '2eb39c8aae11b7d692f3ea9db4a29f51dc15c8276f72457fa7004ede28a9ffbc'
  )
    throw Error('Unexpected rtc-turn example')
  const lines = source.split('\n')
  const part = (first, last) => lines.slice(first - 1, last).join('\n')
  const input = [
    part(7, 10),
    part(12, 12),
    part(15, 19),
    part(23, 35).replace(/^\s*#\[arg.*$/gm, ''),
    '}',
    part(41, 42),
    '}',
    part(46, 51),
    'peer.ip().is_loopback() && peer.port() != 0',
    part(63, 72),
    'let bind_ip = options.public_ip;',
    part(81, 198).replace(
      'if peer == options.listen',
      'if !allocated(relays, peer) || peer == options.listen',
    ),
    part(200, 201),
    // Both directions require a live allocation belonging to this very process.
    `fn allocated(relays: &HashMap<AllocationId, UdpSocket>, peer: SocketAddr) -> bool {
        relays.values().any(|s| s.local_addr().ok() == Some(peer))
    }`,
    part(203, 247),
    'if !peer_addr.ip().is_loopback() { continue; }',
    part(248, 270),
    'if !allocated(relays, peer) { continue; }',
    part(271, 288),
    `let mut pair = String::new();
    io::stdin().read_line(&mut pair)?;
    let options = Options {
        listen: "127.0.0.1:0".parse()?, public_ip: "127.0.0.1".parse()?,
        realm: "fixture".into(), user: vec![pair.trim().into()], relay_min: 0, relay_max: 0,
    };`,
    part(293, 306),
    part(312, 313),
    `std::thread::spawn(|| {
        let _ = io::stdin().read_line(&mut String::new());
        std::process::exit(0);
    });
    println!("{}", listener_address.port());
    loop {`,
    part(319, 334),
    '}',
  ].join('\n')
  execFileSync(env.RUSTC || 'rustc', args, {
    env,
    input,
    timeout: 60000,
    stdio: ['pipe', 'ignore', 'inherit'],
  })
}

export async function startTurn() {
  const dir = await mkdtemp(join(tmpdir(), 'openread-turn-'))
  const binary = join(dir, 'turn')
  let child, done
  async function close() {
    if (child && child.exitCode === null && !child.signalCode) child.kill()
    await done
  }
  try {
    compile(binary)
    const username = randomBytes(12).toString('hex')
    const credential = randomBytes(24).toString('hex')
    child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'], env: {} })
    done = new Promise((resolve) => child.once('close', resolve))
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('TURN startup timed out')), 10000)
      child.once('error', reject)
      child.stdin.on('error', reject)
      child.once('close', () => {
        clearTimeout(timer)
        reject(Error('TURN exited during startup'))
      })
      createInterface({ input: child.stdout }).once('line', (line) => {
        clearTimeout(timer)
        if (/^[1-9]\d{0,4}$/.test(line) && Number(line) <= 65535) resolve(line)
        else reject(Error('Invalid TURN port'))
      })
      child.stdin.write(username + '=' + credential + '\n')
    })
    await rm(dir, { recursive: true, force: true })
    return { urls: `turn:127.0.0.1:${port}?transport=udp`, username, credential, close }
  } catch (error) {
    await close()
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}
