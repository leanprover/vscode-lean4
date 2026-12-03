import { commands, Disposable, TextDocumentChangeEvent, TextDocumentContentChangeEvent, TextEditor } from 'vscode'
import { foldPrivateByDefault, foldProofsByDefault } from './config'
import { FoldingRangesProvidedEvent } from './leanclient'
import { LeanClientProvider } from './utils/clientProvider'
import { LeanFoldingRangeKind, privateFoldingRangeKind, proofFoldingRangeKind } from './utils/converters'
import { lean } from './utils/leanEditorProvider'

/** Zero-based start and end line of a folding range, like in `vscode.FoldingRange`. */
interface LineRange {
    start: number
    end: number
}

/** A folding range with a Lean-specific kind. */
interface LeanLineRange extends LineRange {
    kind: LeanFoldingRangeKind
}

interface DocumentFoldingState {
    /**
     * The folding ranges with a Lean-specific kind of the last folding range response, moved by all edits since then.
     * `undefined` if the last folding range request failed.
     */
    ranges: LeanLineRange[] | undefined
    /** The kinds of the folding ranges that `lean4.foldProofsByDefault` and `lean4.foldPrivateByDefault` must still fold. */
    pendingDefaultFoldKinds: LeanFoldingRangeKind[]
}

/** The kinds of the folding ranges that contain code that importers of the module cannot see. */
const privateKinds: LeanFoldingRangeKind[] = [proofFoldingRangeKind, privateFoldingRangeKind]

function defaultFoldKinds(): LeanFoldingRangeKind[] {
    if (foldPrivateByDefault()) {
        return privateKinds
    }
    if (foldProofsByDefault()) {
        return [proofFoldingRangeKind]
    }
    return []
}

/**
 * Computes the new line of the end of `line` after `change`.
 * Like VS Code, we track a folding range by the end of its start line and the end of its end line.
 */
function moveLineEnd(line: number, change: TextDocumentContentChangeEvent): number {
    const changeStart = change.range.start.line
    const changeEnd = change.range.end.line
    if (line < changeStart) {
        return line
    }
    const insertedLines = change.text.split('\n').length - 1
    if (line < changeEnd) {
        // The change removed the end of `line`.
        return changeStart + insertedLines
    }
    return line - (changeEnd - changeStart) + insertedLines
}

/** Folds or unfolds the folding ranges that start at the start lines of `ranges` in the focused editor. */
async function setCollapsed(ranges: LineRange[], collapsed: boolean): Promise<void> {
    if (ranges.length === 0) {
        return
    }
    // Without `levels` and `direction`, `editor.fold` folds the parent of a folding range that is already folded.
    await commands.executeCommand(collapsed ? 'editor.fold' : 'editor.unfold', {
        levels: 1,
        direction: 'down',
        selectionLines: ranges.map(r => r.start),
    })
}

/**
 * Provides the commands to fold and unfold all proofs or all private code,
 * and implements `lean4.foldProofsByDefault` and `lean4.foldPrivateByDefault`.
 *
 * The folding commands of VS Code select folding ranges by their start line, not by their kind.
 * Thus, we track the folding ranges with a Lean-specific kind that the language server reports for each document.
 * If the document changed after VS Code received the last folding ranges, a folding command first waits
 * for the folding ranges of the current document version.
 * Thus, we move the tracked folding ranges by all edits since the last response of the language server,
 * so that they match the next response.
 */
export class LeanFoldingRangeProvider implements Disposable {
    private subscriptions: Disposable[] = []
    private documentStates: Map<string, DocumentFoldingState> = new Map()

    constructor(clientProvider: LeanClientProvider) {
        this.subscriptions.push(
            clientProvider.didProvideFoldingRanges(e => this.onDidProvideFoldingRanges(e)),
            lean.onDidChangeLeanDocument(e => this.onDidChangeLeanDocument(e)),
            lean.onDidCloseLeanDocument(leanDoc => this.documentStates.delete(leanDoc.doc.uri.toString())),
            lean.onDidChangeActiveLeanEditor(leanEditor => {
                if (leanEditor !== undefined) {
                    this.performDefaultFold(leanEditor.editor)
                }
            }),
            lean.registerLeanEditorCommand('lean4.foldAllProofs', leanEditor =>
                this.setCollapsed(leanEditor.editor, [proofFoldingRangeKind], true),
            ),
            lean.registerLeanEditorCommand('lean4.unfoldAllProofs', leanEditor =>
                this.setCollapsed(leanEditor.editor, [proofFoldingRangeKind], false),
            ),
            lean.registerLeanEditorCommand('lean4.foldAllPrivate', leanEditor =>
                this.setCollapsed(leanEditor.editor, privateKinds, true),
            ),
            lean.registerLeanEditorCommand('lean4.unfoldAllPrivate', leanEditor =>
                this.setCollapsed(leanEditor.editor, privateKinds, false),
            ),
        )
    }

    private async setCollapsed(editor: TextEditor, kinds: LeanFoldingRangeKind[], collapsed: boolean) {
        const ranges = this.documentStates.get(editor.document.uri.toString())?.ranges ?? []
        await setCollapsed(
            ranges.filter(r => kinds.includes(r.kind)),
            collapsed,
        )
    }

    private onDidProvideFoldingRanges({ document, ranges }: FoldingRangesProvidedEvent) {
        const uri = document.uri.toString()
        let state = this.documentStates.get(uri)
        if (state === undefined) {
            // These are the first folding ranges since the document was opened.
            state = { ranges: undefined, pendingDefaultFoldKinds: defaultFoldKinds() }
            this.documentStates.set(uri, state)
        }
        state.ranges = ranges?.flatMap(r =>
            r.leanKind !== undefined ? [{ start: r.start, end: r.end, kind: r.leanKind }] : [],
        )

        const activeEditor = lean.activeLeanEditor?.editor
        if (activeEditor?.document.uri.toString() === uri) {
            this.performDefaultFold(activeEditor)
        }
    }

    private onDidChangeLeanDocument(e: TextDocumentChangeEvent) {
        const state = this.documentStates.get(e.document.uri.toString())
        if (state?.ranges === undefined) {
            return
        }
        let ranges = state.ranges
        for (const change of e.contentChanges) {
            ranges = ranges
                .map(r => ({ ...r, start: moveLineEnd(r.start, change), end: moveLineEnd(r.end, change) }))
                .filter(r => r.start < r.end)
        }
        state.ranges = ranges
    }

    /**
     * Folds the folding ranges of the kinds in `pendingDefaultFoldKinds` in `editor`
     * if the default folding settings have not done this yet for its document.
     * `editor` must be the active editor.
     */
    private performDefaultFold(editor: TextEditor) {
        const state = this.documentStates.get(editor.document.uri.toString())
        if (state === undefined || state.pendingDefaultFoldKinds.length === 0 || state.ranges === undefined) {
            return
        }
        const kinds = state.pendingDefaultFoldKinds
        state.pendingDefaultFoldKinds = []
        // Like `editor.foldingImportsByDefault`, do not fold the folding ranges that contain a cursor.
        const ranges = state.ranges.filter(
            r =>
                kinds.includes(r.kind) && !editor.selections.some(s => r.start < s.start.line && s.start.line <= r.end),
        )
        // In `onDidProvideFoldingRanges`, VS Code has not received the folding ranges yet.
        // `editor.fold` waits until VS Code has applied them, so we must not wait for `editor.fold` there.
        void setCollapsed(ranges, true)
    }

    dispose(): void {
        for (const s of this.subscriptions) {
            s.dispose()
        }
    }
}
