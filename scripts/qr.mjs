// Shows a QR for the Even app's Scan QR (Developer Mode) pointing at this laptop's LAN address.
import { networkInterfaces } from 'node:os'
import { spawnSync } from 'node:child_process'

const port = process.argv[2] ?? '5173'
const ip = Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address
if (!ip) { console.error('No LAN IPv4 address found. Connect to Wi-Fi (or the phone hotspot) first.'); process.exit(1) }
const url = `http://${ip}:${port}`
console.log(`Glasses app URL: ${url}\nScan this in the Even Realities app → Even Hub → developer section → Scan QR.`)
spawnSync('npx', ['evenhub', 'qr', '--url', url], { stdio: 'inherit' })
