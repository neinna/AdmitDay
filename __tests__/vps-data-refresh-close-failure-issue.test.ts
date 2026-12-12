import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'

// A `pr` run that gets through scrape and validation closes the open "Data
// refresh failed" issue. #764 stayed open from Nov 30 through three good runs
// because nothing ever closed it. Closing is a side effect: if it fails, the
// run logs one line and carries on.

const scriptSource = fs.readFileSync(path.join(__dirname, '../scripts/vps-data-refresh.sh'), 'utf-8')

function extractFunction(name: string): string {
  const start = scriptSource.indexOf(`${name}() {`)
  expect(start).toBeGreaterThan(-1)
  const end = scriptSource.indexOf('\n}\n', start)
  return scriptSource.slice(start, end + 2)
}

type Issue = { number: number; title: string }

interface Options {
  openIssues?: Issue[]
  refreshFails?: boolean
  dataChanged?: boolean
  issueListFails?: boolean
  issueCloseFails?: boolean
}

function run(opts: Options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-close-issue-'))
  const bin = path.join(dir, 'bin')
  const log = path.join(dir, 'gh.log')
  fs.mkdirSync(bin)
  const stub = (name: string, body: string) => {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  }
  // gh: logs every call; `issue list` applies the script's own --jq filter to
  // the open issues, as the real gh does.
  stub(
    'gh',
    `echo "$*" >> "${log}"
case "$1 $2" in
  "issue list")
    [ -n "$ISSUE_LIST_FAILS" ] && exit 1
    expr=""; prev=""
    for a in "$@"; do [ "$prev" = "--jq" ] && expr="$a"; prev="$a"; done
    printf '%s' "$OPEN_ISSUES" | jq -r "$expr"
    exit 0 ;;
  "issue close")
    [ -n "$ISSUE_CLOSE_FAILS" ] && exit 1
    exit 0 ;;
esac
exit 0`,
  )
  // `git diff --cached --quiet` exits 1 when there are staged data changes.
  stub('git', `for a in "$@"; do [ "$a" = "--quiet" ] && exit ${opts.dataChanged === false ? 0 : 1}; done; exit 0`)
  stub('npm', `[ "$1" = "run" ] && exit ${opts.refreshFails ? 1 : 0}; exit 0`)
  stub('python3', 'exit 0')

  const fns = [
    'require_env',
    'require_gh_token',
    'prepare_checkout',
    'install_dependencies',
    'report_refresh_failure',
    'close_refresh_failure_issue',
    'build_refresh_pr_body',
    'open_refresh_pr_number',
    'open_refresh_pr',
  ]
    .map(extractFunction)
    .join('\n')
  const script = `set -euo pipefail
APP_DIR="${dir}"
BRANCH=data/weekly-refresh
REPO=neinna/AdmitDay
${fns}
open_refresh_pr`
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    GH_TOKEN: 't',
    OPENAI_API_KEY: 'k',
    OPEN_ISSUES: JSON.stringify(opts.openIssues ?? []),
  }
  if (opts.issueListFails) env.ISSUE_LIST_FAILS = '1'
  if (opts.issueCloseFails) env.ISSUE_CLOSE_FAILS = '1'
  const result = spawnSync('bash', ['-c', script], { env, encoding: 'utf-8' })
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').split('\n').filter(Boolean) : []
  return { result, calls }
}

const closes = (calls: string[]) => calls.filter((c) => c.startsWith('issue close'))

describe('vps-data-refresh.sh closes "Data refresh failed" after a good run', () => {
  it('closes the open failure issue with a timestamped comment, then opens the data PR', () => {
    const { result, calls } = run({ openIssues: [{ number: 764, title: 'Data refresh failed' }] })
    expect(result.status).toBe(0)
    expect(closes(calls)).toHaveLength(1)
    expect(closes(calls)[0]).toMatch(
      /^issue close 764 --repo neinna\/AdmitDay --comment Refresh succeeded at \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ; closing\.$/,
    )
    const closeIdx = calls.findIndex((c) => c.startsWith('issue close'))
    const prIdx = calls.findIndex((c) => c.startsWith('pr create'))
    expect(prIdx).toBeGreaterThan(closeIdx)
  })

  it('closes it even when the scrape produced no data change', () => {
    const { result, calls } = run({
      openIssues: [{ number: 764, title: 'Data refresh failed' }],
      dataChanged: false,
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('No tracked data changes to commit.')
    expect(closes(calls)).toHaveLength(1)
    expect(closes(calls)[0]).toContain('issue close 764 ')
  })

  it('closes nothing when no failure issue is open', () => {
    const { result, calls } = run({ openIssues: [] })
    expect(result.status).toBe(0)
    expect(closes(calls)).toHaveLength(0)
    expect(calls.some((c) => c.startsWith('pr create'))).toBe(true)
  })

  it('leaves an issue whose title only contains the words open', () => {
    const { result, calls } = run({
      openIssues: [
        { number: 800, title: 'Data refresh failed to merge: investigate' },
        { number: 764, title: 'Data refresh failed' },
      ],
    })
    expect(result.status).toBe(0)
    expect(closes(calls)).toHaveLength(1)
    expect(closes(calls)[0]).toContain('issue close 764 ')
  })

  it('does not close the issue when the scrape fails; it comments on it and exits 1', () => {
    const { result, calls } = run({
      openIssues: [{ number: 764, title: 'Data refresh failed' }],
      refreshFails: true,
    })
    expect(result.status).toBe(1)
    expect(closes(calls)).toHaveLength(0)
    expect(calls.some((c) => c.startsWith('issue comment 764 '))).toBe(true)
  })

  it('logs one line and still opens the data PR when closing fails', () => {
    const { result, calls } = run({
      openIssues: [{ number: 764, title: 'Data refresh failed' }],
      issueCloseFails: true,
    })
    expect(result.status).toBe(0)
    expect(result.stderr).toContain('Could not close the open "Data refresh failed" issue; continuing.')
    expect(calls.some((c) => c.startsWith('pr create'))).toBe(true)
  })

  it('logs one line and still opens the data PR when listing issues fails', () => {
    const { result, calls } = run({ issueListFails: true })
    expect(result.status).toBe(0)
    expect(result.stderr).toContain('Could not close the open "Data refresh failed" issue; continuing.')
    expect(closes(calls)).toHaveLength(0)
    expect(calls.some((c) => c.startsWith('pr create'))).toBe(true)
  })
})
