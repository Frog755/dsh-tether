import { spawn } from 'node:child_process'

export const STATUS_ARGS = ['status', '--porcelain=v2', '-z', '--branch']
export const BRANCH_ARGS = [
  'for-each-ref', '--format=%(HEAD)%1f%(refname:strip=2)%1f%(upstream:short)', 'refs/heads/',
]

export function parseBranches(stdout) {
  let current = ''
  const branches = stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const [head, name, upstream] = line.split('\x1f')
    if (!name) throw new Error('Unexpected git branch output')
    const isCurrent = head === '*'
    if (isCurrent) current = name
    return { name, current: isCurrent, upstream: upstream || undefined }
  })
  return { current, branches }
}

// Porcelain v2 -z: paths are unquoted, and rename records contain an
// additional NUL-terminated original path. Never trim or split path text.
export function parseGitStatusPorcelain(stdout) {
  const records = stdout.split('\0')
  const result = {
    branch: '', upstream: '', ahead: 0, behind: 0, detached: false,
    staged: [], unstaged: [], untracked: [], conflicts: [],
  }
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    if (!record || record.startsWith('! ')) continue
    if (record.startsWith('# ')) {
      if (record.startsWith('# branch.head ')) {
        const head = record.slice('# branch.head '.length)
        result.detached = head === '(detached)'
        result.branch = result.detached ? '' : head
      } else if (record.startsWith('# branch.upstream ')) {
        result.upstream = record.slice('# branch.upstream '.length)
      } else if (record.startsWith('# branch.ab ')) {
        const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record)
        if (match) [result.ahead, result.behind] = [Number(match[1]), Number(match[2])]
      }
      continue
    }
    if (record.startsWith('? ')) {
      result.untracked.push({
        path: record.slice(2), status: '?', indexStatus: '?', worktreeStatus: '?', conflicted: false,
      })
      continue
    }
    const kind = record[0]
    const fields = { '1': 8, '2': 9, u: 10 }[kind]
    if (!fields) throw new Error('Unexpected git status record')
    let offset = 0
    for (let n = 0; n < fields; n++) {
      offset = record.indexOf(' ', offset) + 1
      if (!offset) throw new Error('Incomplete git status record')
    }
    const [x, y] = record.slice(2, 4)
    const entry = { path: record.slice(offset), indexStatus: x, worktreeStatus: y, conflicted: kind === 'u' }
    if (kind === '2') entry.originalPath = records[++i]
    if (!entry.path || (kind === '2' && !entry.originalPath)) throw new Error('Missing git status path')
    if (entry.conflicted) result.conflicts.push(entry)
    if (x !== '.') result.staged.push({ ...entry, status: x })
    if (y !== '.') result.unstaged.push({ ...entry, status: y })
  }
  return result
}

// Stop the producer once the preview budget is exhausted. Decode incrementally
// so multibyte paths and text survive splits across stdout buffers.
export function readGitDiff(cwd, args, signal, limit) {
  return new Promise(resolve => {
    const child = spawn('git', args, { cwd, signal, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', message = '', truncated = false
    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (truncated) return
      const room = limit - stdout.length
      stdout += chunk.slice(0, room)
      if (chunk.length > room) {
        truncated = true
        if (/[\uD800-\uDBFF]$/.test(stdout)) stdout = stdout.slice(0, -1)
        child.kill()
      }
    })
    child.stderr.setEncoding('utf8').on('data', chunk => {
      message += chunk.slice(0, 2048 - message.length)
    })
    child.on('error', error => resolve({ ok: false, message: error.message }))
    child.on('close', code => resolve({
      ok: !signal?.aborted && (code === 0 || truncated), stdout, truncated,
      message: message.trim() || 'Git diff interrupted',
    }))
  })
}
