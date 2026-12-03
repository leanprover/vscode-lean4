import * as assert from 'node:assert'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { ConfigurationTarget, Uri, commands, window, workspace } from 'vscode'
import { clientForFolder } from '../helpers/client'
import { closeAllEditors, openInEditor } from '../helpers/editors'
import { scaffoldFromFixture } from '../helpers/fixtures'
import { hasInfoIncluding, waitForDiagnostics } from '../helpers/lsp'
import { afterEachReset } from '../helpers/teardown'
import { CLIENT_READY_MS, DIAGS_TIMEOUT_MS, pollFor } from '../helpers/timeouts'

// The lines of the Lean file of each test, with their zero-based line numbers.
const LINES = [
    'theorem publicTheorem : True := by', // 0
    '  trivial', // 1
    '', // 2
    'def publicDef : Nat :=', // 3
    '  1', // 4
    '', // 5
    'private def privateDef : Nat :=', // 6
    '  2', // 7
    '', // 8
    'private theorem privateTheorem : True := by', // 9
    '  trivial', // 10
    '', // 11
    '#eval "done"', // 12
]

// The lines that VS Code hides when the proofs are folded.
const PROOF_LINES = [1, 10]

// The lines that VS Code hides when the private code is folded, if the language server reports the runs of
// private commands: the proof of `publicTheorem`, and the run from line 6 to line 12 without its first line.
const PRIVATE_LINES_WITH_RUNS = [1, 7, 8, 9, 10, 11, 12]

// The lines of the active editor that VS Code hides because they are in a folded range.
function hiddenLines(): number[] {
    const editor = window.activeTextEditor
    assert.ok(editor, 'an editor should be active')
    const visibleLines = new Set<number>()
    for (const range of editor.visibleRanges) {
        for (let line = range.start.line; line <= range.end.line; line++) {
            visibleLines.add(line)
        }
    }
    return LINES.map((_, line) => line).filter(line => !visibleLines.has(line))
}

// Waits until VS Code hides exactly the lines `expected`. Runs `action` before each look at the lines, if given.
async function waitForHiddenLines(expected: number[], label: string, action?: () => Thenable<unknown>): Promise<void> {
    let last: number[] = []
    await pollFor(
        async () => {
            await action?.()
            last = hiddenLines()
            return JSON.stringify(last) === JSON.stringify(expected) ? true : undefined
        },
        DIAGS_TIMEOUT_MS,
        () => `${label}: hidden lines ${JSON.stringify(last)}, expected ${JSON.stringify(expected)}`,
    )
}

// Folds the folding range that starts in `line`, like a click on its fold arrow.
function foldLine(line: number): Thenable<unknown> {
    return commands.executeCommand('editor.fold', { levels: 1, direction: 'down', selectionLines: [line] })
}

describe('Folding of proofs and private code', function () {
    this.timeout(CLIENT_READY_MS + 6 * DIAGS_TIMEOUT_MS)

    let projectDir: string
    // The lines that VS Code hides when the private code is folded.
    let privateLines: number[]

    // Writes the Lean file `name`, opens it and waits until the language server has elaborated it.
    // Each test uses its own file: the extension keeps the folding state of a document until VS Code closes it,
    // and VS Code closes a document some time after its editor.
    async function openLeanFile(name: string): Promise<Uri> {
        const uri = Uri.file(path.join(projectDir, name))
        fs.writeFileSync(uri.fsPath, LINES.join('\n') + '\n')
        await openInEditor(uri)
        await waitForDiagnostics(uri, hasInfoIncluding('"done"'), CLIENT_READY_MS, '#eval "done"')
        return uri
    }

    async function withSetting(name: string, body: () => Promise<void>): Promise<void> {
        const config = workspace.getConfiguration('lean4')
        await config.update(name, true, ConfigurationTarget.Global)
        try {
            await body()
        } finally {
            await config.update(name, undefined, ConfigurationTarget.Global)
        }
    }

    before(async function () {
        projectDir = scaffoldFromFixture('lean-project', 'folding-')
        // Lean versions before 4.39.0 do not report the runs of private commands.
        // Then 'Fold All Private Code' folds only the proofs.
        await openLeanFile('Probe.lean')
        const client = await clientForFolder(projectDir)
        assert.ok(client, 'the project should have a Lean client')
        const hasRuns = client.leanServerCapabilities()?.extraFoldingRangeProvider !== undefined
        console.log(`[folding] the language server ${hasRuns ? 'reports' : 'does not report'} runs of private commands`)
        privateLines = hasRuns ? PRIVATE_LINES_WITH_RUNS : PROOF_LINES
        await closeAllEditors()
    })

    afterEach(afterEachReset)

    it('folds and unfolds all proofs', async () => {
        await openLeanFile('Proofs.lean')
        // The command does nothing before the extension has the folding ranges, so the test runs it again.
        await waitForHiddenLines(PROOF_LINES, 'Fold All Proofs', () => commands.executeCommand('lean4.foldAllProofs'))
        await commands.executeCommand('lean4.unfoldAllProofs')
        await waitForHiddenLines([], 'Unfold All Proofs')
    })

    it('folds and unfolds all private code, and keeps the regular folding ranges', async () => {
        await openLeanFile('Private.lean')
        // Wait until the extension has the folding ranges.
        await waitForHiddenLines(PROOF_LINES, 'Fold All Proofs', () => commands.executeCommand('lean4.foldAllProofs'))
        await commands.executeCommand('lean4.unfoldAllProofs')
        await waitForHiddenLines([], 'Unfold All Proofs')

        // The fold arrow of `privateDef` folds only this declaration.
        await foldLine(6)
        await waitForHiddenLines([7], 'fold of `privateDef` before Fold All Private Code')
        await commands.executeCommand('editor.unfoldAll')
        await waitForHiddenLines([], 'Unfold All')

        await commands.executeCommand('lean4.foldAllPrivate')
        await waitForHiddenLines(privateLines, 'Fold All Private Code')
        await commands.executeCommand('lean4.unfoldAllPrivate')
        await waitForHiddenLines([], 'Unfold All Private Code')

        // VS Code gets the regular folding ranges again some time after the command.
        await waitForHiddenLines([7], 'fold of `privateDef` after Unfold All Private Code', async () => {
            await commands.executeCommand('editor.unfoldAll')
            await foldLine(6)
        })
    })

    it('folds all proofs of a file that opens if lean4.foldProofsByDefault is set', async () => {
        await withSetting('foldProofsByDefault', async () => {
            await openLeanFile('ProofsByDefault.lean')
            await waitForHiddenLines(PROOF_LINES, 'lean4.foldProofsByDefault')
        })
    })

    it('folds all private code of a file that opens if lean4.foldPrivateByDefault is set', async () => {
        await withSetting('foldPrivateByDefault', async () => {
            await openLeanFile('PrivateByDefault.lean')
            await waitForHiddenLines(privateLines, 'lean4.foldPrivateByDefault')
            await commands.executeCommand('lean4.unfoldAllPrivate')
            await waitForHiddenLines([], 'Unfold All Private Code')
        })
    })
})
