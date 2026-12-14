import { execFile } from 'node:child_process'

/** Lists WSL listeners left behind by dev commands, and cancels one process. */
export const inject = ['webServer', 'jobs', 'agents']

const SKIP_PORTS = new Set([22, 53, 631, 6379])
const SKIP_NAMES = new Set(['sshd', 'systemd', 'systemd-resolve', 'redis-server', 'docker-proxy'])

const SCAN = `
import json, os, re, subprocess
skip_ports = {22, 53, 631, 6379}
skip_names = {"sshd", "systemd", "systemd-resolve", "redis-server", "docker-proxy"}
try:
    text = subprocess.check_output(["ss", "-lntpH"], text=True, stderr=subprocess.DEVNULL)
except Exception as error:
    print(json.dumps({"error": str(error)}))
    raise SystemExit
grouped = {}
for line in text.splitlines():
    match = re.search(r':(\\d+)\\s+\\S+\\s+users:\\(\\("([^"]+)",pid=(\\d+)', line)
    if not match:
        continue
    port, name, pid = int(match.group(1)), match.group(2), int(match.group(3))
    if port in skip_ports or name in skip_names or pid <= 1:
        continue
    row = grouped.setdefault(pid, {"pid": pid, "process": name, "ports": []})
    if port not in row["ports"]:
        row["ports"].append(port)
rows = []
for row in grouped.values():
    cmdline = ""
    try:
        raw = open(f"/proc/{row['pid']}/cmdline", "rb").read().replace(bytes([0]), b" ").decode("utf-8", "replace").strip()
        cmdline = raw
    except OSError:
        cmdline = row["process"]
    project = re.search(r"/WSLProject/[^/]+/([^/\\s]+)", cmdline)
    jar = re.search(r"([^/\\s]+?)(?:-\\d[\\w.-]*)?\\.jar\\b", cmdline)
    row["command"] = cmdline[:240]
    row["name"] = project.group(1) if project else (jar.group(1) if jar else row["process"])
    row["ports"].sort()
    rows.append(row)
rows.sort(key=lambda item: (item["name"], item["ports"]))
print(json.dumps({"services": rows}))
`

const DEV_PROCESS = /^(node|java|javaw|python|pythonw|py|dotnet|php|ruby|bun|deno|go|uvicorn)$/i
const SKIP_WINDOWS = /^(system|idle|svchost|lsass|wininit|services|spoolsv|csrss|smss|dwm|explorer|searchhost|msedge|chrome|firefox|onedrive|idea64|cef_server|gameviewerserver)$/i

let cache = { at: 0, groups: { wsl: [], windows: [] } }
let allowed = new Map()

function run(file, args, encoding = 'utf8') {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 8000, windowsHide: true, maxBuffer: 2_000_000, encoding }, (error, stdout) => {
      if (error && !stdout) reject(error)
      else resolve(stdout)
    })
  })
}

async function distros() {
  try {
    const stdout = await run('wsl.exe', ['-l', '-q'], 'buffer')
    return String(stdout.toString('utf16le'))
      .replace(/\u0000/g, '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line && !/docker-desktop/i.test(line))
  } catch {
    return ['Ubuntu-26.04']
  }
}

function jobLabels(ctx) {
  const labels = new Map()
  const consider = job => {
    if (!job || (job.status !== 'running' && job.status !== 'stopping')) return
    const text = outputText(ctx, job)
    for (const port of portsFrom(text)) labels.set(port, job.label || job.id)
  }
  try {
    for (const job of ctx.jobs.list()) consider(job)
  } catch { /* unowned jobs are optional */ }
  try {
    for (const agent of ctx.agents.list()) {
      for (const job of ctx.jobs.list(agent.id)) consider(job)
    }
  } catch { /* a missing registry must not hide listeners */ }
  return labels
}

function outputText(ctx, job) {
  try {
    const read = ctx.jobs.readAt(job.id, 0, job.owner)
    return (read.chunks || []).map(chunk => chunk.text || '').join('')
  } catch {
    return ''
  }
}

function portsFrom(text) {
  const found = []
  const pattern = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\*|::)[:\s]+(\d{2,5})\b/gi
  let match = pattern.exec(text)
  while (match) {
    const value = Number(match[1])
    if (value >= 1 && value <= 65535 && !found.includes(value)) found.push(value)
    match = pattern.exec(text)
  }
  return found
}

function windowsName(name, command) {
  const jar = String(command).match(/([^\\/\s]+?)(?:-\d[\w.-]*)?\.jar\b/i)
  const project = String(command).match(/[\\/](?:WSLProject|Projects|source|src)[\\/][^\\/\s]+[\\/]([^\\/\s]+)/i)
  return project?.[1] || jar?.[1] || name
}

async function scanWindows(labels) {
  const stdout = await run('netstat.exe', ['-ano', '-p', 'tcp'])
  const portsByPid = new Map()
  for (const line of String(stdout).split(/\r?\n/)) {
    if (!/LISTENING/i.test(line)) continue
    const match = line.trim().match(/:(\d+)\s+\S+\s+LISTENING\s+(\d+)$/i)
    if (!match) continue
    const port = Number(match[1])
    const pid = Number(match[2])
    if (!port || pid <= 4 || pid === process.pid) continue
    const ports = portsByPid.get(pid) || []
    if (!ports.includes(port)) ports.push(port)
    portsByPid.set(pid, ports)
  }
  if (portsByPid.size === 0) return []
  const ids = [...portsByPid.keys()].join(',')
  const listed = await run('powershell.exe', [
    '-NoProfile',
    '-Command',
    `$ids = @(${ids}); Get-CimInstance Win32_Process | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object { $_.ProcessId.ToString() + [char]31 + $_.Name + [char]31 + $_.CommandLine }`,
  ])
  const services = []
  for (const line of String(listed).split(/\r?\n/)) {
    const [pidText, name, ...commandParts] = line.split('\u001f')
    const pid = Number(pidText)
    if (!pid || !portsByPid.has(pid) || SKIP_WINDOWS.test(name || '')) continue
    const command = commandParts.join('\t').trim()
    const dev = DEV_PROCESS.test(String(name).replace(/\.exe$/i, '')) || /\b(node|java|python|pnpm|npm|yarn|vite|uvicorn|dotnet)\b|\.jar\b/i.test(command)
    if (!dev) continue
    const ports = portsByPid.get(pid).sort((a, b) => a - b)
    const named = ports.map(port => labels.get(port)).find(Boolean)
    services.push({
      id: `windows:${pid}`,
      platform: 'windows',
      pid,
      name: named || windowsName(name, command),
      ports,
      command: command.slice(0, 240) || name,
    })
  }
  services.sort((a, b) => a.name.localeCompare(b.name))
  return services
}

async function scan(ctx) {
  const now = Date.now()
  if (now - cache.at < 1500) return cache.groups
  const labels = jobLabels(ctx)
  const wsl = []
  for (const distro of await distros()) {
    try {
      const stdout = await run('wsl.exe', ['-d', distro, '-e', 'python3', '-c', SCAN])
      const parsed = JSON.parse(String(stdout).trim() || '{}')
      for (const service of parsed.services || []) {
        const named = service.ports.map(port => labels.get(port)).find(Boolean)
        wsl.push({
          id: `wsl:${distro}:${service.pid}`,
          platform: 'wsl',
          distro,
          pid: service.pid,
          name: named || service.name,
          ports: service.ports,
          command: service.command,
        })
      }
    } catch (error) {
      wsl.push({
        id: `wsl:${distro}:error`,
        platform: 'wsl',
        distro,
        pid: 0,
        name: distro,
        ports: [],
        command: error instanceof Error ? error.message : String(error),
        error: true,
      })
    }
  }
  let windows = []
  let windowsError = ''
  try {
    windows = await scanWindows(labels)
  } catch (error) {
    windowsError = error instanceof Error ? error.message : String(error)
    windows = [{
      id: 'windows:error',
      platform: 'windows',
      pid: 0,
      name: 'Windows',
      ports: [],
      command: windowsError,
      error: true,
    }]
  }
  const groups = { wsl, windows }
  cache = { at: now, groups }
  allowed = new Map()
  for (const service of [...wsl, ...windows]) {
    if (service.pid) allowed.set(service.id, service)
  }
  return groups
}

function send(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-server-manager/jobs',
    async handler(req, res) {
      try {
        if (req.method === 'GET') {
          send(res, 200, await scan(ctx))
          return
        }
        if (req.method === 'POST') {
          const raw = await new Promise((resolve, reject) => {
            const chunks = []
            req.on('data', chunk => chunks.push(chunk))
            req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
            req.on('error', reject)
          })
          const body = raw ? JSON.parse(raw) : {}
          const service = allowed.get(body.id)
          if (!service) {
            send(res, 404, { error: 'service is not in the current list' })
            return
          }
          if (service.platform === 'windows') {
            await run('taskkill.exe', ['/PID', String(service.pid), '/T', '/F'])
          } else {
            await run('wsl.exe', ['-d', String(service.distro), '-e', 'kill', String(service.pid)])
          }
          cache.at = 0
          send(res, 200, await scan(ctx))
          return
        }
        res.writeHead(405, { allow: 'GET, POST' })
        res.end()
      } catch (error) {
        send(res, 400, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  }))
}
