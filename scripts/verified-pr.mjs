import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const isSha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)

// Only trust GitHub's records in the base repository. In particular, fork runs
// can have an empty pull_requests array, and their head_sha is not the checkout.
export function verifiedRun({ repo, sha, before, tree }, api) {
  if (![sha, before, tree].every(isSha)) return
  const prs = api(`commits/${sha}/pulls`).filter(pr =>
    pr.merged_at && pr.merge_commit_sha === sha && pr.base.repo.full_name === repo &&
    pr.base.ref === 'main' && pr.base.sha === before && isSha(pr.head.sha))
  if (prs.length !== 1) return
  const [pr] = prs

  // Do not filter on success: a pending or failed newer run invalidates an older pass.
  const runs = api(`actions/workflows/verify.yml/runs?event=pull_request&head_sha=${pr.head.sha}&per_page=1`)
  const run = runs.workflow_runs[0]
  if (!run || run.repository.full_name !== repo || run.path !== '.github/workflows/verify.yml' ||
      run.event !== 'pull_request' || run.head_sha !== pr.head.sha ||
      run.status !== 'completed' || run.conclusion !== 'success' ||
      !Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.run_attempt)) return

  const { jobs } = api(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`)
  const gate = jobs.find(job => job.name === 'verify-complete' && job.conclusion === 'success')
  const prefix = `Verify PR #${pr.number} at `
  const step = gate?.steps.find(step => step.conclusion === 'success' && step.name.startsWith(prefix))
  const tested = step?.name.slice(prefix.length)
  if (!isSha(tested)) return

  // Squash, rebase and merge commits can all have different IDs for the same tree.
  const merge = api(`git/commits/${tested}`)
  if (merge.sha !== tested || merge.parents.length !== 2 || merge.parents[0].sha !== before ||
      merge.parents[1].sha !== pr.head.sha || merge.tree.sha !== tree) return
  return run.id
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, BEFORE: before } = process.env
  let id
  try {
    const tree = execFileSync('git', ['rev-parse', `${sha}^{tree}`], { encoding: 'utf8' }).trim()
    id = verifiedRun({ repo, sha, before, tree }, path => JSON.parse(execFileSync(
      'gh', ['api', `repos/${repo}/${path}`], { encoding: 'utf8', timeout: 15_000 },
    )))
  } catch {
    console.warn('::warning::Could not confirm PR verification. Running all checks.')
  }
  if (id) {
    console.log(`Verified tree matches PR run ${id}.`)
    appendFileSync(process.env.GITHUB_OUTPUT, `run_id=${id}\n`)
  } else {
    console.log('No matching verified PR. Running all checks.')
  }
}
