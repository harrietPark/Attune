// Copies the secrets from apps/server/.dev.vars into a deployed Worker, without printing them.
//   npm run secrets:dev        (→ attune-dev)
//   npm run secrets:prod       (→ attune; uses apps/server/.prod.vars when it exists)
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const env = process.argv[2]
if (env !== 'dev' && env !== 'prod') { console.error('Usage: node scripts/secrets.mjs dev|prod'); process.exit(1) }
const NAMES = ['OPENAI_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'PAIRING_SECRET']
const dir = new URL('../apps/server/', import.meta.url)
const file = env === 'prod' && existsSync(new URL('.prod.vars', dir)) ? '.prod.vars' : '.dev.vars'
const vars = Object.fromEntries(
  readFileSync(new URL(file, dir), 'utf8').split('\n')
    .map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const secrets = Object.fromEntries(NAMES.filter((n) => vars[n]).map((n) => [n, vars[n]]))
const missing = NAMES.filter((n) => !vars[n])
console.log(`From ${file} → ${env}: ${Object.keys(secrets).join(', ') || 'nothing'}${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`)
if (!Object.keys(secrets).length) process.exit(1)
const child = spawn('npx', ['wrangler', 'secret', 'bulk', '--env', env], { cwd: dir, stdio: ['pipe', 'inherit', 'inherit'] })
child.stdin.end(JSON.stringify(secrets))
child.on('exit', (code) => process.exit(code ?? 1))
