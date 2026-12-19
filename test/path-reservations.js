const t = require('tap')

// load up the posix and windows versions of the reserver
if (process.platform === 'win32') {
  process.env.TESTING_TAR_FAKE_PLATFORM = 'posix'
}
const posixReservations = t.mock('../lib/path-reservations.js', {
  path: require('path').posix,
})
const { reserve } = posixReservations()
delete process.env.TESTING_TAR_FAKE_PLATFORM
if (process.platform !== 'win32') {
  process.env.TESTING_TAR_FAKE_PLATFORM = 'win32'
}
const { reserve: winReserve } = t.mock('../lib/path-reservations.js', {
  path: require('path').win32,
})()

t.test('basic race', t => {
  // simulate the race conditions we care about
  let didFile = false
  const file = done => {
    t.equal(didFile, false, 'only call file once')
    didFile = true
    t.equal(didLink, false, 'do file before link')
    setTimeout(done)
  }

  let didLink = false
  const link = done => {
    t.equal(didLink, false, 'only call once')
    t.equal(didFile, true, 'do file before link')
    didLink = true
    // make sure this one is super duper cleared lol
    // the subsequent calls are no-ops, but verify as much
    done()
    done()
    done()
  }

  let didDir = false
  const dir = done => {
    t.equal(didDir, false, 'only do dir once')
    t.equal(didLink, true, 'do link before dir')
    didDir = true
    done()
  }

  let didDir2 = false
  const dir2 = done => {
    t.equal(didDir, true, 'did dir before dir2')
    t.equal(didDir2, false, 'only do dir2 once')
    didDir2 = true
    done()
  }

  let didDir3 = false
  const dir3 = done => {
    t.equal(didDir2, true, 'did dir2 before dir3')
    t.equal(didDir3, false, 'only do dir3 once')
    didDir3 = true
    done()
    t.end()
  }

  t.ok(reserve(['a/b/c/d'], file), 'file starts right away')
  t.notOk(reserve(['a/B/c////D', 'a/b/e'], link), 'link waits')
  t.notOk(reserve(['a/b/e/f'], dir), 'dir waits')
  t.notOk(reserve(['a/b'], dir2), 'dir2 waits')
  t.notOk(reserve(['a/b/x'], dir3), 'dir3 waits')
})

t.test('unicode shenanigans', t => {
  const e1 = Buffer.from([0xc3, 0xa9])
  const e2 = Buffer.from([0x65, 0xcc, 0x81])
  let didCafe1 = false
  const cafe1 = done => {
    t.equal(didCafe1, false, 'did cafe1 only once')
    t.equal(didCafe2, false, 'did cafe1 before cafe2')
    didCafe1 = true
    setTimeout(done)
  }
  let didCafe2 = false
  const cafe2 = done => {
    t.equal(didCafe1, true, 'did cafe1 before cafe2')
    t.equal(didCafe2, false, 'did cafe2 only once')
    didCafe2 = true
    done()
    t.end()
  }
  const cafePath1 = `c/a/f/${e1}`
  const cafePath2 = `c/a/f/${e2}`
  t.ok(reserve([cafePath1], cafe1))
  t.notOk(reserve([cafePath2], cafe2))
})

t.test('case folding shenanigans', t => {
  // characters that case-fold into a different sequence on case
  // insensitive filesystems (eg, macOS APFS) must collide with the
  // sequence they fold to.  GHSA-r6q2-hw4h-h46w
  const pairs = [
    ['ﬀ', 'FF'],
    ['ﬁ', 'fi'],
    ['ß', 'SS'],
    ['ẞ', 'ss'],
    ['ſ', 's'],
  ]
  t.plan(pairs.length)
  pairs.forEach(([lig, expanded], i) => {
    t.test(`${lig} => ${expanded}`, t => {
      let didLig = false
      let didExpanded = false
      const ligFn = done => {
        t.equal(didLig, false, 'did ligature only once')
        t.equal(didExpanded, false, 'did ligature before expansion')
        didLig = true
        setTimeout(done)
      }
      const expandedFn = done => {
        t.equal(didLig, true, 'did ligature before expansion')
        t.equal(didExpanded, false, 'did expansion only once')
        didExpanded = true
        done()
        t.end()
      }
      t.ok(reserve([`l/i/g/${i}/${lig}`], ligFn),
        'ligature starts right away')
      t.notOk(reserve([`l/i/g/${i}/${expanded}`], expandedFn),
        'expansion waits for the ligature')
    })
  })
})

t.test('absolute paths and trailing slash', t => {
  let calledA1 = false
  let calledA2 = false
  const a1 = done => {
    t.equal(calledA1, false, 'called a1 only once')
    t.equal(calledA2, false, 'called a1 before 2')
    calledA1 = true
    setTimeout(done)
  }
  const a2 = done => {
    t.equal(calledA1, true, 'called a1 before 2')
    t.equal(calledA2, false, 'called a2 only once')
    calledA2 = true
    done()
    if (calledR2) {
      t.end()
    }
  }
  let calledR1 = false
  let calledR2 = false
  const r1 = done => {
    t.equal(calledR1, false, 'called r1 only once')
    t.equal(calledR2, false, 'called r1 before 2')
    calledR1 = true
    setTimeout(done)
  }
  const r2 = done => {
    t.equal(calledR1, true, 'called r1 before 2')
    t.equal(calledR2, false, 'called r1 only once')
    calledR2 = true
    done()
    if (calledA2) {
      t.end()
    }
  }
  t.ok(reserve(['/p/a/t/h'], a1))
  t.notOk(reserve(['/p/a/t/h/'], a2))
  t.ok(reserve(['p/a/t/h'], r1))
  t.notOk(reserve(['p/a/t/h/'], r2))
})

t.test('on windows, everything collides with everything', t => {
  const reserve = winReserve
  let called1 = false
  let called2 = false
  const f1 = done => {
    t.equal(called1, false, 'only call 1 once')
    t.equal(called2, false, 'call 1 before 2')
    called1 = true
    setTimeout(done)
  }
  const f2 = done => {
    t.equal(called1, true, 'call 1 before 2')
    t.equal(called2, false, 'only call 2 once')
    called2 = true
    done()
    t.end()
  }
  t.equal(reserve(['some/path'], f1), true)
  t.equal(reserve(['other/path'], f2), false)
})

t.test('the root waits for a task below it, and the reverse', t => {
  const { reserve } = posixReservations()
  const log = []
  const task = name => done => {
    log.push(`${name} start`)
    setTimeout(() => {
      log.push(`${name} end`)
      done()
      if (log.length === 6) {
        t.strictSame(log, [
          'below start',
          'below end',
          'root start',
          'root end',
          'after start',
          'after end',
        ])
        t.end()
      }
    })
  }
  t.ok(reserve(['/a/b'], task('below')), 'below starts right away')
  t.notOk(reserve(['/'], task('root')), 'root waits for below')
  t.notOk(reserve(['/c'], task('after')), 'after waits for root')
})

// A path uses memory for its own parts, and not for each of its
// parent paths. GHSA-7c32-79xj-j3jp.
t.test('long paths with many parts use little memory', t => {
  const { reserve } = posixReservations()
  const path = i =>
    Array.from({ length: 1024 }, () => `${i}`.padEnd(31, 'b')).join('/')
  const pending = []
  const started = []
  const before = process.memoryUsage().heapUsed
  for (let i = 0; i < 16; i++) {
    started.push(reserve([path(i)], done => pending.push(done)))
  }
  const used = process.memoryUsage().heapUsed - before
  pending.forEach(done => done())
  t.strictSame(started, new Array(16).fill(true), 'all paths start')
  t.equal(pending.length, 16, 'all tasks ran')
  // 16 paths of 32 KiB. A string for each parent path of each one
  // would be more than 250 MiB.
  t.ok(used < 64 * 1024 * 1024, `${used} bytes`)
  t.end()
})

t.test('a path is released when its work is done', t => {
  const { reserve } = posixReservations()
  const order = []
  const first = done => {
    order.push('first')
    setTimeout(() => {
      done()
      // the nodes of a/b/c are removed, and a new task on the same
      // path, or a parent dir of it, starts right away
      t.ok(reserve(['a/b/c'], done => {
        order.push('again')
        done()
      }), 'same path starts right away')
      t.ok(reserve(['a'], done => {
        order.push('parent')
        done()
      }), 'parent dir starts right away')
      t.strictSame(order, ['first', 'second', 'again', 'parent'])
      t.end()
    })
  }
  const second = done => {
    order.push('second')
    done()
  }
  t.ok(reserve(['a/b/c', 'a/b/c/'], first), 'first starts right away')
  t.ok(reserve(['a/b/d'], second), 'sibling path starts right away')
})
