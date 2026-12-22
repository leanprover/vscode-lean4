import {
    CancellationToken,
    commands,
    Disposable,
    FoldingContext,
    TextDocument,
    TextDocumentChangeEvent,
    TextEditor,
} from 'vscode'
import { ProvideFoldingRangeSignature } from 'vscode-languageclient/node'
import * as ls from 'vscode-languageserver-protocol'
import { foldPrivateByDefault, foldProofsByDefault } from './config'
import { LeanClient } from './leanclient'
import { LeanClientProvider } from './utils/clientProvider'
import { c2pConverter, LeanExtraFoldingRangeParams, LeanFoldingRange, p2cConverter } from './utils/converters'
import {
    addRuns,
    LeanFoldingRangeKind,
    LeanLineRange,
    leanLineRanges,
    moveLineRanges,
    privateFoldingRangeKind,
    proofFoldingRangeKind,
} from './utils/foldingRanges'
import { lean, LeanEditor } from './utils/leanEditorProvider'

/** A request to fold the folding ranges of some kinds when the folding ranges of a document are known. */
interface PendingFold {
    /** The kinds of the folding ranges to fold. */
    kinds: LeanFoldingRangeKind[]
    /** Whether the folding ranges that contain a cursor stay unfolded, like with `editor.foldingImportsByDefault`. */
    skipsRangesWithCursor: boolean
}

interface DocumentFoldingState {
    /**
     * The folding ranges with a Lean-specific kind of the last folding range response, moved by all edits since then.
     * `undefined` if the last folding range request failed, or if VS Code must request the folding ranges again.
     */
    ranges: LeanLineRange[] | undefined
    /**
     * Whether the folding ranges of the document include the runs of private commands.
     * 'Fold All Private Code' adds them and 'Unfold All Private Code' removes them, because a run can overlap
     * the regular folding ranges: VS Code then drops the regular folding range that starts on the start line of the run.
     */
    hasPrivateRuns: boolean
    /** The fold of a default folding setting or of 'Fold All Private Code' that waits for the folding ranges of the document. */
    pendingFold: PendingFold | undefined
}

/** The kinds of the folding ranges that contain code that importers of the module cannot see. */
const privateKinds: LeanFoldingRangeKind[] = [proofFoldingRangeKind, privateFoldingRangeKind]

/** The fold that `lean4.foldProofsByDefault` and `lean4.foldPrivateByDefault` request for a document that was opened. */
function defaultFold(): PendingFold | undefined {
    if (foldPrivateByDefault()) {
        return { kinds: privateKinds, skipsRangesWithCursor: true }
    }
    if (foldProofsByDefault()) {
        return { kinds: [proofFoldingRangeKind], skipsRangesWithCursor: true }
    }
    return undefined
}

/** Folds or unfolds the folding ranges that start at the start lines of `ranges` in the focused editor. */
async function setCollapsed(ranges: LeanLineRange[], collapsed: boolean): Promise<void> {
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
 * The language client library is the folding range provider of VS Code. This class sets its middleware
 * for folding range requests in each Lean client, and thus sees and extends the folding ranges that VS Code gets.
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

    constructor(private clientProvider: LeanClientProvider) {
        this.subscriptions.push(
            clientProvider.clientAdded(client =>
                client.setFoldingRangeMiddleware((document, context, token, next) =>
                    this.provideFoldingRanges(client, document, context, token, next),
                ),
            ),
            lean.onDidChangeLeanDocument(e => this.onDidChangeLeanDocument(e)),
            lean.onDidCloseLeanDocument(leanDoc => this.documentStates.delete(leanDoc.doc.uri.toString())),
            lean.onDidChangeActiveLeanEditor(leanEditor => {
                if (leanEditor !== undefined) {
                    void this.performPendingFold(leanEditor.editor)
                }
            }),
            lean.registerLeanEditorCommand('lean4.foldAllProofs', leanEditor =>
                this.setCollapsed(leanEditor.editor, [proofFoldingRangeKind], true),
            ),
            lean.registerLeanEditorCommand('lean4.unfoldAllProofs', leanEditor =>
                this.setCollapsed(leanEditor.editor, [proofFoldingRangeKind], false),
            ),
            lean.registerLeanEditorCommand('lean4.foldAllPrivate', leanEditor => this.foldAllPrivate(leanEditor)),
            lean.registerLeanEditorCommand('lean4.unfoldAllPrivate', leanEditor => this.unfoldAllPrivate(leanEditor)),
        )
    }

    /**
     * The middleware for the folding range requests of `client`. `next` sends the folding range request
     * of the language client library. If the folding ranges of `document` include the runs of private commands,
     * this function adds them.
     */
    private async provideFoldingRanges(
        client: LeanClient,
        document: TextDocument,
        context: FoldingContext,
        token: CancellationToken,
        next: ProvideFoldingRangeSignature,
    ): Promise<LeanFoldingRange[] | null | undefined> {
        const state = this.getState(document)
        const version = document.version
        const includesPrivateRuns = state.hasPrivateRuns
        let ranges: LeanFoldingRange[] | null | undefined
        try {
            const regularRanges: LeanFoldingRange[] | null | undefined = await next(document, context, token)
            if (regularRanges && includesPrivateRuns) {
                const runs = await this.requestPrivateRuns(client, document, token)
                ranges = runs !== undefined ? addRuns(regularRanges, runs) : undefined
            } else {
                ranges = regularRanges
            }
            return ranges
        } finally {
            // VS Code ignores the result of a cancelled request, and it requests the folding ranges again
            // when the document changes or when the kind of the requested folding ranges changes.
            if (
                !token.isCancellationRequested &&
                document.version === version &&
                state.hasPrivateRuns === includesPrivateRuns
            ) {
                // If the request fails, VS Code uses indentation-based folding ranges.
                state.ranges = ranges ? leanLineRanges(ranges) : undefined
                const activeEditor = lean.activeLeanEditor?.editor
                if (activeEditor?.document.uri.toString() === document.uri.toString()) {
                    // `editor.fold` waits until VS Code has applied the folding ranges of this response,
                    // so we must not wait for `editor.fold` here.
                    void this.performPendingFold(activeEditor)
                }
            }
        }
    }

    /**
     * Requests the runs of private commands of `document`, which `textDocument/foldingRange` does not report.
     * Returns no runs if the language server does not support the request, and `undefined` if the request fails.
     */
    private async requestPrivateRuns(
        client: LeanClient,
        document: TextDocument,
        token: CancellationToken,
    ): Promise<LeanFoldingRange[] | undefined> {
        if (client.leanServerCapabilities()?.extraFoldingRangeProvider === undefined) {
            return []
        }
        const params: LeanExtraFoldingRangeParams = { textDocument: c2pConverter.asTextDocumentIdentifier(document) }
        try {
            const runs: ls.FoldingRange[] | null = await client.sendRequest('$/lean/extraFoldingRanges', params, token)
            return (runs ?? []).map(run => p2cConverter.asFoldingRange(run))
        } catch {
            return undefined
        }
    }

    /** Returns the state of `document`. The first folding range request or folding command for the document creates it. */
    private getState(document: TextDocument): DocumentFoldingState {
        const uri = document.uri.toString()
        let state = this.documentStates.get(uri)
        if (state === undefined) {
            state = { ranges: undefined, hasPrivateRuns: foldPrivateByDefault(), pendingFold: defaultFold() }
            this.documentStates.set(uri, state)
        }
        return state
    }

    /** Adds the runs of private commands to the folding ranges of the document of `leanEditor`, or removes them. */
    private setHasPrivateRuns(leanEditor: LeanEditor, hasPrivateRuns: boolean) {
        const document = leanEditor.editor.document
        const state = this.getState(document)
        if (state.hasPrivateRuns === hasPrivateRuns) {
            return
        }
        state.hasPrivateRuns = hasPrivateRuns
        // The tracked folding ranges do not match the folding ranges that VS Code requests now.
        state.ranges = undefined
        this.clientProvider.findClient(leanEditor.documentExtUri)?.refreshFoldingRanges(document)
    }

    private async setCollapsed(editor: TextEditor, kinds: LeanFoldingRangeKind[], collapsed: boolean) {
        const ranges = this.documentStates.get(editor.document.uri.toString())?.ranges ?? []
        await setCollapsed(
            ranges.filter(r => kinds.includes(r.kind)),
            collapsed,
        )
    }

    /** Folds the runs of private commands, the proofs and the private values of public declarations. */
    private async foldAllPrivate(leanEditor: LeanEditor) {
        const state = this.getState(leanEditor.editor.document)
        state.pendingFold = { kinds: privateKinds, skipsRangesWithCursor: false }
        this.setHasPrivateRuns(leanEditor, true)
        await this.performPendingFold(leanEditor.editor)
    }

    private async unfoldAllPrivate(leanEditor: LeanEditor) {
        // When VS Code replaces a folded run with the regular folding range on the same start line,
        // this folding range stays folded. Thus, we unfold before we remove the runs.
        await this.setCollapsed(leanEditor.editor, privateKinds, false)
        this.getState(leanEditor.editor.document).pendingFold = undefined
        this.setHasPrivateRuns(leanEditor, false)
    }

    /**
     * Performs the pending fold of the document of `editor` if its folding ranges are known.
     * Else, the fold stays pending until the next folding range response for the document.
     * `editor` must be the active editor.
     */
    private async performPendingFold(editor: TextEditor) {
        const state = this.documentStates.get(editor.document.uri.toString())
        if (state?.pendingFold === undefined || state.ranges === undefined) {
            return
        }
        const { kinds, skipsRangesWithCursor } = state.pendingFold
        state.pendingFold = undefined
        const ranges = state.ranges.filter(
            r =>
                kinds.includes(r.kind) &&
                !(
                    skipsRangesWithCursor &&
                    editor.selections.some(s => r.start < s.start.line && s.start.line <= r.end)
                ),
        )
        await setCollapsed(ranges, true)
    }

    private onDidChangeLeanDocument(e: TextDocumentChangeEvent) {
        const state = this.documentStates.get(e.document.uri.toString())
        if (state?.ranges === undefined) {
            return
        }
        state.ranges = moveLineRanges(
            state.ranges,
            e.contentChanges.map(change => ({
                startLine: change.range.start.line,
                endLine: change.range.end.line,
                insertedLineBreakCount: change.text.split('\n').length - 1,
            })),
        )
    }

    dispose(): void {
        for (const s of this.subscriptions) {
            s.dispose()
        }
    }
}
