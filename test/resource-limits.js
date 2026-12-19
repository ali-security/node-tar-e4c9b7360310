'use strict'

// A small archive must not use memory or CPU without limit, stop
// the extraction, or crash the process. GHSA-343g-5v7x-x325,
// GHSA-7c32-79xj-j3jp, GHSA-98v3-7xjr-fg83, GHSA-25mm-r35j-6hgm,
// GHSA-72fp-85cc-g945, GHSA-9239-v992-p74f.
const t = require('tap')
const fs = require('fs')
const { resolve } = require('path')
const { setFlagsFromString } = require('v8')
const { runInNewContext } = require('vm')
const Header = require('../lib/header.js')
const Parser = require('../lib/parse.js')
const pathReservations = require('../lib/path-reservations.js')
const Unpack = require('../lib/unpack.js')
const UnpackSync = Unpack.Sync

const ent = (h, body = '') => {
  const data = Buffer.from(body)
  const block = Buffer.alloc(512)
  new Header({ mode: 0o644, ...h, size: data.length }).encode(block, 0)
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512)
  return Buffer.concat([block, data, pad])
}
const longLink = name =>
  ent({ path: '././@LongLink', type: 'NextFileHasLongLinkpath' }, name + '\0')
const longPath = name =>
  ent({ path: '././@LongLink', type: 'NextFileHasLongPath' }, name + '\0')
const EOA = Buffer.alloc(1024)

// An extraction that never ends fails the test, rather than leaving
// the process with nothing to do, which would end it early.
const STALL_TIMEOUT = 10000

const unpack = (t, chunks, sync, opt = {}) => new Promise((res, rej) => {
  // a second t.testdir() call would remove the fixture of the first one
  const cwd = opt.cwd || t.testdir()
  const warnings = []
  const timer = setTimeout(() => {
    rej(new Error('the extraction did not end'))
  }, STALL_TIMEOUT)
  const u = new (sync ? UnpackSync : Unpack)({
    ...opt,
    cwd,
    onwarn: (code, message) => {
      warnings.push([code, String(message)])
    },
  })
  u.on('error', er => {
    clearTimeout(timer)
    rej(er)
  })
  u.on('end', () => {
    clearTimeout(timer)
    res({ cwd, warnings })
  })
  u.end(Buffer.concat(chunks.concat(EOA)))
})

for (const sync of [false, true]) {
  t.test(sync ? 'sync' : 'async', t => {
    t.test('reject a linkpath that is too deep', async t => {
      const { cwd, warnings } = await unpack(t, [
        longLink('a/'.repeat(1024) + 'x'),
        ent({ path: 'ln', type: 'SymbolicLink', linkpath: 'p' }),
      ], sync)
      t.strictSame(warnings, [
        ['TAR_ENTRY_ERROR', 'linkpath excessively deep'],
      ])
      t.strictSame(fs.readdirSync(cwd), [])
    })

    t.test('reject a linkpath that is too long', async t => {
      const { cwd, warnings } = await unpack(t, [
        longLink('a'.repeat(32769)),
        ent({ path: 'ln', type: 'SymbolicLink', linkpath: 'p' }),
      ], sync)
      t.strictSame(warnings, [
        ['TAR_ENTRY_ERROR', 'linkpath excessively long'],
      ])
      t.strictSame(fs.readdirSync(cwd), [])
    })

    t.test('reject a path that is too long', async t => {
      const { cwd, warnings } = await unpack(t, [
        longPath(('a'.repeat(99) + '/').repeat(400) + 'x'),
        ent({ path: 'f', type: 'File' }),
      ], sync)
      t.strictSame(warnings, [
        ['TAR_ENTRY_ERROR', 'path excessively long'],
      ])
      t.strictSame(fs.readdirSync(cwd), [])
    })

    const related = {
      'a link to its parent directory': {
        path: 'a/b',
        type: 'Link',
        linkpath: 'a',
      },
      'a symlink to its child': {
        path: 'a',
        type: 'SymbolicLink',
        linkpath: 'a/b',
      },
      'a symlink to its parent directory': {
        path: 'a/b',
        type: 'SymbolicLink',
        linkpath: 'a',
      },
      'a symlink to its own path': {
        path: 'a',
        type: 'SymbolicLink',
        linkpath: './a',
      },
    }
    for (const [name, header] of Object.entries(related)) {
      t.test(`extraction continues after ${name}`, async t => {
        const { cwd } = await unpack(t, [
          ent(header),
          ent({ path: 'after.txt', type: 'File' }, 'ok'),
        ], sync)
        t.equal(fs.readFileSync(resolve(cwd, 'after.txt'), 'utf8'), 'ok')
      })
    }

    t.test('the stream ends after an entry that fails', async t => {
      const { cwd, warnings } = await unpack(t, [
        ent({ path: 'l', type: 'Link', linkpath: 'missing' }),
        ent({ path: 'after.txt', type: 'File' }, 'ok'),
      ], sync)
      t.equal(warnings.length, 1)
      t.equal(warnings[0][0], 'TAR_ENTRY_ERROR')
      t.match(warnings[0][1], /^ENOENT/)
      t.equal(fs.readFileSync(resolve(cwd, 'after.txt'), 'utf8'), 'ok')
    })

    t.test('the stream ends after an entry that is skipped', async t => {
      const cwd = t.testdir({ f: 'old' })
      const { warnings } = await unpack(t, [
        ent({ path: 'f', type: 'File' }, 'new'),
      ], sync, { cwd, keep: true })
      t.strictSame(warnings, [])
      t.equal(fs.readFileSync(resolve(cwd, 'f'), 'utf8'), 'old')
    })

    t.end()
  })
}

t.test('a reservation is released when its work is done', {
  skip: typeof WeakRef === 'undefined' && 'WeakRef is not available',
}, async t => {
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc')
  const reservations = pathReservations()
  let ref
  await new Promise(res => {
    const held = { big: new Array(1000).fill('x') }
    ref = new WeakRef(held)
    reservations.reserve(['a/b', 'a/c'], done => {
      t.equal(held.big.length, 1000)
      done()
      res()
    })
  })
  // Let the promise callbacks drop their references.
  await new Promise(res => setTimeout(res, 10))
  gc()
  t.ok(ref)
  t.equal(ref.deref(), undefined)
  // The reservation system still works.
  const order = []
  reservations.reserve(['a/b'], done => {
    order.push(1)
    done()
  })
  t.strictSame(order, [1])
})

t.test('the parser keeps no data after the end of the archive', t => {
  const p = new Parser()
  const entries = []
  p.on('entry', e => {
    entries.push(e.path)
    e.resume()
  })
  p.write(Buffer.concat([ent({ path: 'f', type: 'File' }), EOA]))
  const filler = Buffer.alloc(64 * 1024, 1)
  for (let i = 0; i < 16; i++) {
    p.write(filler)
  }
  const kept = Object.getOwnPropertySymbols(p)
    .map(s => p[s])
    .filter(v => Buffer.isBuffer(v))
  t.strictSame(kept, [])
  p.end()
  t.strictSame(entries, ['f'])
  t.end()
})

// node-tar 6 has no zstd support. Brotli is the decompressor that a
// Node.js runtime may lack, so it stands in for zstd here.
t.test('brotli data on a runtime with no brotli support is an error', t => {
  const minizlib = require('minizlib')
  class BrotliDecompress {
    constructor () {
      throw new TypeError('Compression method not supported')
    }
  }
  const MockParser = t.mock('../lib/parse.js', {
    minizlib: { ...minizlib, BrotliDecompress },
  })
  const p = new MockParser({ brotli: true })
  const errors = []
  p.on('error', er => errors.push(er))
  p.end(Buffer.alloc(512))
  t.match(errors, [{ message: 'Compression method not supported' }])
  t.end()
})
