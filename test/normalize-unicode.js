process.env.TESTING_TAR_FAKE_PLATFORM = 'win32'
const t = require('tap')
const normalize = require('../lib/normalize-unicode.js')
const stripSlash = require('../lib/strip-trailing-slashes.js')
const normPath = require('../lib/normalize-windows-path.js')

// café
const cafe1 = Buffer.from([0x63, 0x61, 0x66, 0xc3, 0xa9]).toString()

// cafe with a `
const cafe2 = Buffer.from([0x63, 0x61, 0x66, 0x65, 0xcc, 0x81]).toString()

t.equal(normalize(cafe1), normalize(cafe2), 'matching unicodes')
t.equal(normalize(cafe1), normalize(cafe2), 'cached')
t.equal(normalize('foo'), 'FOO', 'non-unicode string')

t.test('normalize with strip slashes', t => {
  const paths = [
    '\\a\\b\\c\\d\\',
    '﹨aaaa﹨dddd﹨',
    '＼bbb＼eee＼',
    '＼＼＼＼＼eee＼＼＼＼＼＼',
    '¼foo.txt',
    '1/4foo.txt',
  ]

  t.plan(paths.length)

  for (const path of paths) {
    t.test(JSON.stringify(path), t => {
      const a = normalize(stripSlash(normPath(path)))
      const b = stripSlash(normPath(normalize(path)))
      t.matchSnapshot(a, 'normalized')
      t.equal(a, b, 'order should not matter')
      t.end()
    })
  }
  t.end()
})

// A long path is not kept in the cache. GHSA-7c32-79xj-j3jp.
t.test('a long string', t => {
  const long1 = (cafe1 + '/').repeat(100)
  const long2 = (cafe2 + '/').repeat(100)
  t.equal(normalize(long1), normalize(long2), 'matching unicodes')
  t.equal(normalize(long1), 'CAFE\u0301/'.repeat(100), 'normalized')
  t.end()
})

t.test('a long string is normalized each time, not cached', t => {
  const { normalize: realNormalize } = String.prototype
  let calls = 0
  String.prototype.normalize = function (...args) {
    calls++
    return realNormalize.apply(this, args)
  }
  t.teardown(() => {
    String.prototype.normalize = realNormalize
  })

  const long = 'not cached/'.repeat(100)
  const long1 = normalize(long)
  const long2 = normalize(long)
  const longCalls = calls

  calls = 0
  const short = 'cached/'.repeat(10)
  const short1 = normalize(short)
  const short2 = normalize(short)
  const shortCalls = calls
  String.prototype.normalize = realNormalize

  t.equal(long1, 'NOT CACHED/'.repeat(100))
  t.equal(long2, 'NOT CACHED/'.repeat(100))
  t.equal(longCalls, 2, 'long string is not cached')
  t.equal(short1, 'CACHED/'.repeat(10))
  t.equal(short2, 'CACHED/'.repeat(10))
  t.equal(shortCalls, 1, 'short string is cached')
  t.end()
})
