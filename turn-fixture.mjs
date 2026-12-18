// Test-only UDP TURN host. Reuse the locked build's crypto and protocol crates offline.
import { spawnSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { globSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const target = join(import.meta.dirname, 'host/target')
function cached(pattern) {
  const files = globSync(pattern, { cwd: target })
  if (files.length !== 1) throw Error('Expected one cached TURN dependency: ' + pattern)
  return join(target, files[0])
}

function compile(binary) {
  const source = readFileSync(
    cached('toolchain/cargo/registry/src/*/rtc-turn-0.21.4/examples/turn_server_udp.rs'),
    'utf8',
  )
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
  const args = ['--edition=2024', '--crate-name', 'local_turn', '-', '-o', binary]
  for (const dir of globSync('debug/build/*/*/out', { cwd: target }))
    args.push('-Ldependency=' + join(target, dir))
  for (const name of ['turn', 'shared', 'stun']) {
    const path = cached(`debug/build/rtc-${name}/*/out/librtc_${name}-*.rlib`)
    args.push('--extern', (name === 'turn' ? 'rtc_turn' : name) + '=' + path)
  }
  const result = spawnSync(cached('toolchain/rustup/toolchains/stable-*/bin/rustc'), args, {
    input,
    timeout: 60000,
    stdio: ['pipe', 'ignore', 'inherit'],
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error('Failed to compile the local TURN fixture')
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
