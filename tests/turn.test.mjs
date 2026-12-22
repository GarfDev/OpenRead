import assert from 'node:assert/strict'
import { test } from 'node:test'
import { turnServer } from '../apps/web/turn.js'

const username = '123456:reader'
const credential = 'a+B/C=='
const parse = (url) => turnServer(url, username, credential)

test('valid TURN hosts, transports and port boundaries produce one ICE URL', () => {
  for (const url of [
    'turn:localhost',
    'turn:relay-1.example:1?transport=udp',
    'turn:192.0.2.8:65535?transport=tcp',
    'turn:[::1]:3478',
    'turns:[2001:db8::1]:5349?transport=tcp',
    'turns:[::ffff:192.0.2.1]',
    'turns:relay.example',
    'TURN:Relay.Example:3478?transport=TCP',
  ])
    assert.deepEqual(parse(url), { urls: url.toLowerCase(), username, credential })
})

test('reject credentials embedded in URLs, unrelated schemes, paths and extra query fields', () => {
  for (const url of [
    null,
    [],
    {},
    '',
    'stun:relay.example',
    'https://relay.example',
    'turn://relay.example',
    'turn:user@relay.example',
    'turn:user:pw@relay.example',
    'turn:relay.example/',
    'turn:relay.example/path',
    'turn:relay.example\\path',
    'turn:relay.example#fragment',
    'turn:relay.example?token=abc',
    'turn:relay.example?transport=udp&transport=tcp',
    'turn:relay.example?transport=udp#',
    'turn:relay.example?transport=tls',
    'turns:relay.example?transport=udp',
    'turn:relay.example?',
    ' turn:relay.example',
    'turn:relay.example\n',
    'turn:re\tlay.example',
    'turn:relay%40example',
  ])
    assert.equal(parse(url), null)
})

test('reject malformed DNS names, ambiguous numeric addresses, invalid IPv6 and ports', () => {
  for (const host of [
    '',
    '.',
    'a..b',
    '-bad.test',
    'bad-.test',
    'bad_host',
    'K.test',
    'a'.repeat(64) + '.test',
    Array(5).fill('a'.repeat(60)).join('.'),
    '127.1',
    '0x7f000001',
    '2130706433',
    '127.0.00.1',
    '256.1.1.1',
    '1.2.3.4.5',
    '::1',
    '[127.0.0.1]',
    '[::1',
    '[:::1]',
    '[fe80::1%25eth0]',
    '[::1]tail',
    'relay.example:',
    'relay.example:-1',
    'relay.example:0',
    'relay.example:65536',
    'relay.example:1:2',
    '[::1]:xyz',
  ])
    assert.equal(parse('turn:' + host), null, host)
})

test('credentials must be nonblank strings without controls and remain separate and unmodified', () => {
  const url = 'turn:relay.example'
  for (const invalid of [null, undefined, false, 42, {}, [], '', '  ', 'x\n', '\0', 'a\tb']) {
    assert.equal(turnServer(url, invalid, credential), null)
    assert.equal(turnServer(url, username, invalid), null)
  }
  assert.deepEqual(turnServer(url, 'người đọc', ' key:@ '), {
    urls: url,
    username: 'người đọc',
    credential: ' key:@ ',
  })
})
