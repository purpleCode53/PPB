/**
 * Stdio MCP proxy that hides some tools of the server it wraps. Built as its own entry
 * (out/main/mcp-filter.js) and run with ELECTRON_RUN_AS_NODE=1:
 *
 *   mcp-filter.js --block tool_a,tool_b -- <server.js> [server args...]
 *
 * Playwright MCP has no switch to turn off `browser_run_code_unsafe`, and not every CLI agent
 * can deny individual MCP tools (Claude has --disallowedTools, Codex doesn't reliably), so the
 * tools are removed at the server boundary, the same for every agent.
 * MCP over stdio is newline-delimited JSON-RPC, so this works line by line.
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const argv = process.argv.slice(2)
const sep = argv.indexOf('--')
const blockIdx = argv.indexOf('--block')
const blocked = new Set(blockIdx >= 0 && blockIdx < sep ? argv[blockIdx + 1].split(',').filter(Boolean) : [])
const [serverScript, ...serverArgs] = argv.slice(sep + 1)

if (sep < 0 || !serverScript) {
  process.stderr.write('usage: mcp-filter --block a,b -- <server.js> [args...]\n')
  process.exit(2)
}

const child = spawn(process.execPath, [serverScript, ...serverArgs], {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: process.env
})

/** Ids of in-flight tools/list requests, whose responses get filtered. */
const listRequests = new Set<string | number>()

const toClient = (msg: unknown): void => {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let msg: any
  try {
    msg = JSON.parse(line)
  } catch {
    child.stdin.write(line + '\n')
    return
  }
  if (msg?.method === 'tools/list' && msg.id !== undefined) listRequests.add(msg.id)
  if (msg?.method === 'tools/call' && blocked.has(msg.params?.name)) {
    toClient({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Tool ${msg.params.name} is disabled in PPB` } })
    return
  }
  child.stdin.write(line + '\n')
})

createInterface({ input: child.stdout }).on('line', (line) => {
  let msg: any
  try {
    msg = JSON.parse(line)
  } catch {
    process.stdout.write(line + '\n')
    return
  }
  // A response (no method) to one of the client's tools/list requests.
  if (msg?.id !== undefined && msg.method === undefined && listRequests.delete(msg.id) && Array.isArray(msg.result?.tools)) {
    msg.result.tools = msg.result.tools.filter((t: { name?: string }) => !blocked.has(t.name ?? ''))
    toClient(msg)
    return
  }
  process.stdout.write(line + '\n')
})

process.stdin.on('end', () => child.stdin.end())
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig))
