import { describe, expect, it, vi } from 'vitest'
import { verifiedRun } from '../../scripts/verified-pr.mjs'

const push = { repo: 'owner/repo', sha: '1'.repeat(40), before: '2'.repeat(40), tree: '3'.repeat(40) }
const head = '4'.repeat(40)
const tested = '5'.repeat(40)

function fixture() {
  const pr = {
    number: 17, merged_at: '2026-01-01T00:00:00Z', merge_commit_sha: push.sha,
    base: { repo: { full_name: push.repo }, ref: 'main', sha: push.before }, head: { sha: head },
  }
  const run = {
    id: 42, run_attempt: 2, repository: { full_name: push.repo }, path: '.github/workflows/verify.yml',
    event: 'pull_request', head_sha: head, status: 'completed', conclusion: 'success', pull_requests: [],
  }
  const step = { name: `Verify PR #17 at ${tested}`, conclusion: 'success' }
  const gate = { name: 'verify-complete', conclusion: 'success', steps: [step] }
  const merge = { sha: tested, parents: [{ sha: push.before }, { sha: head }], tree: { sha: push.tree } }
  const prs = [pr]
  const runs = [run]
  const responses = new Map<string, unknown>([
    [`commits/${push.sha}/pulls`, prs],
    [`actions/workflows/verify.yml/runs?event=pull_request&head_sha=${head}&per_page=1`, { workflow_runs: runs }],
    ['actions/runs/42/attempts/2/jobs?per_page=100', { jobs: [gate] }],
    [`git/commits/${tested}`, merge],
  ])
  const api = vi.fn((path: string) => responses.get(path))
  return { pr, prs, run, runs, step, gate, merge, api }
}

describe('main Verify reuse', () => {
  it('matches the tested merge tree even for a fork or a rewritten commit ID', () => {
    const { api } = fixture()
    expect(verifiedRun(push, api)).toBe(42)
    expect(api).toHaveBeenLastCalledWith(`git/commits/${tested}`)
  })

  it('does not look for a run after a direct push or an ambiguous merge', () => {
    const { prs, pr, api } = fixture()
    prs.length = 0
    expect(verifiedRun(push, api)).toBeUndefined()
    prs.push(pr, { ...pr, number: 18 })
    expect(verifiedRun(push, api)).toBeUndefined()
    expect(api).toHaveBeenCalledTimes(2)
  })

  it('never falls back to an older success after a failed rerun', () => {
    const { run, runs, api } = fixture()
    runs.unshift({ ...run, id: 43, conclusion: 'failure' })
    expect(verifiedRun(push, api)).toBeUndefined()
  })

  const cases: [string, (data: ReturnType<typeof fixture>) => void][] = [
    ['other base', ({ pr }) => { pr.base.ref = 'dev' }],
    ['other merge', ({ pr }) => { pr.merge_commit_sha = head }],
    ['missing run', ({ runs }) => { runs.length = 0 }],
    ['other repository', ({ run }) => { run.repository.full_name = 'fork/repo' }],
    ['other workflow', ({ run }) => { run.path = '.github/workflows/other.yml' }],
    ['manual run', ({ run }) => { run.event = 'workflow_dispatch' }],
    ['other head', ({ run }) => { run.head_sha = push.sha }],
    ['pending run', ({ run }) => { run.status = 'in_progress' }],
    ['skipped gate', ({ gate }) => { gate.conclusion = 'skipped' }],
    ['old workflow', ({ gate }) => { gate.steps = [] }],
    ['other PR', ({ step }) => { step.name = `Verify PR #18 at ${tested}` }],
    ['skipped step', ({ step }) => { step.conclusion = 'skipped' }],
    ['other base commit', ({ merge }) => { merge.parents[0].sha = push.sha }],
    ['other tested head', ({ merge }) => { merge.parents[1].sha = push.sha }],
    ['different files', ({ merge }) => { merge.tree.sha = head }],
  ]
  it.each(cases)('requires full checks for %s', (_, change) => {
    const data = fixture()
    change(data)
    expect(verifiedRun(push, data.api)).toBeUndefined()
  })
})
