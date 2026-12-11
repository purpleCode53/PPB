import { spawn } from 'node:child_process'
import { app } from 'electron'
import { killRemainingCliProcesses, stopCliProcesses } from './cliProcesses'

const CLEANUP_MS = 1000

// Runs outside Electron: JS timers stop once native teardown starts. Checking the
// live parent relationship prevents signalling a recycled PID.
const WATCHDOG = `
parent=$1
for tick in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  set -- $(/bin/ps -o ppid= -p "$$")
  [ "$1" = "$parent" ] || exit 0
  /bin/sleep 0.1
done
set -- $(/bin/ps -o ppid= -p "$$")
if [ "$1" = "$parent" ]; then
  printf '%s\n' '[shutdown] native exit timed out; terminating PPB' >&2
  kill -KILL "$parent"
fi
`

/** Called only after the windows have agreed to close and PPB stores have been saved. */
export async function exitMacAfterCleanup(sessionCleanups: Iterable<Promise<void>>): Promise<void> {
  const cleanup = Promise.allSettled([...sessionCleanups, stopCliProcesses()])
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), CLEANUP_MS) })
  const completed = await Promise.race([cleanup.then(() => true), deadline])
  clearTimeout(timer)
  if (!completed) {
    console.warn('[shutdown] async cleanup timed out')
    killRemainingCliProcesses()
  }

  // app.exit() can still reach the same stalled native teardown on macOS.
  const watchdog = spawn('/bin/sh', ['-c', WATCHDOG, 'ppb-shutdown', String(process.pid)], {
    detached: true,
    stdio: ['ignore', 'ignore', 'inherit']
  })
  watchdog.unref()
  const armed = await new Promise<boolean>((resolve) => {
    watchdog.once('spawn', () => resolve(true))
    watchdog.once('error', (err) => {
      console.warn('[shutdown] could not start macOS watchdog:', err)
      resolve(false)
    })
  })
  console.info(`[shutdown] exiting macOS app (watchdog ${armed ? 'armed' : 'unavailable'})`)
  app.exit(0)
}
