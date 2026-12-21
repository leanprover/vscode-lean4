import { execFileSync } from 'node:child_process'
import * as path from 'node:path'
import { Uri } from 'vscode'
import type { LeanClient } from '../../src/leanclient'
import type { LeanClientProvider } from '../../src/utils/clientProvider'
import { activateExtension } from './activation'
import { openInEditor } from './editors'
import { pollFor, withTimeout } from './timeouts'

// Returns the `LeanClientProvider` of the extension. After the first call (in
// `teardown.ts`), `activateExtension` only returns the exports.
export async function getClientProvider(): Promise<LeanClientProvider> {
    const { clientProvider } = await (await activateExtension()).lean4EnabledFeatures
    return clientProvider
}

// Returns the Lean client whose project folder is `folder`, if there is one.
export async function clientForFolder(folder: string): Promise<LeanClient | undefined> {
    const clientProvider = await getClientProvider()
    return clientProvider.getClients().find(client => {
        const clientFolder = client.getClientFolder()
        return clientFolder.scheme === 'file' && path.relative(clientFolder.fsPath, folder) === ''
    })
}

// Waits until the Lean client of the active editor runs, so that a `lean4.*`
// command that needs the client does not fail.
//
// The extension has no event for this, and diagnostics cannot show it: a file
// that opens again gets no new diagnostics, and a file without errors has none.
// Thus we poll `isRunning()`. It is true only after `restart()` ended: a
// project action during a restart fails with
// "Cannot run project action while restarting the server".
async function waitForActiveClient(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs
    // `lean4EnabledFeatures` never resolves if a precondition check of the
    // extension failed, so this wait needs the deadline too.
    const clientProvider = await withTimeout(
        getClientProvider(),
        timeoutMs,
        'the Lean 4 features of the extension (did a precondition check fail?)',
    )
    await pollFor(
        () => {
            const client = clientProvider.getActiveClient()
            if (!client || !client.isRunning()) return undefined
            return true
        },
        Math.max(deadline - Date.now(), 0),
        'an active Lean client',
    )
}

// Opens `uri` in the editor group and waits for a running Lean client for the
// project that contains it. It combines the two steps, so that the test files
// do not repeat `openInEditor(uri)` and `waitForActiveClient`.
export async function openAndAwaitClient(uri: Uri, timeoutMs: number): Promise<void> {
    await openInEditor(uri)
    await waitForActiveClient(timeoutMs)
}

// Ends the processes of all Lean language servers of the extension without a
// shutdown, like a crash, and returns their number. This works only on Linux
// and macOS.
//
// A server has more than one process (`lake serve`, `lean --server`, and a
// worker for each file). All of them have the pipes to the extension, so the
// connection closes only after the last one ended. Thus we end the complete
// process tree. The extension host also starts the servers of other
// extensions, so the root of a tree is a child whose command is `lake serve`
// or `lean --server`.
export function killLanguageServers(): number {
    const processes = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8' })
        .split('\n')
        .map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
        .filter(match => match !== null)
        .map(match => ({ pid: Number(match[1]), ppid: Number(match[2]), args: match[3] }))
    const isServerCommand = (args: string) => /(^|[\s/])(lake\s+serve|lean\s+--server)(\s|$)/.test(args)
    const tree: number[] = []
    let level = processes.filter(p => p.ppid === process.pid && isServerCommand(p.args)).map(p => p.pid)
    while (level.length > 0) {
        tree.push(...level)
        const parents = level
        level = processes.filter(p => parents.includes(p.ppid)).map(p => p.pid)
    }
    for (const pid of tree) {
        try {
            process.kill(pid, 'SIGKILL')
        } catch {
            // The process already ended.
        }
    }
    return tree.length
}
