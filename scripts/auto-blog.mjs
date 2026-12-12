// Publishes up to two blog posts a week, unattended. A global Claude Code SessionStart hook runs
// `node scripts/auto-blog.mjs` on every launch. If a post is due, it re-runs itself in the background
// with --run: Claude researches and writes the post, `npm test` and `npm run build` gate it, and it is
// committed and pushed to main. Everything is logged to .auto-blog/log.txt.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import matter from 'gray-matter'

const SELF = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(SELF), '..')
const BLOG = path.join(ROOT, 'content', 'blog')
const STATE = path.join(ROOT, '.auto-blog')
const LOG = path.join(STATE, 'log.txt')
// dates of posts missed during an outage; each is written later but dated on the day it was missed
const OWED = path.join(STATE, 'owed')
const owedDates = () => (fs.existsSync(OWED) && fs.readFileSync(OWED, 'utf8').match(/\d{4}-\d\d-\d\d/g)) || []
const dateOf = (data) => (data.date instanceof Date ? data.date.toISOString().slice(0, 10) : String(data.date))

const sh = { cwd: ROOT, encoding: 'utf8', windowsHide: true }
const git = (...args) => execFileSync('git', args, sh).trim()
const today = () => new Date().toLocaleDateString('en-CA') // local YYYY-MM-DD
const log = (msg) => {
  fs.mkdirSync(STATE, { recursive: true })
  fs.appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`)
}

/** Due when no post is dated today and fewer than two are dated this week (Mon–Sun). */
export function isDue(dates, today) {
  const t = new Date(`${today}T00:00:00Z`)
  const monday = new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10)
  return !dates.includes(today) && dates.filter((d) => d >= monday).length < 2
}

/** The date the next post carries: today while this week's two are due, else the oldest missed date not yet posted. */
export function nextPostDate(dates, today, owed = []) {
  if (isDue(dates, today)) return today
  return owed.filter((d) => !dates.includes(d)).sort()[0] ?? null
}

function postDates() {
  return fs
    .readdirSync(BLOG)
    .filter((f) => f.endsWith('.mdx'))
    .map((f) => matter(fs.readFileSync(path.join(BLOG, f), 'utf8')).data)
    .filter((d) => d.draft !== true)
    .map(dateOf)
}

/** The newest run outcome in the log, if it was a failure: the first line of its error. */
export function lastFailure(logText) {
  const outcome = logText.split('\n').findLast((l) => /^\d{4}-\d\d-\d\dT\S+ (published|FAILED)/.test(l))
  return outcome?.split(' FAILED: ')[1] ?? null
}

/** Starts a background run when a post is due; returns a message for the user if it did. */
function check() {
  if (!nextPostDate(postDates(), today(), owedDates())) return
  // never commit or push on top of work in progress
  if (git('branch', '--show-current') !== 'main' || git('status', '--porcelain'))
    return log('post due, waiting: repo is not on a clean main branch')
  fs.mkdirSync(STATE, { recursive: true })
  try {
    // one attempt a day, so a failing run doesn't burn usage on every launch; also stops parallel windows
    fs.writeFileSync(path.join(STATE, `attempt-${today()}`), '', { flag: 'wx' })
  } catch {
    return
  }
  spawn(process.execPath, [SELF, '--run'], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, AUTO_BLOG_CHILD: '1' },
  }).unref()
  return `Auto-blog: a post is due, writing it in the background. Log: ${LOG}`
}

function run() {
  const now = today()
  log('run started')
  git('pull', '--ff-only')
  const date = nextPostDate(postDates(), now, owedDates())
  if (!date) return log('not due after pull, stopping')
  if (git('rev-list', '--count', 'origin/main..HEAD') !== '0')
    throw new Error('main has unpushed commits; not publishing on top of them')
  log(date === now ? 'writing a post dated today' : `writing a missed post dated ${date}`)

  const prompt = fs.readFileSync(path.join(ROOT, 'scripts', 'auto-blog-prompt.md'), 'utf8').replaceAll('{{DATE}}', date)
  const tools = 'WebSearch,WebFetch,Read,Glob,Grep,Write,Edit' // no Bash: this script does all git and npm work
  const r = spawnSync('claude', ['-p', '--allowedTools', tools, '--disable-slash-commands'], {
    ...sh,
    input: prompt,
    shell: true, // claude is a .cmd shim on Windows
    timeout: 60 * 60e3,
  })
  if (r.status !== 0) throw new Error(`claude exited ${r.status}: ${r.stderr || r.stdout || r.error}`)
  log(`claude: ${r.stdout.trim().slice(-500)}`)

  const status = git('status', '--porcelain')
  const file = status.match(/^\?\? (content\/blog\/[a-z0-9-]+\.mdx)$/)?.[1]
  if (!file) throw new Error(`expected exactly one new post and no other changes, found:\n${status || '(nothing)'}`)
  const reject = (why) => {
    fs.renameSync(path.join(ROOT, file), path.join(STATE, `failed-${path.basename(file)}`))
    throw new Error(`${why}; post moved to .auto-blog/`)
  }
  const data = matter(fs.readFileSync(path.join(ROOT, file), 'utf8')).data
  if (dateOf(data) !== date) reject(`post is dated ${dateOf(data)}, expected ${date}`)
  for (const cmd of ['npm test', 'npm run build']) {
    const c = spawnSync(cmd, { ...sh, shell: true })
    if (c.status !== 0) reject(`${cmd} failed:\n${(c.stdout + c.stderr).slice(-3000)}`)
  }

  const { title } = data
  git('add', file)
  git(
    'commit',
    '-m',
    `content: add post "${title}"\n\nResearched, written and published unattended by scripts/auto-blog.mjs.\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`,
  )
  if (git('rev-list', '--count', 'origin/main..HEAD') !== '1')
    throw new Error('other commits landed on main during the run; post committed but not pushed')
  git('push', 'origin', 'main')
  log(`published ${file}`)
  if (date !== now) fs.writeFileSync(OWED, owedDates().filter((d) => d !== date).join('\n'))
}

if (path.resolve(process.argv[1] ?? '') === SELF) {
  try {
    if (process.argv.includes('--run')) run()
    else if (!process.env.AUTO_BLOG_CHILD) {
      // the background Claude run fires this hook too; only real launches check and report
      const failed = lastFailure(fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '')
      const msg = [failed && `Auto-blog's last run failed, so posts are paused: ${failed}. See ${LOG}`, check()]
      if (msg.some(Boolean)) console.log(JSON.stringify({ systemMessage: msg.filter(Boolean).join('\n') }))
    }
  } catch (e) {
    log(`FAILED: ${e.message}`)
  }
}
