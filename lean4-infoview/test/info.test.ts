// @vitest-environment jsdom
import type {
    EditorApi,
    InfoviewApi,
    InfoviewConfig,
    InteractiveDiagnostic,
    InteractiveGoals,
    LeanDiagnostic,
    LeanFileProgressParams,
    LeanFileProgressProcessingInfo,
    LeanPublishDiagnosticsParams,
    RpcCallParams,
} from '@leanprover/infoview-api'
import { defaultInfoviewConfig, RpcErrorCode } from '@leanprover/infoview-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
    DidChangeTextDocumentParams,
    DocumentUri,
    Location,
    Position,
    TextDocumentContentChangeEvent,
} from 'vscode-languageserver-protocol'
import { DiagnosticSeverity } from 'vscode-languageserver-protocol'
import { renderInfoview } from '../src/index'

// `@vscode-elements/react-elements` contains extensionless ESM imports
// that get rejected by Node's native ESM loader.
vi.mock('@vscode-elements/react-elements', () => ({
    VscodeButton: () => null,
    VscodeTextfield: () => null,
}))

const TEST_URI: DocumentUri = 'file:///Test.lean'

/** A single goal with the given target type. No `SubexprInfo` tags on the type. */
function mkSimpleGoal(target: string): InteractiveGoals {
    return {
        goals: [
            {
                hyps: [],
                type: { text: target },
            },
        ],
    }
}

function locationAt(line: number, character: number, uri: DocumentUri = TEST_URI): Location {
    const pos: Position = { line, character }
    return { uri, range: { start: pos, end: pos } }
}

/** A plan LSP diagnostic on line 1. */
function mkLine1Diagnostic(message: string): LeanDiagnostic {
    return {
        range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 6 },
        },
        severity: DiagnosticSeverity.Information,
        message,
    }
}

/** An interactive diagnostic on line 1. No `MsgEmbed` tags. */
function mkLine1InteractiveDiagnostic(message: string): InteractiveDiagnostic {
    return {
        ...mkLine1Diagnostic(message),
        message: { text: message },
    }
}

/** Controls how a mocked RPC endpoint responds:
 * - `{ reply }`: resolves immediately with `reply`.
 * - `{ error }`: rejects immediately with `error`.
 * - `'suspend'`: stays pending until resolved or rejected via the corresponding {@link PendingCall}. */
type ReplyMode<T> = { reply: T } | { error: unknown } | 'suspend'

interface PendingCall<T> {
    resolve(reply: T): void
    reject(err: unknown): void
    /** May be aborted by the RPC client. */
    abortSignal?: AbortSignal
}

async function handleRpcRequest<T>(
    mode: ReplyMode<T>,
    pending: PendingCall<T>[],
    abortSignal?: AbortSignal,
): Promise<T> {
    if (mode === 'suspend') {
        return await new Promise<T>((resolve, reject) => {
            const entry: PendingCall<T> = {
                resolve: reply => {
                    const idx = pending.indexOf(entry)
                    if (idx !== -1) pending.splice(idx, 1)
                    resolve(reply)
                },
                reject: err => {
                    const idx = pending.indexOf(entry)
                    if (idx !== -1) pending.splice(idx, 1)
                    reject(err)
                },
                abortSignal,
            }
            pending.push(entry)
        })
    }
    if ('error' in mode) {
        throw mode.error
    }
    return mode.reply
}

/** A fake editor with a single document open at `TEST_URI`. */
interface MockEditor {
    serverSubscriptions: Map<string, number>
    clientSubscriptions: Map<string, number>

    api: EditorApi

    /** Current version of the document. */
    docVersion: number
    /** Sends a `textDocument/publishDiagnostics` server notification. */
    notifyDiagnostics(diagnostics: LeanDiagnostic[]): Promise<void>
    /** Sends a `$/lean/fileProgress` server notification. */
    notifyProgress(processing: LeanFileProgressProcessingInfo[]): Promise<void>
    /** Sends a `textDocument/didChange` client notification. */
    notifyDidChange(contentChanges: TextDocumentContentChangeEvent[]): Promise<void>

    /** Controls responses to `Lean.Widget.getInteractiveGoals` (same at all locations). */
    goalsMode: ReplyMode<InteractiveGoals>
    /** Currently pending `getInteractiveGoals` requests. */
    pendingGoals: PendingCall<InteractiveGoals>[]
    /** Number of `getInteractiveGoals` requests made during the editor's lifetime. */
    numGoalCalls(): number

    /** Controls responses to `Lean.Widget.getInteractiveDiagnostics` (same at all locations). */
    interactiveDiagnosticsMode: ReplyMode<InteractiveDiagnostic[]>
    /** Currently pending `getInteractiveDiagnostics` requests. */
    pendingInteractiveDiagnostics: PendingCall<InteractiveDiagnostic[]>[]
    /** Number of `getInteractiveDiagnostics` requests made during the editor's lifetime. */
    numInteractiveDiagnosticsCalls(): number
}

function initMockEditor(
    container: HTMLElement,
    initialGoalsMode: ReplyMode<InteractiveGoals> = { reply: { goals: [] } },
    initialInteractiveDiagnosticsMode: ReplyMode<InteractiveDiagnostic[]> = { reply: [] },
): { editor: MockEditor; infoviewApi: InfoviewApi } {
    const pendingGoals: PendingCall<InteractiveGoals>[] = []
    let numGoalCalls = 0
    const pendingInteractiveDiagnostics: PendingCall<InteractiveDiagnostic[]>[] = []
    let numInteractiveDiagnosticsCalls = 0

    const editor: MockEditor = {
        serverSubscriptions: new Map<string, number>(),
        clientSubscriptions: new Map<string, number>(),
        goalsMode: initialGoalsMode,
        pendingGoals,
        numGoalCalls: () => numGoalCalls,
        interactiveDiagnosticsMode: initialInteractiveDiagnosticsMode,
        pendingInteractiveDiagnostics,
        numInteractiveDiagnosticsCalls: () => numInteractiveDiagnosticsCalls,
        docVersion: 1,
        notifyDiagnostics: async diagnostics => {
            if (editor.serverSubscriptions.has('textDocument/publishDiagnostics')) {
                const diags: LeanPublishDiagnosticsParams = {
                    uri: TEST_URI,
                    version: editor.docVersion,
                    diagnostics,
                }
                await infoviewApi.gotServerNotification('textDocument/publishDiagnostics', diags)
            }
        },
        notifyProgress: async processing => {
            if (editor.serverSubscriptions.has('$/lean/fileProgress')) {
                const progress: LeanFileProgressParams = {
                    textDocument: { uri: TEST_URI, version: editor.docVersion },
                    processing,
                }
                await infoviewApi.gotServerNotification('$/lean/fileProgress', progress)
            }
        },
        notifyDidChange: async contentChanges => {
            if (editor.clientSubscriptions.has('textDocument/didChange')) {
                const didChange: DidChangeTextDocumentParams = {
                    textDocument: { uri: TEST_URI, version: editor.docVersion },
                    contentChanges,
                }
                await infoviewApi.sentClientNotification('textDocument/didChange', didChange)
            }
        },
        api: {
            saveConfig: async () => {},
            sendClientRequest: async (_uri, method, params, options) => {
                if (method === '$/lean/rpc/call') {
                    const call = params as RpcCallParams
                    switch (call.method) {
                        case 'Lean.Widget.getInteractiveGoals':
                            numGoalCalls += 1
                            return await handleRpcRequest(editor.goalsMode, pendingGoals, options?.abortSignal)
                        case 'Lean.Widget.getInteractiveTermGoal':
                            return null
                        case 'Lean.Widget.getWidgets':
                            return { widgets: [] }
                        case 'Lean.Widget.getInteractiveDiagnostics':
                            numInteractiveDiagnosticsCalls += 1
                            return await handleRpcRequest(
                                editor.interactiveDiagnosticsMode,
                                pendingInteractiveDiagnostics,
                                options?.abortSignal,
                            )
                        default:
                            return null
                    }
                }
                return null
            },
            sendClientNotification: async () => {},
            subscribeServerNotifications: async method => {
                editor.serverSubscriptions.set(method, (editor.serverSubscriptions.get(method) ?? 0) + 1)
            },
            unsubscribeServerNotifications: async method => {
                const count = editor.serverSubscriptions.get(method) ?? 0
                if (count <= 1) editor.serverSubscriptions.delete(method)
                else editor.serverSubscriptions.set(method, count - 1)
            },
            subscribeClientNotifications: async method => {
                editor.clientSubscriptions.set(method, (editor.clientSubscriptions.get(method) ?? 0) + 1)
            },
            unsubscribeClientNotifications: async method => {
                const count = editor.clientSubscriptions.get(method) ?? 0
                if (count <= 1) editor.clientSubscriptions.delete(method)
                else editor.clientSubscriptions.set(method, count - 1)
            },
            copyToClipboard: async () => {},
            insertText: async () => {},
            applyEdit: async () => {},
            showDocument: async () => {},
            restartFile: async () => {},
            createRpcSession: async () => 'session-1',
            closeRpcSession: async () => {},
            readPersistentState: async () => undefined,
            savePersistentState: async () => {},
            deletePersistentState: async () => {},
        },
    }

    const infoviewApi = renderInfoview(editor.api, container)

    return { editor, infoviewApi }
}

interface InitTestDataOptions {
    /** {@link InfoviewConfig.debounceTime} */
    debounceTime?: number
    initialDiagnostics?: LeanDiagnostic[]
    initialInteractiveDiagnosticsMode?: ReplyMode<InteractiveDiagnostic[]>
    initialGoalsMode?: ReplyMode<InteractiveGoals>
}

interface TestData {
    infoviewContainer: HTMLElement
    editor: MockEditor
    infoviewApi: InfoviewApi
    /** Simulates a document edit where the server elaborates quickly
     * (no non-empty `$/lean/fileProgress` range),
     * no diagnostics are produced,
     * and the goals become `newGoals`. */
    applyEdit(contentChanges: TextDocumentContentChangeEvent[], newGoals: InteractiveGoals): Promise<void>
    /** Unmounts the infoview contents and removes its DOM container. */
    cleanup(): Promise<void>
}

async function initTestData(options: InitTestDataOptions = {}): Promise<TestData> {
    const initialGoalsMode = options.initialGoalsMode ?? { reply: { goals: [] } }
    const initialInteractiveDiagnosticsMode = options.initialInteractiveDiagnosticsMode ?? { reply: [] }
    const initialDiagnostics = options.initialDiagnostics ?? []

    // Mount and initialize InfoView
    const container = document.createElement('div')
    document.body.appendChild(container)

    const { editor, infoviewApi } = initMockEditor(container, initialGoalsMode, initialInteractiveDiagnosticsMode)

    const cursorPos = locationAt(0, 0)

    const applyEdit = async (contentChanges: TextDocumentContentChangeEvent[], newGoals: InteractiveGoals) => {
        editor.goalsMode = { reply: newGoals }
        editor.docVersion += 1
        await editor.notifyDidChange(contentChanges)
        await editor.notifyProgress([])
        await editor.notifyDiagnostics([])
    }

    const cleanup = async () => {
        for (const g of [...editor.pendingGoals]) {
            g.resolve({ goals: [] })
        }
        for (const d of [...editor.pendingInteractiveDiagnostics]) {
            d.resolve([])
        }
        await infoviewApi.serverStopped({ message: 'stopped', reason: 'test cleanup' })
        container.remove()
    }

    // Wait for React to mount `Main` and subscribe to LSP notifications before firing initial events.
    await vi.waitUntil(
        () =>
            (container.textContent ?? '').includes('Waiting for Lean server to start...') &&
            editor.serverSubscriptions.has('$/lean/fileProgress') &&
            editor.serverSubscriptions.has('textDocument/publishDiagnostics') &&
            editor.clientSubscriptions.has('textDocument/didChange'),
        { timeout: 500, interval: 10 },
    )

    await infoviewApi.changedInfoviewConfig({
        ...defaultInfoviewConfig,
        debounceTime: options.debounceTime ?? 0,
    })
    await infoviewApi.serverRestarted({
        capabilities: {
            experimental: {
                rpcProvider: { rpcWireFormat: 'v1' },
            },
        },
        serverInfo: {
            name: 'Lean 4 server',
            version: '4.36.0',
        },
    })

    await editor.notifyProgress([])
    await editor.notifyDiagnostics(initialDiagnostics)
    await infoviewApi.initialize(cursorPos)

    return { infoviewContainer: container, editor, infoviewApi, applyEdit, cleanup }
}

describe('Info Component', () => {
    let test: TestData | undefined

    afterEach(async () => {
        await test?.cleanup()
        test = undefined
    })

    /* Regression test for https://github.com/leanprover/vscode-lean4/issues/785:
    a programmatic edit causes goals to change, leaving the cursor position unchanged. */
    it('updates the tactic state after an edit that does not move the cursor', async () => {
        test = await initTestData({ initialGoalsMode: { reply: mkSimpleGoal('goal a') } })

        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('goal a')
            },
            { timeout: 500, interval: 10 },
        )

        await test.applyEdit(
            [
                {
                    range: {
                        start: { line: 0, character: 0 },
                        end: { line: 0, character: 0 },
                    },
                    text: 'rw [foo]',
                },
            ],
            mkSimpleGoal('goal b'),
        )

        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('goal b')
                expect(test?.infoviewContainer.textContent).not.toContain('goal a')
            },
            { timeout: 500, interval: 10 },
        )
    })

    it('re-fetches goals when "Try again." is clicked after an RPC error', async () => {
        test = await initTestData({
            initialGoalsMode: {
                error: Object.assign(new Error('transient server failure'), {
                    code: RpcErrorCode.InternalError,
                }),
            },
        })

        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('transient server failure')
            },
            { timeout: 500, interval: 10 },
        )

        const tryAgainLink = test.infoviewContainer.querySelector<HTMLAnchorElement>('[data-id="info-display-error"] a')
        expect(tryAgainLink).not.toBeNull()
        expect(tryAgainLink?.textContent).toContain('Try again.')

        // Server has now recovered; clicking "Try again." should refetch and render the goal.
        const callsBeforeRetry = test.editor.numGoalCalls()
        test.editor.goalsMode = { reply: mkSimpleGoal('goal a') }
        tryAgainLink?.click()

        await vi.waitFor(
            () => {
                expect(test?.editor.numGoalCalls()).toBeGreaterThan(callsBeforeRetry)
                expect(test?.infoviewContainer.textContent).toContain('goal a')
                expect(test?.infoviewContainer.textContent).not.toContain('Error updating:')
            },
            { timeout: 500, interval: 10 },
        )
    })

    it('displays goals that arrive over 500ms after header diagnostics', async () => {
        test = await initTestData({
            initialGoalsMode: 'suspend',
            initialDiagnostics: [mkLine1Diagnostic('Building dependencies...')],
        })

        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('Building dependencies...')
                expect(test?.editor.pendingGoals.some(c => !c.abortSignal?.aborted)).toBe(true)
            },
            { timeout: 1500, interval: 10 },
        )

        const pendingCall = await vi.waitUntil(() => test?.editor.pendingGoals.find(c => !c.abortSignal?.aborted), {
            timeout: 500,
            interval: 10,
        })
        pendingCall.resolve(mkSimpleGoal('goal a'))

        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('goal a')
            },
            { timeout: 500, interval: 10 },
        )
    })

    it('displays header diagnostics and updates position when moving cursor', async () => {
        const lakeDiag: LeanDiagnostic = {
            ...mkLine1Diagnostic('Building dependencies...'),
            fullRange: {
                start: { line: 0, character: 0 },
                end: { line: 100, character: 0 },
            },
        }
        test = await initTestData({
            initialGoalsMode: 'suspend',
            initialDiagnostics: [lakeDiag],
        })

        const statusBarText = () => test?.infoviewContainer.querySelector('[data-id="info-status-summary"]')?.textContent

        // Wait for the 500ms Lake fallback to kick in at the initial cursor position.
        await vi.waitFor(
            () => {
                expect(statusBarText()).toContain('Test.lean:1:0')
                expect(test?.infoviewContainer.textContent).toContain('Building dependencies...')
            },
            { timeout: 1500, interval: 10 },
        )

        // Move the cursor while Lake is still building.
        // The display should update to the new position.
        await test.infoviewApi.changedCursorLocation(locationAt(4, 2))
        await vi.waitFor(
            () => {
                expect(statusBarText()).toContain('Test.lean:5:2')
                expect(statusBarText()).not.toContain('Test.lean:1:0')
                expect(test?.infoviewContainer.textContent).toContain('Building dependencies...')
            },
            { timeout: 1500, interval: 10 },
        )
    })

    it('waits for an in-flight goals request when refreshing a paused state', async () => {
        test = await initTestData({ initialGoalsMode: { reply: mkSimpleGoal('goal a') } })

        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('goal a')
            },
            { timeout: 500, interval: 10 },
        )

        // Pause the infoview.
        const pauseBtn = test.infoviewContainer.querySelector<HTMLAnchorElement>('[data-id="toggle-paused"]')
        expect(pauseBtn).not.toBeNull()
        pauseBtn?.click()

        const refreshBtn = await vi.waitUntil(
            () => test?.infoviewContainer.querySelector<HTMLAnchorElement>('[data-id="update"]'),
            { timeout: 500, interval: 10 },
        )

        // Move the cursor to a new position where the goals request suspends for a while.
        test.editor.goalsMode = 'suspend'
        await test.infoviewApi.changedCursorLocation(locationAt(0, 1))
        await vi.waitUntil(() => test?.editor.pendingGoals.some(c => !c.abortSignal?.aborted), {
            timeout: 500,
            interval: 10,
        })

        // Click "Refresh paused state" while the request is in flight, then let the goals RPC finish.
        refreshBtn.click()
        await new Promise(resolve => setTimeout(resolve, 20))

        for (const g of [...test.editor.pendingGoals]) {
            g.resolve(mkSimpleGoal('goal b'))
        }

        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('goal b')
                expect(test?.infoviewContainer.textContent).not.toContain('goal a')
            },
            { timeout: 500, interval: 10 },
        )
    })

    it('renders interactive diagnostics instead of LSP diagnostics', async () => {
        test = await initTestData({
            initialDiagnostics: [mkLine1Diagnostic('plain diag')],
            initialInteractiveDiagnosticsMode: { reply: [mkLine1InteractiveDiagnostic('interactive diag')] },
        })

        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('interactive diag')
                expect(test?.infoviewContainer.textContent).not.toContain('plain diag')
            },
            { timeout: 500, interval: 10 },
        )
    })

    /* Regression test for https://github.com/leanprover/vscode-lean4/issues/90:
    when `getInteractiveDiagnostics` returns no diagnostics (e.g. because Lake failed),
    fall back to non-interactive LSP diagnostics at the cursor position. */
    it('falls back on non-interactive diagnostics when interactive diagnostics are empty', async () => {
        test = await initTestData({
            initialDiagnostics: [mkLine1Diagnostic('lake failed')],
            initialInteractiveDiagnosticsMode: { reply: [] },
        })

        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('lake failed')
                // Spinner isn't visible - display isn't updating.
                const spinner = test?.infoviewContainer.querySelector<HTMLSpanElement>(
                    '[data-id="info-status-spinner"]',
                )
                expect(spinner?.style.opacity).toBe('0')
            },
            { timeout: 500, interval: 10 },
        )
    })

    /* Regression test for https://github.com/leanprover/vscode-lean4/issues/679:
    `ContentModified` errors should retry automatically without surfacing an error in the UI. */
    it('retries automatically on ContentModified without showing an error', async () => {
        test = await initTestData({ initialGoalsMode: 'suspend' })

        const pendingCall = await vi.waitUntil(() => test?.editor.pendingGoals.find(c => !c.abortSignal?.aborted), {
            timeout: 500,
            interval: 10,
        })

        test.editor.goalsMode = { reply: mkSimpleGoal('goal a') }
        pendingCall.reject({ code: RpcErrorCode.ContentModified, message: 'File changed.' })

        await vi.waitFor(
            () => {
                expect(test?.editor.numGoalCalls()).toBeGreaterThanOrEqual(2)
                expect(test?.infoviewContainer.textContent).toContain('goal a')
                expect(test?.infoviewContainer.textContent).not.toContain('Error updating:')
            },
            { timeout: 500, interval: 10 },
        )
    })

    it('aborts and discards out-of-order responses when the cursor moves', async () => {
        test = await initTestData({ initialGoalsMode: 'suspend' })

        const firstCall = await vi.waitUntil(() => test?.editor.pendingGoals.find(c => !c.abortSignal?.aborted), {
            timeout: 500,
            interval: 10,
        })

        await test.infoviewApi.changedCursorLocation(locationAt(0, 1))
        const secondCall = await vi.waitUntil(
            () => test?.editor.pendingGoals.find(c => c !== firstCall && !c.abortSignal?.aborted),
            {
                timeout: 500,
                interval: 10,
            },
        )
        expect(firstCall.abortSignal?.aborted).toBe(true)

        secondCall.resolve(mkSimpleGoal('goal b'))
        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('goal b')
            },
            { timeout: 500, interval: 10 },
        )

        // Now resolve the older request out of order; it must not overwrite 'goal b'.
        firstCall.resolve(mkSimpleGoal('goal a'))
        await new Promise(resolve => setTimeout(resolve, 40))
        expect(test.infoviewContainer.textContent).toContain('goal b')
        expect(test.infoviewContainer.textContent).not.toContain('goal a')
    })

    it('debounces rapid cursor movements into at most two goals requests', async () => {
        test = await initTestData({
            debounceTime: 100,
            initialGoalsMode: { reply: mkSimpleGoal('goal a') },
        })

        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('goal a')
            },
            { timeout: 500, interval: 10 },
        )

        const callsBefore = test.editor.numGoalCalls()
        test.editor.goalsMode = { reply: mkSimpleGoal('goal intermediate') }

        // Simulate holding an arrow key: 6 rapid cursor moves well within `debounceTime`.
        for (let col = 1; col <= 6; col++) {
            if (col === 6) {
                test.editor.goalsMode = { reply: mkSimpleGoal('goal b') }
            }
            await test.infoviewApi.changedCursorLocation(locationAt(0, col))
            if (col < 6) {
                await new Promise(resolve => setTimeout(resolve, 10))
            }
        }

        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('goal b')
                expect(test?.infoviewContainer.textContent).not.toContain('goal a')
            },
            { timeout: 500, interval: 10 },
        )

        const callsMade = test.editor.numGoalCalls() - callsBefore
        expect(callsMade).toBeGreaterThanOrEqual(1)
        expect(callsMade).toBeLessThanOrEqual(2)
    })

    it('shows up-to-date diagnostics that changed while a goals request was in flight', async () => {
        test = await initTestData({
            initialGoalsMode: 'suspend',
            initialDiagnostics: [mkLine1Diagnostic('plain diag 1')],
            initialInteractiveDiagnosticsMode: { reply: [mkLine1InteractiveDiagnostic('interactive diag 1')] },
        })

        // Wait for the initial goals request (started while 'diag 1' was published) to be in flight.
        await vi.waitUntil(() => test?.editor.pendingGoals.some(c => !c.abortSignal?.aborted), {
            timeout: 500,
            interval: 10,
        })

        // While the goals request is still in flight,
        // the server publishes a newer diagnostic on line 1.
        test.editor.interactiveDiagnosticsMode = { reply: [mkLine1InteractiveDiagnostic('interactive diag 2')] }
        await test.editor.notifyDiagnostics([mkLine1Diagnostic('plain diag 2')])

        // Respond to all goals requests (old and any replacement).
        test.editor.goalsMode = { reply: mkSimpleGoal('goal a') }
        for (const g of [...test.editor.pendingGoals]) {
            g.resolve(mkSimpleGoal('goal a'))
        }

        await vi.waitFor(
            () => {
                expect(test?.infoviewContainer.textContent).toContain('goal a')
                expect(test?.infoviewContainer.textContent).toContain('interactive diag 2')
                expect(test?.infoviewContainer.textContent).not.toContain('interactive diag 1')
            },
            { timeout: 500, interval: 10 },
        )
    })
})
