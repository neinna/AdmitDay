import * as fs from 'fs'
import * as path from 'path'

// ── Build cache ──────────────────────────────────────────────────────────────
// Production builds keep Next's default filesystem webpack cache (.next/cache).
// It used to be forced in-memory because the VPS verification host had <600MB
// free disk; it now has ~9GB, and a warm build takes ~74s there versus ~160s
// cold. The coding agent (github.com/neinna/coding-harness) keeps .next/cache
// between builds and drops it only when free disk runs low.

describe('next.config.js production build cache', () => {
  const source = fs.readFileSync(path.join(__dirname, '../next.config.js'), 'utf8')

  it('loads as a config module', () => {
    expect(require('../next.config.js')).toBeDefined()
  })

  it('does not force an in-memory webpack cache', () => {
    expect(source).not.toContain("type: 'memory'")
  })
})
