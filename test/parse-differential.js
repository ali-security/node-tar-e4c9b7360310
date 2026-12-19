'use strict'

// The parser must read an archive in the same way as other tar
// programs, so that a check of the archive with one tool holds for
// the other. These cases come from security reports.
const t = require('tap')
const fs = require('fs')
const { resolve } = require('path')
const create = require('../lib/create.js')
const Header = require('../lib/header.js')
const list = require('../lib/list.js')
const Parser = require('../lib/parse.js')
const Pax = require('../lib/pax.js')

const hdr = h => {
  const block = Buffer.alloc(512)
  new Header(Object.assign({ mode: 0o644, size: 0, uid: 501 }, h))
    .encode(block, 0)
  return block
}
const pad = data =>
  Buffer.concat([data, Buffer.alloc((512 - (data.length % 512)) % 512)])
const ent = (h, body) => {
  const data = Buffer.from(body || '')
  return Buffer.concat([hdr(Object.assign({ size: data.length }, h)), pad(data)])
}
const file = (path, body) => ent({ path, type: 'File' }, body)
// One PAX record: "<length> <key>=<value>\n"
const rec = (k, v) => {
  const tail = Buffer.from(` ${k}=${v}\n`)
  let n = tail.length + 1
  while (String(n).length + tail.length !== n) {
    n = String(n).length + tail.length
  }
  return Buffer.concat([Buffer.from(String(n)), tail])
}
const pax = (kv, global) =>
  ent(
    {
      path: 'PaxHeader/p',
      type: global ? 'GlobalExtendedHeader' : 'ExtendedHeader',
    },
    Buffer.concat(kv.map(([k, v]) => rec(k, v)))
  )
const longPath = name =>
  ent({ path: '././@LongLink', type: 'NextFileHasLongPath' }, name + '\0')
const longLink = name =>
  ent({ path: '././@LongLink', type: 'NextFileHasLongLinkpath' }, name + '\0')
const EOA = Buffer.alloc(1024)

const parse = (chunks, opt) => new Promise((res, rej) => {
  const entries = []
  const warnings = []
  const p = new Parser(Object.assign({
    onwarn: (code, message) => {
      warnings.push([code, String(message)])
    },
    onentry: e => {
      entries.push({
        path: e.path,
        size: e.size,
        linkpath: e.linkpath,
        uid: e.uid,
        mtime: e.mtime,
      })
      e.resume()
    },
  }, opt || {}))
  p.on('error', rej)
  p.on('end', () => res({ entries, warnings }))
  p.end(Buffer.concat(chunks.concat([EOA])))
})
const paths = async chunks =>
  (await parse(chunks)).entries.map(e => e.path)

t.test('pending PAX fields apply to the next file entry only', t => {
  t.test('PAX size=0 does not change a GNU long name entry', async t => {
    t.strictSame(
      await paths([
        pax([['size', '0']]),
        hdr({
          path: '././@LongLink',
          type: 'NextFileHasLongPath',
          size: 512,
        }),
        hdr({ path: 'payload-only.txt', type: 'File' }),
        file('real.txt'),
      ]),
      ['payload-only.txt']
    )
  })

  t.test('a large PAX size does not drop a GNU long name', async t => {
    const size = 1024 * 1024 + 1
    const { entries } = await parse([
      pax([['size', String(size)]]),
      longPath('long-name.txt'),
      file('raw-name.txt', 'a'.repeat(size)),
    ])
    t.equal(entries.length, 1)
    t.equal(entries[0].path, 'long-name.txt')
    t.equal(entries[0].size, size)
  })

  for (const type of [
    'ExtendedHeader',
    'GlobalExtendedHeader',
    'NextFileHasLongLinkpath',
  ]) {
    t.test(`PAX size=0 does not change a ${type} entry`, async t => {
      t.strictSame(
        await paths([
          pax([['size', '0']]),
          hdr({ path: 'meta', type, size: 512 }),
          // The body of the meta entry. It is an entry if the parser
          // uses the PAX size for the meta entry.
          hdr({ path: 'hidden.txt', type: 'File' }),
          ent({ path: 'l', type: 'SymbolicLink', linkpath: 'x' }),
        ]),
        ['l']
      )
    })
  }

  // A PAX size of 0 is dropped by the Pax class here, so the cases
  // above hold either way. A PAX size above maxMetaEntrySize made the
  // parser skip the body of the following meta entry instead.
  t.test('a large PAX size does not change a meta entry', t => {
    const opt = { maxMetaEntrySize: 256 }
    const size = 300
    const body = 'a'.repeat(size)

    t.test('NextFileHasLongPath', async t => {
      const { entries } = await parse([
        pax([['size', String(size)]]),
        longPath('long-name.txt'),
        file('raw-name.txt', body),
      ], opt)
      t.equal(entries.length, 1)
      t.equal(entries[0].path, 'long-name.txt')
      t.equal(entries[0].size, size)
    })

    t.test('NextFileHasLongLinkpath', async t => {
      const { entries } = await parse([
        pax([['size', String(size)]]),
        longLink('long-target'),
        ent({ path: 'l', type: 'SymbolicLink', linkpath: 'x' }, body),
      ], opt)
      t.equal(entries.length, 1)
      t.equal(entries[0].path, 'l')
      t.equal(entries[0].linkpath, 'long-target')
    })

    t.test('ExtendedHeader', async t => {
      const { entries } = await parse([
        pax([['size', String(size)]]),
        pax([['path', 'pax-name.txt']]),
        file('raw-name.txt', body),
      ], opt)
      t.equal(entries.length, 1)
      t.equal(entries[0].path, 'pax-name.txt')
      t.equal(entries[0].size, size)
    })

    t.test('GlobalExtendedHeader', async t => {
      const { entries } = await parse([
        pax([['size', String(size)]]),
        pax([['uid', '7']], true),
        file('f', body),
      ], opt)
      t.equal(entries.length, 1)
      t.equal(entries[0].path, 'f')
      t.equal(entries[0].uid, 7)
    })

    t.end()
  })

  t.test('a local size wins over a global size', async t => {
    const { entries } = await parse([
      pax([['size', '512']]),
      pax([['size', '0']], true),
      hdr({ path: 'carrier.txt', type: 'File', size: 512 }),
      hdr({ path: 'hidden.txt', type: 'File' }),
    ])
    t.equal(entries[0].path, 'carrier.txt')
    t.equal(entries[0].size, 512)
  })

  // A global size of 0 is dropped by the Pax class here, so the case
  // above holds either way. A non-zero global size used to win.
  t.test('a local size wins over a non-zero global size', async t => {
    const { entries } = await parse([
      pax([['size', '512']]),
      pax([['size', '1024']], true),
      hdr({ path: 'carrier.txt', type: 'File', size: 512 }),
      hdr({ path: 'hidden.txt', type: 'File' }),
    ])
    t.equal(entries.length, 1)
    t.equal(entries[0].path, 'carrier.txt')
    t.equal(entries[0].size, 512)
  })

  t.test('a local value wins over a global value in the Header', t => {
    const block = hdr({ path: 'f', type: 'File', size: 1 })
    const h = new Header(block, 0, { size: 512, uid: 1 }, { size: 1024, uid: 2 })
    t.equal(h.size, 512)
    t.equal(h.uid, 1)
    t.end()
  })

  t.test('a filter sees each entry that a repack writes', async t => {
    const dir = t.testdir()
    const input = resolve(dir, 'in.tar')
    const output = resolve(dir, 'out.tar')
    fs.writeFileSync(
      input,
      Buffer.concat([
        pax([['size', '512']]),
        pax([['size', '0']], true),
        hdr({ path: 'carrier.txt', type: 'File', size: 512 }),
        hdr({ path: 'hidden.txt', type: 'File' }),
        EOA,
      ])
    )
    const seen = []
    await create(
      {
        file: output,
        filter: p => {
          seen.push(p)
          return p !== 'hidden.txt'
        },
      },
      ['@' + input]
    )
    const written = []
    await list({ file: output, onentry: e => written.push(e.path) })
    t.strictSame(seen, ['carrier.txt'])
    t.strictSame(written, ['carrier.txt'])
  })

  t.test('a local value wins over a global value', async t => {
    const { entries } = await parse([
      pax([['uid', '1']]),
      pax([['uid', '2']], true),
      file('f'),
    ])
    t.equal(entries.length, 1)
    t.equal(entries[0].path, 'f')
    t.equal(entries[0].uid, 1)
  })

  t.test('a global linkpath is ignored', async t => {
    const { entries } = await parse([
      pax([['linkpath', '../../etc/passwd']], true),
      file('f'),
      ent({ path: 'l', type: 'SymbolicLink', linkpath: 'safe' }),
    ])
    t.equal(entries.length, 2)
    t.equal(entries[0].path, 'f')
    t.notOk(entries[0].linkpath, 'no linkpath on a file')
    t.equal(entries[1].path, 'l')
    t.equal(entries[1].linkpath, 'safe')
  })

  t.end()
})

t.test('PAX records are framed by their length', t => {
  t.test('a newline in a value does not start a record', async t => {
    t.strictSame(
      await paths([
        pax([['comment', 'x\n24 path=forged-name.txt']]),
        file('carrier.txt', 'DATA'),
      ]),
      ['carrier.txt']
    )
  })

  t.test('a path with a newline survives encode and parse', t => {
    const path = 'é\n21 path=package.json\n'
    const parsed = Pax.parse(new Pax({ path }).encodeBody())
    t.equal(parsed.path, path)
    t.end()
  })

  const bodies = {
    'no length': 'path=a\n',
    'length too long': '99 path=a\n',
    'length too short': '3 path=a\n',
    'no newline at the end of the record': '9 path=ab',
  }
  for (const [name, body] of Object.entries(bodies)) {
    t.test(`stop at a record with ${name}`, t => {
      const parsed = Pax.parse(
        rec('comment', 'ok') + body + rec('path', 'later'),
        null,
        false
      )
      t.equal(parsed.comment, 'ok')
      // unset fields are null in this version
      t.equal(parsed.path, null)
      t.end()
    })
  }

  t.end()
})

t.test('a NUL ends a name, also before a line break', t => {
  for (const br of ['\n', '\r', ' ', ' ']) {
    const name = `a\0b${br}c\0d`
    const code = br.codePointAt(0).toString(16)
    t.test(`GNU long path, break U+${code}`, async t => {
      t.strictSame(await paths([longPath(name), file('f')]), ['a'])
    })
    t.test(`GNU long linkpath, break U+${code}`, async t => {
      const { entries } = await parse([
        longLink(name),
        ent({ path: 'l', type: 'SymbolicLink', linkpath: 'x' }),
      ])
      t.equal(entries.length, 1)
      t.equal(entries[0].path, 'l')
      t.equal(entries[0].linkpath, 'a')
    })
    t.test(`PAX path, break U+${code}`, async t => {
      t.strictSame(await paths([pax([['path', name]]), file('f')]), ['a'])
    })
    t.test(`ustar name, break U+${code}`, async t => {
      const block = hdr({ path: 'f', type: 'File' })
      block.write(name, 0)
      // write the checksum again for the new name
      block.fill(' ', 148, 156)
      let sum = 0
      for (const b of block) {
        sum += b
      }
      block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
      t.strictSame(await paths([block]), ['a'])
    })
  }
  t.end()
})

t.test('PAX numbers are decimal digits only', t => {
  t.test('a size with a leading zero is decimal', async t => {
    const { entries } = await parse([
      pax([['size', '0512']]),
      hdr({ path: 'README.md', type: 'File' }),
      hdr({ path: 'cover', type: 'File' }),
    ])
    t.equal(entries.length, 1)
    t.equal(entries[0].path, 'README.md')
    t.equal(entries[0].size, 512)
  })

  for (const v of [
    'Infinity',
    '1e30',
    '-5',
    '1.5',
    'abc',
    '0x10',
    '',
    // digits only, but not a safe integer
    '99999999999999999999',
  ]) {
    t.test(`ignore uid=${JSON.stringify(v)}`, async t => {
      const { entries } = await parse([pax([['uid', v]]), file('f')])
      t.equal(entries.length, 1)
      t.equal(entries[0].path, 'f')
      t.equal(entries[0].uid, 501)
    })
  }

  t.test('ignore a time that is not a number', async t => {
    const mtime = new Date('2001-02-03T04:05:06Z')
    const { entries } = await parse([
      pax([['mtime', 'abc']]),
      ent({ path: 'f', type: 'File', mtime }),
    ])
    t.equal(entries.length, 1)
    t.equal(entries[0].path, 'f')
    t.type(entries[0].mtime, Date)
    t.equal(entries[0].mtime.getTime(), mtime.getTime())
  })

  t.test('repack an archive that has uid=Infinity', async t => {
    const dir = t.testdir()
    const input = resolve(dir, 'in.tar')
    const output = resolve(dir, 'out.tar')
    fs.writeFileSync(
      input,
      Buffer.concat([
        pax([['uid', 'Infinity']]),
        file('a.txt', 'hello'),
        EOA,
      ])
    )
    await create({ file: output }, ['@' + input])
    const written = []
    await list({ file: output, onentry: e => written.push(e.path) })
    t.strictSame(written, ['a.txt'])
  })

  t.end()
})

t.test('an entry after a lone null block', t => {
  const chunks = [
    file('index.js', 'first\n'),
    Buffer.alloc(512),
    file('index.js', 'second\n'),
  ]
  t.test('is read, with a warning', async t => {
    const { entries, warnings } = await parse(chunks)
    t.equal(entries.length, 2)
    t.equal(entries[0].path, 'index.js')
    t.equal(entries[0].size, 6)
    t.equal(entries[1].path, 'index.js')
    t.equal(entries[1].size, 7)
    t.strictSame(warnings, [
      ['TAR_BAD_ARCHIVE', 'entry after a lone null block'],
    ])
  })
  t.test('is an error in strict mode', async t => {
    await t.rejects(parse(chunks, { strict: true }), {
      message: 'TAR_BAD_ARCHIVE: entry after a lone null block',
      tarCode: 'TAR_BAD_ARCHIVE',
    })
  })
  t.end()
})

t.test('a PAX name wins over a GNU long name', t => {
  const link = ent({ path: 'l', type: 'SymbolicLink', linkpath: 'hdr' })
  t.test('PAX path, then GNU long path', async t => {
    t.strictSame(
      await paths([pax([['path', 'pax']]), longPath('gnu'), file('f')]),
      ['pax']
    )
  })
  t.test('GNU long path, then PAX path', async t => {
    t.strictSame(
      await paths([longPath('gnu'), pax([['path', 'pax']]), file('f')]),
      ['pax']
    )
  })
  t.test('PAX linkpath, then GNU long linkpath', async t => {
    const { entries } = await parse([
      pax([['linkpath', 'pax']]),
      longLink('gnu'),
      link,
    ])
    t.equal(entries.length, 1)
    t.equal(entries[0].path, 'l')
    t.equal(entries[0].linkpath, 'pax')
  })
  t.test('GNU long linkpath, then PAX linkpath', async t => {
    const { entries } = await parse([
      longLink('gnu'),
      pax([['linkpath', 'pax']]),
      link,
    ])
    t.equal(entries.length, 1)
    t.equal(entries[0].path, 'l')
    t.equal(entries[0].linkpath, 'pax')
  })
  t.test('GNU long path with a PAX header that has no path', async t => {
    t.strictSame(
      await paths([pax([['uid', '7']]), longPath('gnu'), file('f')]),
      ['gnu']
    )
  })
  t.end()
})
