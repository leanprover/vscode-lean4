/* eslint-disable @typescript-eslint/no-namespace */
/* eslint-disable react-hooks/exhaustive-deps */
import * as React from 'react'
import type { DocumentUri, Position, Range, TextDocumentPositionParams } from 'vscode-languageserver-protocol'

import { isRpcError, RpcErrorCode } from '@leanprover/infoview-api'

import { EditorContext } from './contexts'
import { EventEmitter } from './event'

export function count<T>(xs: T[], p: (v: T) => boolean): number {
    let n = 0
    for (const x of xs) {
        if (p(x)) {
            n++
        }
    }
    return n
}

/** A document URI and a position in that document. */
export interface DocumentPosition extends Position {
    uri: DocumentUri
}

export namespace DocumentPosition {
    export function isEqual(p1: DocumentPosition, p2: DocumentPosition): boolean {
        return p1.uri === p2.uri && p1.line === p2.line && p1.character === p2.character
    }

    export function toTdpp(p: DocumentPosition): TextDocumentPositionParams {
        return { textDocument: { uri: p.uri }, position: { line: p.line, character: p.character } }
    }

    export function toString(p: DocumentPosition) {
        return `${p.uri}:${p.line + 1}:${p.character}`
    }
}

export namespace PositionHelpers {
    export function isLessThanOrEqual(p1: Position, p2: Position): boolean {
        return p1.line < p2.line || (p1.line === p2.line && p1.character <= p2.character)
    }
    export function isLessThan(p1: Position, p2: Position): boolean {
        return p1.line < p2.line || (p1.line === p2.line && p1.character < p2.character)
    }
}

export namespace RangeHelpers {
    export function contains(range: Range, pos: Position, ignoreCharacter?: boolean): boolean {
        if (!ignoreCharacter) {
            if (pos.line === range.start.line && pos.character < range.start.character) return false
            if (pos.line === range.end.line && pos.character > range.end.character) return false
        }
        return range.start.line <= pos.line && pos.line <= range.end.line
    }
}

// https://stackoverflow.com/questions/6234773/can-i-escape-html-special-chars-in-javascript
export function escapeHtml(s: string): string {
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;')
}

/** @deprecated (unused) */
export function colorizeMessage(goal: string): string {
    return goal
        .replace(/^([|⊢]) /gm, '<strong class="goal-vdash">$1</strong> ')
        .replace(/^(\d+ goals|1 goal)/gm, '<strong class="goal-goals">$1</strong>')
        .replace(/^(context|state):/gm, '<strong class="goal-goals">$1</strong>:')
        .replace(/^(case) /gm, '<strong class="goal-case">$1</strong> ')
        .replace(/^([^:\n< ][^:\n⊢{[(⦃]*) :/gm, '<strong class="goal-hyp">$1</strong> :')
}

export function basename(path: string): string {
    const bn = path.split(/[\\/]/).pop()
    if (bn) return bn
    else return ''
}

/**
 * A specialization of {@link React.useEffect} which executes `f` with the event data
 * whenever `ev` fires.
 * If `key` is provided, `f` is only invoked on events fired with that key.
 */
export function useEvent<E, K>(
    ev: EventEmitter<E, K>,
    f: (_: E) => void,
    dependencies?: React.DependencyList,
    key?: K,
): void {
    React.useEffect(() => {
        const h = ev.on(f, key)
        return () => h.dispose()
    }, dependencies)
}

/**
 * A piece of React {@link React.useState} which returns the data that `ev` most recently fired with.
 * If `f` is provided, the data is mapped through `f` first. */
export function useEventResult<E, K>(ev: EventEmitter<E, K>): E | undefined
export function useEventResult<E, K, T>(ev: EventEmitter<E, K>, f: (newVal: E) => T): T | undefined
export function useEventResult<E, K, T>(ev: EventEmitter<E, K>, f?: (_: E) => T): T | undefined {
    const fn: (_: E) => T = f ?? (x => x as any)
    const [s, setS] = React.useState<T | undefined>(ev.current ? fn(ev.current) : undefined)
    useEvent<E, K>(ev, newV => setS(newV ? fn(newV) : undefined))
    return s
}

export function useServerNotificationEffect<T>(
    method: string,
    f: (params: T) => void,
    deps?: React.DependencyList,
): void {
    const ec = React.useContext(EditorContext)
    React.useEffect(() => {
        void ec.api.subscribeServerNotifications(method).catch(ex => {
            console.error(`Failed subscribing to server notification '${method}': ${ex}`)
        })
        const h = ec.events.gotServerNotification.on(([thisMethod, params]: [string, T]) => {
            if (thisMethod !== method) return
            f(params)
        })
        return () => {
            h.dispose()
            void ec.api.unsubscribeServerNotifications(method)
        }
    }, deps)
}

/**
 * Returns the same tuple as `setState` such that whenever a server notification with `method`
 * arrives at the editor, the state will be updated according to `f`.
 */
export function useServerNotificationState<S, T>(
    method: string,
    initial: S,
    f: (params: T) => Promise<(state: S) => S>,
    deps?: React.DependencyList,
): [S, React.Dispatch<React.SetStateAction<S>>] {
    const [s, setS] = React.useState<S>(initial)

    useServerNotificationEffect(method, (params: T) => void f(params).then(g => setS(g)), deps)

    return [s, setS]
}

export function useClientNotificationEffect<T>(
    method: string,
    f: (params: T) => void,
    deps?: React.DependencyList,
): void {
    const ec = React.useContext(EditorContext)
    React.useEffect(() => {
        void ec.api.subscribeClientNotifications(method).catch(ex => {
            console.error(`Failed subscribing to client notification '${method}': ${ex}`)
        })
        const h = ec.events.sentClientNotification.on(([thisMethod, params]: [string, T]) => {
            if (thisMethod !== method) return
            f(params)
        })
        return () => {
            h.dispose()
            void ec.api.unsubscribeClientNotifications(method)
        }
    }, deps)
}

/**
 * Like {@link useServerNotificationState} but for client->server notifications sent by the editor.
 */
export function useClientNotificationState<S, T>(
    method: string,
    initial: S,
    f: (state: S, params: T) => S,
    deps?: React.DependencyList,
): [S, React.Dispatch<React.SetStateAction<S>>] {
    const [s, setS] = React.useState<S>(initial)

    useClientNotificationEffect(
        method,
        (params: T) => {
            setS(state => f(state, params))
        },
        deps,
    )

    return [s, setS]
}

/** Useful for controlling {@link usePausableState} from child components. */
export interface PausableProps {
    isPaused: boolean
    setPaused: React.Dispatch<React.SetStateAction<boolean>>
}

/**
 * Returns `[{ isPaused, setPaused }, tPausable, tRef]` s.t.
 * - `[isPaused, setPaused]` are the paused status state
 * - for as long as `isPaused` is set, `tPausable` holds its initial value (the `t` passed before pausing)
 *   rather than updates with changes to `t`.
 * - `tRef` can be used to overwrite the paused state
 *
 * To pause child components, `startPaused` can be passed in their props.
 */
export function usePausableState<T>(startPaused: boolean, t: T): [PausableProps, T, React.RefObject<T>] {
    const [isPaused, setPaused] = React.useState<boolean>(startPaused)
    const old = React.useRef<T>(t)
    if (!isPaused) old.current = t
    return [{ isPaused, setPaused }, old.current, old]
}

export type Keyed<T> = T & { key: string }

/**
 * Adds a unique `key` property to each element in `elems` using
 * the values of (possibly non-injective) `getId`.
 */
export function addUniqueKeys<T>(elems: T[], getId: (el: T) => string): Keyed<T>[] {
    const keys: { [key: string]: number } = {}
    return elems.map(el => {
        const id = getId(el)
        keys[id] = (keys[id] || 0) + 1
        return { key: `${id}:${keys[id]}`, ...el }
    })
}

export interface LogicalDomElement {
    contains(el: Node): boolean
}

export interface LogicalDomStorage {
    /** Registers a descendant in the logical DOM.
     * Returns a function which disposes of the registration. */
    registerDescendant(el: LogicalDomElement): () => void
}

export const LogicalDomContext = React.createContext<LogicalDomStorage>({ registerDescendant: () => () => {} })

/** Suppose a component B appears as a React descendant of the component A. For layout reasons,
 * we sometimes don't want B to appear as a descendant of A in the DOM, so we use `createPortal`.
 * We may still however want to carry out `contains` checks as if B were there, i.e. according to
 * the React tree structure rather than the DOM structure. While React already correctly propagates
 * DOM events up the React tree, other functionality such as `contains` is not provided. We provide
 * it in this hook.
 *
 * Accepts a ref to the observed {@link HTMLElement} (A in the example). Returns:
 * - a {@link LogicalDomElement} which provides `contains` checks for that {@link HTMLElement}; and
 * - a {@link LogicalDomStorage} which MUST be passed to a {@link LogicalDomContext} enclosing
 *   the observed {@link HTMLElement}.
 *
 * Additionally, any component which introduces a portal MUST call `registerDescendant` in the
 * {@link LogicalDomContext} with a ref to the portalled component (B in the example). */
export function useLogicalDomObserver(
    elt: React.RefObject<HTMLElement | null>,
): [LogicalDomElement, LogicalDomStorage] {
    const parentCtx = React.useContext(LogicalDomContext)
    const descendants = React.useRef<Set<LogicalDomElement>>(new Set())

    // Provides a `contains` check for the children only, but not the observed element.
    // We pass this to the parent context under the assumption that its own DOM-based
    // `contains` check already includes the observed element.
    const logicalChildrenElt = React.useMemo(
        () => ({
            contains: (e: Node) => {
                for (const d of descendants.current) {
                    if (d.contains(e)) return true
                }
                return false
            },
        }),
        [],
    )

    React.useEffect(() => parentCtx.registerDescendant(logicalChildrenElt), [parentCtx, logicalChildrenElt])

    const logicalElt = React.useMemo(
        () => ({
            contains: (e: Node) => {
                if (!elt.current) return false
                if (elt.current.contains(e)) return true
                return logicalChildrenElt.contains(e)
            },
        }),
        [elt, logicalChildrenElt],
    )

    const registerDescendant = React.useCallback((el: LogicalDomElement) => {
        descendants.current.add(el)
        return () => {
            descendants.current.delete(el)
        }
    }, [])

    return [logicalElt, React.useMemo(() => ({ registerDescendant }), [registerDescendant])]
}

/**
 * An effect which calls `onClickOutside` whenever an element not logically descending from `ld`
 * (see {@link useLogicalDomObserver}) is clicked. Note that `onClickOutside` is not called on clicks
 * on the scrollbar since these should usually not impact the app's state.
 * `isActive` controls whether the `onClickOutside` handler is active. This can be useful for performance,
 * since having lots of `onClickOutside` handlers when they are not needed can be expensive.
 */
export function useOnClickOutside(
    ld: LogicalDomElement,
    onClickOutside: (_: PointerEvent) => void,
    isActive: boolean = true,
) {
    React.useEffect(() => {
        if (!isActive) {
            return
        }
        const onClickAnywhere = (e: PointerEvent) => {
            if (e.target instanceof Node && !ld.contains(e.target)) {
                if (e.target instanceof Element && e.target.tagName === 'HTML') {
                    // then user might be clicking in a scrollbar, otherwise
                    // e.target would be a tag other than 'HTML'
                } else onClickOutside(e)
            }
        }

        document.addEventListener('pointerdown', onClickAnywhere)
        return () => document.removeEventListener('pointerdown', onClickAnywhere)
    }, [ld, onClickOutside, isActive])
}

/** Sends an exception object to a throwable error.
 * Maps JSON Rpc errors to throwable errors.
 */
export function mapRpcError(err: unknown): Error {
    if (isRpcError(err)) {
        return new Error(`Rpc error: ${RpcErrorCode[err.code]}: ${err.message}`)
    } else if (!(err instanceof Error)) {
        return new Error(`Unrecognised error ${JSON.stringify(err)}`)
    } else {
        return err
    }
}

/** Catch handler for RPC methods that just returns undefined if the method is not found.
 * This is useful for compatibility with versions of Lean that do not yet have the given RPC method.
 */
export function discardMethodNotFound(e: unknown): undefined {
    if (isRpcError(e) && e.code === RpcErrorCode.MethodNotFound) {
        return undefined
    } else {
        throw e
    }
}

export type AsyncResponse<T> = { state: 'resolved'; value: T } | { state: 'rejected'; error: unknown }

export type AsyncState<T> = { state: 'loading' } | AsyncResponse<T>

export type AsyncWithTriggerState<T> = { state: 'notStarted' } | AsyncState<T>

/** Return `true` if `deps` have changed since the last render,
 * and `false` otherwise, in particular during the first render.
 *
 * Must be used at the top-level like other React hooks. */
function useDepsChanged(deps: React.DependencyList): boolean {
    const prev = React.useRef(deps)
    if (prev.current.length === deps.length && prev.current.every((d, i) => Object.is(d, deps[i]))) {
        return false
    }
    prev.current = deps
    return true
}

/** On first render, as well as whenever the deps have changed,
 * this React hook returns `{ state: 'notStarted' }`
 * as well as a *trigger* function with a fresh object identity.
 * The trigger function maintains its object identity
 * when the deps remain unchanged.
 *
 * The trigger function can then be called in order to run `fn`,
 * updating the state with `fn`'s outputs when the promise resolves.
 * Such an update ensures a fresh render (by updating the React state).
 * The trigger is a no-op if the state is already `loading` or `resolved`,
 * but does launch `fn` again if the state is `rejected`.
 *
 * `fn` receives an `AbortSignal` that is aborted
 * whenever the output of `fn` is no longer needed
 * because the deps have changed.
 *
 * `useAsyncWithTrigger` prevents race conditions
 * when requests resolve in a different order
 * to that which they were triggered in:
 *
 * - Initial deps are, say, line=42.
 * - Trigger called, Request 1 is sent.
 * - Deps change to line=90, new trigger called, Request 2 is sent.
 * - Request 2 returns with diags=[].
 * - Request 1 returns with diags=['error'].
 *
 * Without `useAsyncWithTrigger` we would now return the diagnostics for line 42
 * even though we're at line 90.
 *
 * Must be used at the top-level like other React hooks. */
export function useAsyncWithTrigger<T>(
    fn: (_: AbortSignal) => Promise<T>,
    deps: React.DependencyList = [],
): [AsyncWithTriggerState<T>, () => Promise<void>] {
    const asyncState = React.useRef<AsyncWithTriggerState<T>>({ state: 'notStarted' })
    // A monotonically increasing counter.
    const requestId = React.useRef(0)
    // Called whenever the current request, if still in-flight, has become redundant.
    const abortFn = React.useRef(() => {})
    // Invoked whenever `asyncState.current` is assigned outside of the render function.
    // Triggers a React update.
    const [, forceUpdate] = React.useReducer(x => x + 1, 0)

    // Abort ongoing requests on unmount.
    React.useEffect(() => {
        return () => {
            abortFn.current()
        }
    }, [])

    const trigger = React.useCallback(async () => {
        if (asyncState.current.state === 'loading' || asyncState.current.state === 'resolved') return

        asyncState.current = { state: 'loading' }
        forceUpdate()

        const ac = new AbortController()
        abortFn.current = () => {
            ac.abort()
        }

        const thisId = requestId.current
        const onResponse = (state: AsyncWithTriggerState<T>) => {
            if (requestId.current === thisId) {
                asyncState.current = state
                forceUpdate()
            }
        }

        return fn(ac.signal).then(
            value => onResponse({ state: 'resolved', value }),
            error => onResponse({ state: 'rejected', error }),
        )
    }, deps)

    // Checking deps and setting `asyncState` during rendering
    // means that we return the `notStarted` state on the current render.
    // With `useEffect`, it would be returned on the next render.
    const depsChanged = useDepsChanged(deps)
    if (depsChanged) {
        asyncState.current = { state: 'notStarted' }
        requestId.current += 1
        abortFn.current()
    }
    return [asyncState.current, trigger]
}

/** Like {@link useAsyncWithTrigger},
 * but instead of returning a callable trigger
 * it automatically triggers an update and returns `{ state: 'loading' }`
 * whenever the deps change. */
export function useAsync<T>(fn: (_: AbortSignal) => Promise<T>, deps: React.DependencyList = []): AsyncState<T> {
    const [state, trigger] = useAsyncWithTrigger(fn, deps)
    if (state.state === 'notStarted') {
        void trigger()
        return { state: 'loading' }
    } else {
        return state
    }
}

/** Like {@link useAsync} but never transitions from `resolved` to `loading`
 * by internally storing the latest `resolved` state
 * and continuing to return it while an update is in flight.
 * The lower amount of re-renders tends to be less visually jarring.
 *
 * This does transition from `rejected` to `loading`:
 * past `rejected` states are not stored. */
export function useAsyncPersistent<T>(
    fn: (_: AbortSignal) => Promise<T>,
    deps: React.DependencyList = [],
): AsyncState<T> {
    const latestRef = React.useRef<AsyncState<T>>(undefined)
    const state = useAsync(fn, deps)
    if (state.state === 'resolved') {
        latestRef.current = state
    }
    if (state.state === 'rejected') {
        latestRef.current = undefined
    }
    if (state.state === 'loading' && latestRef.current !== undefined) {
        return latestRef.current
    }
    return state
}

export function isAnyTextSelected(): boolean {
    const s = window.getSelection()
    return s !== null && !s.isCollapsed
}

export function preventClickOnTextSelection(e: React.MouseEvent<HTMLElement, MouseEvent>) {
    if (isAnyTextSelected()) {
        e.preventDefault()
        return true
    }
    return false
}

export function withPreventedClickOnTextSelection(
    f: React.MouseEventHandler<HTMLElement>,
): React.MouseEventHandler<HTMLElement> {
    return e => {
        const isPrevented = preventClickOnTextSelection(e)
        if (isPrevented) {
            return
        }
        f(e)
    }
}

export function preventDoubleClickTextSelection(e: React.MouseEvent<HTMLElement, MouseEvent>): boolean {
    if (e.detail > 1) {
        e.preventDefault()
        return true
    }
    return false
}

export type AbortableAsyncResponse<T> = AsyncResponse<T> | 'aborted'

export class AsyncDebouncer<T> {
    private inFlight: AbortController | undefined
    private debounceTimer: number | undefined
    private waiters: { resolve: (_: AbortableAsyncResponse<T>) => void; waitForResponse: boolean }[] = []

    /** Schedules the request {@link fn} to be made after a debounce period.
     * Returns:
     * - the output of {@link fn} if no later request caused this one to be aborted;
     * - `'aborted'` if another request is made before {@link fn}
     *   has responded and {@link waitForResponse} was unset,
     *   or if {@link dispose} is called;
     * - the output of the first subsequent non-aborted request
     *   if {@link waitForResponse} was set.
     *
     * Prior requests still in their debounce period are aborted:
     * their {@link fn} is never run.
     * Prior requests that passed their debounce period (so are in-flight)
     * are aborted via their {@link AbortSignal},
     * except if {@link reuseInFlight} is set. */
    schedule = (
        /** Invoked after the debounce period. */
        fn: (signal: AbortSignal) => Promise<T>,
        /** Time in milliseconds to wait before invoking {@link fn}. */
        debounceMs: number,
        /** If `true` and a prior request is already in flight,
         * waits for that request's response instead of scheduling a new one. */
        reuseInFlight = false,
        /** If `true`, this call only returns `'aborted'` on {@link dispose};
         * if superseded by another request,
         * it returns the response to the first subsequent non-aborted request instead. */
        waitForResponse = false,
    ) =>
        new Promise<AbortableAsyncResponse<T>>(resolve => {
            if (reuseInFlight && this.inFlight) {
                this.waiters.push({ resolve, waitForResponse })
                return
            }
            this.cancel(false)
            this.waiters.push({ resolve, waitForResponse })
            if (debounceMs <= 0) {
                void this.run(fn)
            } else {
                this.debounceTimer = window.setTimeout(() => {
                    this.debounceTimer = undefined
                    void this.run(fn)
                }, debounceMs)
            }
        })

    dispose = (): void => {
        this.cancel(true)
    }

    private cancel(disposing: boolean): void {
        if (this.debounceTimer !== undefined) {
            window.clearTimeout(this.debounceTimer)
            this.debounceTimer = undefined
        }
        if (this.inFlight !== undefined) {
            this.inFlight.abort()
            this.inFlight = undefined
        }
        const prevWaiters = this.waiters
        this.waiters = []
        for (const w of prevWaiters) {
            if (!disposing && w.waitForResponse) {
                this.waiters.push(w)
            } else {
                w.resolve('aborted')
            }
        }
    }

    private resolveWaiters(resp: AbortableAsyncResponse<T>) {
        const prevWaiters = this.waiters
        this.waiters = []
        for (const w of prevWaiters) w.resolve(resp)
    }

    private async run(fn: (signal: AbortSignal) => Promise<T>): Promise<void> {
        const ac = new AbortController()
        this.inFlight = ac

        try {
            const value = await fn(ac.signal)
            if (ac.signal.aborted) return
            this.inFlight = undefined
            this.resolveWaiters({ state: 'resolved', value })
        } catch (error) {
            if (ac.signal.aborted) return
            this.inFlight = undefined
            this.resolveWaiters({ state: 'rejected', error })
        }
    }
}
