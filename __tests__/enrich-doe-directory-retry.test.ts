import { execFileSync } from 'child_process'
import path from 'path'

// NYC Open Data fetches retry a 5xx or a dropped connection with backoff, so a
// single 503 from data.cityofnewyork.us (Nov 9, 12 and 30 refreshes) no longer
// fails the run. A 4xx still fails at once, and the last failure is raised.
// requests.get and time.sleep are stubbed: no network, no real waiting.

const REPO_ROOT = path.join(__dirname, '..')

const PY = `
import json, sys, types
try:
    import openpyxl  # noqa: F401
except ImportError:
    sys.modules["openpyxl"] = types.ModuleType("openpyxl")
import requests
import scripts.enrich_doe_directory as enrich

ROWS = [
    {"dbn": "13K430", "metric_variable_name": "attendance_hs_all", "metric_value": "0.91"},
]

def response(status, body=None):
    r = requests.Response()
    r.status_code = status
    r.url = enrich.SQR_URL
    r._content = json.dumps(body if body is not None else []).encode()
    return r

def scenario(outcomes, fetch=None):
    calls, sleeps = [], []
    queue = list(outcomes)
    def fake_get(url, **kwargs):
        calls.append(url)
        nxt = queue.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt
    enrich.requests.get = fake_get
    enrich.time.sleep = lambda s: sleeps.append(s)
    try:
        rows = (fetch or enrich.fetch_sqr_rows)()
        return {"ok": True, "rows": rows, "calls": len(calls), "sleeps": sleeps}
    except Exception as exc:
        status = getattr(getattr(exc, "response", None), "status_code", None)
        return {"ok": False, "error": type(exc).__name__, "status": status, "calls": len(calls), "sleeps": sleeps}

out = {
    "one_503": scenario([response(503), response(200, ROWS)]),
    "always_503": scenario([response(503)] * 10),
    "not_found": scenario([response(404), response(200, ROWS)]),
    "forbidden": scenario([response(403), response(200, ROWS)]),
    "connection_then_ok": scenario([requests.ConnectionError("reset"), requests.Timeout("slow"), response(200, ROWS)]),
    "always_connection": scenario([requests.ConnectionError("reset")] * 10),
    "workbook_one_502": scenario([response(502), response(200, "xlsx")], lambda: enrich.download_directory_workbook().decode()),
}
print("RESULT:" + json.dumps(out))
`

type Outcome = {
  ok: boolean
  rows?: Record<string, Record<string, string>> | string
  error?: string
  status?: number | null
  calls: number
  sleeps: number[]
}

describe('enrich_doe_directory.fetch_sqr_rows retries transient Open Data errors', () => {
  const stdout = execFileSync('python3', ['-c', PY], { cwd: REPO_ROOT, encoding: 'utf-8' })
  const line = stdout.split('\n').find((l) => l.startsWith('RESULT:')) as string
  const out = JSON.parse(line.slice('RESULT:'.length)) as Record<string, Outcome>

  it('recovers from a single 503 and returns the rows', () => {
    expect(out.one_503.ok).toBe(true)
    expect(out.one_503.rows).toEqual({ '13K430': { attendance_hs_all: '0.91' } })
    expect(out.one_503.calls).toBe(2)
    expect(out.one_503.sleeps).toHaveLength(1)
  })

  it('raises the 503 after 3-4 attempts with growing waits of a few seconds to a minute', () => {
    const r = out.always_503
    expect(r.ok).toBe(false)
    expect(r.error).toBe('HTTPError')
    expect(r.status).toBe(503)
    expect(r.calls).toBeGreaterThanOrEqual(3)
    expect(r.calls).toBeLessThanOrEqual(4)
    expect(r.sleeps).toHaveLength(r.calls - 1)
    for (const s of r.sleeps) {
      expect(s).toBeGreaterThanOrEqual(1)
      expect(s).toBeLessThanOrEqual(60)
    }
    for (let i = 1; i < r.sleeps.length; i++) expect(r.sleeps[i]).toBeGreaterThan(r.sleeps[i - 1])
  })

  it('fails a 404 at once, without retrying', () => {
    expect(out.not_found).toMatchObject({ ok: false, error: 'HTTPError', status: 404, calls: 1, sleeps: [] })
  })

  it('fails a 403 at once, without retrying', () => {
    expect(out.forbidden).toMatchObject({ ok: false, error: 'HTTPError', status: 403, calls: 1, sleeps: [] })
  })

  it('retries a dropped connection and a timeout', () => {
    expect(out.connection_then_ok.ok).toBe(true)
    expect(out.connection_then_ok.calls).toBe(3)
    expect(out.connection_then_ok.sleeps).toHaveLength(2)
  })

  it('raises the connection error after the last attempt', () => {
    const r = out.always_connection
    expect(r.ok).toBe(false)
    expect(r.error).toBe('ConnectionError')
    expect(r.calls).toBeGreaterThanOrEqual(3)
    expect(r.calls).toBeLessThanOrEqual(4)
  })

  it('retries the InfoHub workbook downloads the same way', () => {
    expect(out.workbook_one_502).toMatchObject({ ok: true, rows: '"xlsx"', calls: 2 })
  })
})
