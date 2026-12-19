const t = require('tap')
const { resolve, parse } = require('path')
const {
  lstatSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} = require('fs')

const x = require('../lib/extract.js')
const Header = require('../lib/header.js')
const Pax = require('../lib/pax.js')
const normPath = require('../lib/normalize-windows-path.js')

const targetSym = '/some/absolute/path'
const absoluteWithDotDot = '/../a/target'

const dir = t.testdir({
  'secret.txt': 'ORIGINAL DATA',
  out: {},
})

const out = resolve(dir, 'out')
const tarFile = resolve(dir, 'exploit.tar')
const secretLinkpath = resolve(dir, 'secret.txt')

const header = h => {
  const block = Buffer.alloc(512)
  new Header(h).encode(block, 0)
  return block
}

const getExploitTar = () => Buffer.concat([
  // the absolute linkpath goes in a pax header as well, so that it is not
  // truncated to 100 bytes when the test dir is deeply nested
  new Pax({ path: 'exploit_hard', linkpath: secretLinkpath }, false).encode(),
  header({
    path: 'exploit_hard',
    type: 'Link',
    size: 0,
    linkpath: 'placeholder',
  }),
  header({
    path: 'sub/',
    type: 'Directory',
    mode: 0o755,
    size: 0,
  }),
  header({
    path: 'sub/exploit_sub',
    type: 'Link',
    size: 0,
    linkpath: '../secret.txt',
  }),
  header({
    path: 'exploit_sym',
    type: 'SymbolicLink',
    size: 0,
    linkpath: targetSym,
  }),
  header({
    path: 'secret.txt',
    type: 'SymbolicLink',
    linkpath: '../secret.txt',
  }),
  header({
    path: 'a/',
    type: 'Directory',
    mode: 0o755,
  }),
  header({
    path: 'a/link',
    type: 'SymbolicLink',
    linkpath: absoluteWithDotDot,
  }),
  header({
    path: 'a/winrootdotslink',
    type: 'SymbolicLink',
    linkpath: 'c:..\\foo\\bar',
  }),
  header({
    path: 'a/winrootdotsescapelink',
    type: 'SymbolicLink',
    linkpath: 'c:..\\..\\..\\..\\foo\\bar',
  }),
  Buffer.alloc(1024),
])

writeFileSync(tarFile, getExploitTar())

const WARNINGS = []
t.before(() => x({
  cwd: out,
  file: tarFile,
  onwarn: (code, message) => WARNINGS.push([code, message]),
}))

// Only the messages from the linkpath sanitizer, which are emitted in
// archive order.  The link() failure of the stripped hard link target is
// reported asynchronously, and its text differs per platform.
const sanitized = warnings => warnings.filter(([, message]) =>
  /^(linkpath |stripping .* from absolute linkpath$)/.test(message))

t.test('warnings', async t => {
  // the hard link target is the absolute path of the secret file, whose
  // root is '/' on posix, and a drive like 'C:/' on windows
  const secretRoot = normPath(parse(secretLinkpath).root)
  t.strictSame(sanitized(WARNINGS), [
    ['TAR_ENTRY_INFO', `stripping ${secretRoot} from absolute linkpath`],
    ['TAR_ENTRY_ERROR', "linkpath contains '..'"],
    ['TAR_ENTRY_INFO', 'stripping / from absolute linkpath'],
    ['TAR_ENTRY_ERROR', 'linkpath escapes extraction directory'],
    ['TAR_ENTRY_INFO', 'stripping / from absolute linkpath'],
    ['TAR_ENTRY_INFO', 'stripping c: from absolute linkpath'],
    ['TAR_ENTRY_ERROR', 'linkpath escapes extraction directory'],
  ])
})

t.test('writefile exploits fail', async t => {
  writeFileSync(resolve(out, 'exploit_hard'), 'OVERWRITTEN')
  t.equal(readFileSync(resolve(dir, 'secret.txt'), 'utf8'), 'ORIGINAL DATA')

  writeFileSync(resolve(out, 'sub/exploit_sub'), 'OVERWRITTEN SUB')
  t.equal(readFileSync(resolve(dir, 'secret.txt'), 'utf8'), 'ORIGINAL DATA')
})

t.test('symlink escapes are sanitized', async t => {
  t.not(readlinkSync(resolve(out, 'exploit_sym')), targetSym)
  t.throws(() => lstatSync(resolve(out, 'secret.txt')), {
    code: 'ENOENT',
  })
})

t.test('absolute symlink with .. has prefix stripped', async t => {
  t.equal(
    normPath(readlinkSync(resolve(out, 'a/link'))),
    '../a/target',
    'symlink target should be normalized'
  )

  t.equal(
    readlinkSync(resolve(out, 'a/winrootdotslink')),
    '..\\foo\\bar',
    'symlink target should be normalized'
  )
  t.throws(
    () => lstatSync(resolve(out, 'a/winrootdotsescapelink')),
    'escaping symlink is not created'
  )
})
