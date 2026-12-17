import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseHosts, hostOrigin } from '../webseeds.js'
test('only explicit, credential-free HTTPS origins and loopback HTTP are accepted', () => {
  for (const value of [
    'file:///etc/',
    'http://host.example',
    'https://user:secret@host.example/',
    'https://host.example/path',
    'https://host.example/?token=1',
    'https://host.example/#secret',
    'javascript:alert(1)',
  ])
    assert.throws(() => hostOrigin(value))
  assert.deepEqual(
    parseHosts('https://Host.example/\nhttps://host.example http://127.0.0.1:7331'),
    ['https://host.example', 'http://127.0.0.1:7331'],
  )
  assert.throws(() =>
    parseHosts(Array.from({ length: 6 }, (_, i) => 'https://host' + i + '.example').join('\n')),
  )
  assert.deepEqual(parseHosts(''), [])
})
