import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process'

const mac = process.platform === 'darwin'
const running = new Map<ChildProcessWithoutNullStreams, Promise<void>>()
let shuttingDown = false

export function spawnCli(bin: string, args: string[], options: SpawnOptionsWithoutStdio): ChildProcessWithoutNullStreams {
  if (shuttingDown) throw new Error('PPB is shutting down')
  // On macOS, a CLI and its MCP descendants share a process group owned by PPB.
  const child = spawn(bin, args, { ...options, detached: mac })
  if (mac) {
    running.set(child, new Promise<void>((resolve) => {
      child.once('close', () => {
        // A child can exit before its descendants. Reap the rest of its group.
        signalGroup(child, 'SIGKILL')
        running.delete(child)
        resolve()
      })
    }))
  }
  return child
}

function signalGroup(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
  if (!child.pid) return
  try {
    process.kill(-child.pid, signal)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') console.warn('[shutdown] could not signal CLI group:', error)
  }
}

export function stopCliProcesses(): Promise<void[]> {
  shuttingDown = true
  for (const child of running.keys()) signalGroup(child, 'SIGTERM')
  return Promise.all(running.values())
}

export function killRemainingCliProcesses(): void {
  for (const child of running.keys()) signalGroup(child, 'SIGKILL')
}
