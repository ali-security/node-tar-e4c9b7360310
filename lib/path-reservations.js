// A path exclusive reservation system
// reserve([list, of, paths], fn)
// When the fn is first in line for all its paths, it
// is called with a cb that clears the reservation.
//
// Used by async unpack to avoid clobbering paths in use,
// while still allowing maximal safe parallelization.

const assert = require('assert')
const normalize = require('./normalize-unicode.js')
const stripSlashes = require('./strip-trailing-slashes.js')
const { join } = require('path')

const platform = process.env.TESTING_TAR_FAKE_PLATFORM || process.platform
const isWindows = platform === 'win32'

module.exports = () => {
  // One part of a path. `queue` has the tasks that wait for the path,
  // in order: [function or Set]
  // A Set object means a directory reservation
  // A fn is a direct reservation on that path
  // So a path uses memory for its own parts only, and not for each
  // of its parent paths.
  // node => {queue:[...], name, up:node, kids:Map(name => node)}
  const root = { queue: [], name: '' }

  // fn => {paths:Set(node), dirs:Set(node)}
  const reservations = new Map()

  // functions currently running
  const running = new Set()

  // return the queues for each path the function cares about
  // fn => {paths, dirs}
  const getQueues = fn => {
    const res = reservations.get(fn)
    /* istanbul ignore if - unpossible */
    if (!res) {
      throw new Error('function does not have any path reservations')
    }
    return {
      paths: [...res.paths].map(node => node.queue),
      dirs: [...res.dirs].map(node => node.queue),
    }
  }

  // check if fn is first in line for all its paths, and is
  // included in the first set for all its dir queues
  const check = fn => {
    const { paths, dirs } = getQueues(fn)
    return paths.every(q => q[0] === fn) &&
      dirs.every(q => q[0] instanceof Set && q[0].has(fn))
  }

  // run the function if it's first in line and not already running
  const run = fn => {
    if (running.has(fn) || !check(fn)) {
      return false
    }
    running.add(fn)
    fn(() => clear(fn))
    return true
  }

  const clear = fn => {
    if (!running.has(fn)) {
      return false
    }

    const { paths, dirs } = reservations.get(fn)
    const next = new Set()

    paths.forEach(({ queue: q }) => {
      assert.equal(q[0], fn)
      q.shift()
      if (typeof q[0] === 'function') {
        next.add(q[0])
      } else if (q[0]) {
        q[0].forEach(fn => next.add(fn))
      }
    })

    dirs.forEach(({ queue: q }) => {
      assert(q[0] instanceof Set)
      if (q[0].size > 1) {
        q[0].delete(fn)
      } else {
        q.shift()

        // must be a function or else the Set would've been reused
        if (q.length) {
          next.add(q[0])
        }
      }
    })

    // Remove each node that no task uses. Each dir of the task
    // is above one of its paths.
    paths.forEach(node => {
      while (node.up && !node.queue.length &&
          !(node.kids && node.kids.size)) {
        node.up.kids.delete(node.name)
        node = node.up
      }
    })
    running.delete(fn)
    reservations.delete(fn)

    next.forEach(fn => run(fn))
    return true
  }

  const reserve = (paths, fn) => {
    // collide on matches across case and unicode normalization
    // On windows, thanks to the magic of 8.3 shortnames, it is fundamentally
    // impossible to determine whether two paths refer to the same thing on
    // disk, without asking the kernel for a shortname.
    // So, we just pretend that every path matches every other path here,
    // effectively removing all parallelization on windows.
    const names = isWindows ? ['win32 parallelization disabled'] : paths
    // The node of each path, and of each of its parent dirs.
    // '/a/b/c' gives the path node 'c', and the dirs '/', '/a', '/a/b'.
    const pathNodes = new Set()
    const dirs = new Set()
    for (const name of names) {
      // don't need normPath, because we skip this entirely for windows
      const path = isWindows ? name : stripSlashes(join(normalize(name)))
      let node = root
      for (const part of path.split('/')) {
        if (node !== root) {
          dirs.add(node)
        }
        if (!node.kids) {
          node.kids = new Map()
        }
        let kid = node.kids.get(part)
        if (!kid) {
          kid = { queue: [], name: part, up: node }
          node.kids.set(part, kid)
        }
        node = kid
      }
      pathNodes.add(node)
    }
    // A direct reservation on a path is exclusive, so it also covers
    // the use of that path as a parent directory of another path.
    for (const p of pathNodes) {
      dirs.delete(p)
    }
    reservations.set(fn, { dirs, paths: pathNodes })
    pathNodes.forEach(({ queue: q }) => q.push(fn))
    dirs.forEach(({ queue: q }) => {
      if (q[q.length - 1] instanceof Set) {
        q[q.length - 1].add(fn)
      } else {
        q.push(new Set([fn]))
      }
    })

    return run(fn)
  }

  return { check, reserve }
}
