import * as assert from 'node:assert'
import * as path from 'node:path'
import { Diagnostic, Uri, commands, workspace } from 'vscode'
import { getClientProvider, killLanguageServers, openAndAwaitClient } from '../helpers/client'
import { openInEditor } from '../helpers/editors'
import { hasError, waitForDiagnostics } from '../helpers/lsp'
import { choose, waitForPrompt, withPrompts } from '../helpers/prompts'
import { dumpStateIfFailed } from '../helpers/teardown'
import { DIAGS_TIMEOUT_MS, RESTART_DIAGS_TIMEOUT_MS } from '../helpers/timeouts'

// The time until the extension shows that the server stopped.
const SERVER_STOP_TIMEOUT_MS = 30_000

// `Restart.lean` shows a new number for each elaboration (`IO.monoNanosNow`).
// Thus a test can see that a restart elaborated the file again. The
// diagnostics alone cannot show this: the extension can merge the empty
// diagnostics of the restart with the new diagnostics.
function elaborationId(diags: Diagnostic[]): string | undefined {
    for (const d of diags) {
        const match = /elaboration (\d+)/.exec(d.message)
        if (match) return match[1]
    }
    return undefined
}

describe('Language server — launch and restart', function () {
    this.timeout(DIAGS_TIMEOUT_MS + RESTART_DIAGS_TIMEOUT_MS + 60_000)

    let main: Uri
    let restart: Uri

    before(async () => {
        const folder = workspace.workspaceFolders?.[0]
        assert.ok(folder, 'a workspace folder must be open')
        main = Uri.file(path.join(folder.uri.fsPath, 'Main.lean'))
        restart = Uri.file(path.join(folder.uri.fsPath, 'Restart.lean'))
    })

    // Not `afterEachReset`, which closes the editors: if the next test opens
    // the file again, the server elaborates it again. That elaboration can
    // still run when the next test restarts, and look like the restart.
    afterEach(function () {
        return dumpStateIfFailed(this)
    })

    it('launches the server and produces an error diagnostic on the fixture', async () => {
        await openInEditor(main)
        const diags = await waitForDiagnostics(main, hasError, DIAGS_TIMEOUT_MS, 'initial')
        assert.ok(hasError(diags))
    })

    // A restart that does nothing fails these tests: only a new elaboration
    // gives a new number.
    for (const command of ['lean4.restartFile', 'lean4.restartServer']) {
        it(`elaborates the current file again after \`${command}\``, async () => {
            await openInEditor(restart)
            const before = elaborationId(
                await waitForDiagnostics(
                    restart,
                    d => elaborationId(d) !== undefined,
                    DIAGS_TIMEOUT_MS,
                    `before ${command}`,
                ),
            )
            await commands.executeCommand(command)
            await waitForDiagnostics(
                restart,
                d => {
                    const id = elaborationId(d)
                    return id !== undefined && id !== before
                },
                RESTART_DIAGS_TIMEOUT_MS,
                `after ${command}`,
            )
        })
    }

    it('shows no prompt after `lean4.stopServer`, and `lean4.restartServer` starts the server again', async () => {
        await openAndAwaitClient(restart, DIAGS_TIMEOUT_MS)
        const before = elaborationId(
            await waitForDiagnostics(restart, d => elaborationId(d) !== undefined, DIAGS_TIMEOUT_MS, 'before the stop'),
        )
        // The user asked for the stop, so the extension must not offer a restart.
        // `withPrompts` without answers fails for each prompt.
        await withPrompts([], async () => {
            await commands.executeCommand('lean4.stopServer')
            const client = (await getClientProvider()).getActiveClient()
            assert.ok(client, 'the stopped client must stay the active client')
            assert.ok(!client.isRunning(), 'the server must be stopped')
            await commands.executeCommand('lean4.restartServer')
            await waitForDiagnostics(
                restart,
                d => {
                    const id = elaborationId(d)
                    return id !== undefined && id !== before
                },
                RESTART_DIAGS_TIMEOUT_MS,
                'after the restart',
            )
        })
    })

    it('offers a restart after the server crashed, and the restart elaborates the file again', async function () {
        // `killLanguageServers` works only on Linux and macOS.
        if (process.platform === 'win32') this.skip()

        await openAndAwaitClient(restart, DIAGS_TIMEOUT_MS)
        const before = elaborationId(
            await waitForDiagnostics(
                restart,
                d => elaborationId(d) !== undefined,
                DIAGS_TIMEOUT_MS,
                'before the crash',
            ),
        )
        const stopped = /^Lean Server has stopped unexpectedly\./
        await withPrompts(
            [choose(stopped, 'Restart Lean Server')],
            async ({ log }) => {
                assert.ok(killLanguageServers() > 0, 'the test must find the processes of the language server')
                await waitForPrompt(log, p => stopped.test(p.message), SERVER_STOP_TIMEOUT_MS, String(stopped))
                await waitForDiagnostics(
                    restart,
                    d => {
                        const id = elaborationId(d)
                        return id !== undefined && id !== before
                    },
                    RESTART_DIAGS_TIMEOUT_MS,
                    'after the restart',
                )
            },
            // `vscode-languageclient` shows its own messages about the crash.
            { dismissRemaining: true },
        )
    })
})
