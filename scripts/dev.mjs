// Starts the server (wrangler dev :8787), the glasses app (:5173) and the Mini App dev view (:5174).
import { spawn } from 'node:child_process'

const apps = [
  ['server ', '@attune/server', '\x1b[36m'],
  ['glasses', '@attune/glasses', '\x1b[32m'],
  ['miniapp', '@attune/miniapp', '\x1b[35m'],
]
const children = apps.map(([label, ws, color]) => {
  const child = spawn('npm', ['run', 'dev', '-w', ws], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FORCE_COLOR: '1' } })
  const prefix = `${color}[${label}]\x1b[0m `
  const pipe = (stream, out) => {
    let rest = ''
    stream.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) out.write(prefix + line + '\n')
    })
  }
  pipe(child.stdout, process.stdout)
  pipe(child.stderr, process.stderr)
  child.on('exit', (code) => process.stdout.write(`${prefix}exited (${code})\n`))
  return child
})
const stop = () => { for (const c of children) c.kill('SIGINT'); setTimeout(() => process.exit(0), 500) }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
