import {
    LeanDiagnostic,
    LeanPublishDiagnosticsParams,
} from '@leanprover/infoview-api'
import * as React from 'react'
import fastIsEqual from 'react-fast-compare'
import type { DidCloseTextDocumentParams, DocumentUri } from 'vscode-languageserver-protocol'

import { EditorContext } from './contexts'
import { EventEmitter } from './event'
import { useClientNotificationEffect, useEvent, useServerNotificationEffect } from './util'

// Module constants with constant reference identity.
const EMPTY_DIAGNOSTICS: LeanDiagnostic[] = []
const SELECT_ALL = (diags: LeanDiagnostic[]): LeanDiagnostic[] => diags

/** Tracks the most recently published LSP diagnostics for each open document. */
export class LspDiagnosticsStore {
    private entries = new Map<DocumentUri, LeanDiagnostic[]>()
    /** Fires with a {@link DocumentUri} whenever the stored diagnostics for that URI change. */
    readonly changed = new EventEmitter<LeanDiagnostic[], DocumentUri>()

    get(uri: DocumentUri): LeanDiagnostic[] {
        return this.entries.get(uri) ?? EMPTY_DIAGNOSTICS
    }

    onPublishDiagnostics(params: LeanPublishDiagnosticsParams): void {
        const cur = this.get(params.uri)
        if (fastIsEqual(cur, params.diagnostics)) return
        if (params.diagnostics.length === 0) {
            this.entries.delete(params.uri)
            this.changed.fire(EMPTY_DIAGNOSTICS, params.uri)
        } else {
            this.entries.set(params.uri, params.diagnostics)
            this.changed.fire(params.diagnostics, params.uri)
        }
    }

    onDidClose(uri: DocumentUri): void {
        if (!this.entries.delete(uri)) return
        this.changed.fire(EMPTY_DIAGNOSTICS, uri)
    }

    clear(): void {
        for (const uri of [...this.entries.keys()]) {
            this.entries.delete(uri)
            this.changed.fire(EMPTY_DIAGNOSTICS, uri)
        }
    }
}

export const LspDiagnosticsContext = React.createContext<LspDiagnosticsStore>(new LspDiagnosticsStore())

/** Provides an {@link LspDiagnosticsStore} via the {@link LspDiagnosticsContext}.
 * The store has a stable reference identity. */
export function WithLspDiagnosticsStore({ children }: React.PropsWithChildren<{}>) {
    const ec = React.useContext(EditorContext)
    const [store] = React.useState(() => new LspDiagnosticsStore())

    useServerNotificationEffect(
        'textDocument/publishDiagnostics',
        (params: LeanPublishDiagnosticsParams) => store.onPublishDiagnostics(params),
        [store],
    )

    useClientNotificationEffect(
        'textDocument/didClose',
        (params: DidCloseTextDocumentParams) => store.onDidClose(params.textDocument.uri),
        [store],
    )

    useEvent(ec.events.serverRestarted, () => store.clear(), [store])

    return <LspDiagnosticsContext.Provider value={store}>{children}</LspDiagnosticsContext.Provider>
}

/** Subscribes to LSP diagnostics for `uri`, projecting through `select`.
 * When `uri` is not open, `select` is still given `[]`.
 * Preserves reference identity when the projected array is deeply equal to the previous one. */
export function useLspDiagnostics(
    uri: DocumentUri,
    select: (diags: LeanDiagnostic[]) => LeanDiagnostic[] = SELECT_ALL,
): LeanDiagnostic[] {
    const store = React.useContext(LspDiagnosticsContext)
    const cacheRef = React.useRef<{
        allDiags: LeanDiagnostic[]
        select: (diags: LeanDiagnostic[]) => LeanDiagnostic[]
        selectedDiags: LeanDiagnostic[]
    }>(undefined)
    const getSnapshot = () => {
        const allDiags = store.get(uri)
        const prev = cacheRef.current
        if (prev !== undefined && prev.allDiags === allDiags && prev.select === select) {
            return prev.selectedDiags
        }
        const next = select(allDiags)
        const selectedDiags = prev !== undefined && fastIsEqual(prev.selectedDiags, next) ? prev.selectedDiags : next
        cacheRef.current = { allDiags, select, selectedDiags }
        return selectedDiags
    }
    const subscribe = React.useCallback(
        (onStoreChange: () => void) => {
            const h = store.changed.on(onStoreChange, uri)
            return () => h.dispose()
        },
        [store, uri],
    )
    return React.useSyncExternalStore(subscribe, getSnapshot)
}
