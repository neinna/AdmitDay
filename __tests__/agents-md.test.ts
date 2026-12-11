import fs from 'fs'
import path from 'path'

const agentsMd = fs.readFileSync(path.join(__dirname, '..', 'AGENTS.md'), 'utf-8')

describe('AGENTS.md', () => {
  it('has a use-what-already-exists section naming the existing stack', () => {
    expect(agentsMd).toContain('## Use What Already Exists')
    expect(agentsMd).toContain('Vercel Postgres')
  })
})
