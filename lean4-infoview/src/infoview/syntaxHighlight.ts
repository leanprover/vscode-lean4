import { createHighlighterCoreSync, HighlighterCore, LanguageRegistration, ThemeRegistrationRaw } from '@shikijs/core'
import { createJavaScriptRegexEngine } from '@shikijs/engine-javascript'
import * as React from 'react'
import languageConfiguration from '../../../vscode-lean4/language-configuration.json'
import lean4Grammar from '../../../vscode-lean4/syntaxes/lean4.json'

/* SETUP HIGHLIGHTER */

type HighlightKind =
    | 'lean-syntax-keyword'
    | 'lean-syntax-type'
    | 'lean-syntax-entity'
    | 'lean-syntax-constant'
    | 'lean-syntax-string'
    | 'lean-syntax-comment'
    | 'lean-syntax-invalid'
    | 'lean-syntax-bracket-1'
    | 'lean-syntax-bracket-2'
    | 'lean-syntax-bracket-3'
    | 'lean-syntax-bracket-unexpected'

/** Subset of {@link HighlightKind}s corresponding to nested brackets. */
const BRACKET_HIGHLIGHTS: HighlightKind[] = ['lean-syntax-bracket-1', 'lean-syntax-bracket-2', 'lean-syntax-bracket-3']

/** Bracket pairs from `vscode-lean4/language-configuration.json`.
 * Excludes pairs with
 * - multi-character openers (e.g. `` `( ``, `#[`, `@[`),
 *   whose bracket character is already covered by `()` / `[]`; and
 * - identical open and close characters, e.g. string literals (`""`).
 */
const BRACKET_PAIRS: [string, string][] = languageConfiguration.brackets.filter(
    ([open, close]) => open.length === 1 && close.length === 1 && open !== close,
) as [string, string][]

const BRACKET_OPEN_TO_CLOSE = new Map<string, string>(BRACKET_PAIRS)
const BRACKET_CLOSERS = new Set<string>(BRACKET_PAIRS.map(([, close]) => close))

/** Maps TextMate scopes emitted by the Lean 4 grammar to CSS Custom Highlight names.
 * Shiki accepts arbitrary non-hex `foreground` strings in theme rules,
 * and `codeToTokensBase` returns the highlight name directly in `tok.color`. */
const HIGHLIGHT_RULES: {
    name: HighlightKind
    scopes: string[]
}[] = [
    { name: 'lean-syntax-keyword', scopes: ['keyword', 'storage.modifier'] },
    { name: 'lean-syntax-type', scopes: ['storage.type'] },
    { name: 'lean-syntax-entity', scopes: ['entity.name'] },
    {
        name: 'lean-syntax-constant',
        scopes: ['constant.numeric', 'constant.language', 'constant.character.escape'],
    },
    { name: 'lean-syntax-string', scopes: ['string'] },
    { name: 'lean-syntax-comment', scopes: ['comment'] },
    { name: 'lean-syntax-invalid', scopes: ['invalid.illegal'] },
]

const HIGHLIGHT_NAMES = new Set<string>(HIGHLIGHT_RULES.map(r => r.name))

const SCOPE_THEME_NAME = 'lean-syntax-scopes'

const SCOPE_THEME: ThemeRegistrationRaw = {
    name: SCOPE_THEME_NAME,
    type: 'light',
    settings: HIGHLIGHT_RULES.map(r => ({
        scope: r.scopes,
        settings: { foreground: r.name },
    })),
}

/** Empty stub for `source.lean4.markdown`, included by `source.lean4`'s comment rules.
 * Without a registered target for that scope, `vscode-textmate` drops `dashComment` (`-- ...`).
 *
 * We do not highlight Lean-embedded Markdown in the InfoView. */
const LEAN4_MARKDOWN_LANG_STUB: LanguageRegistration = {
    name: 'lean4-markdown',
    scopeName: 'source.lean4.markdown',
    patterns: [],
    repository: {},
}

const LEAN4_LANG = {
    ...lean4Grammar,
    name: 'lean',
} as LanguageRegistration

let highlighterSingleton: HighlighterCore | undefined

/** Retrieve the module-level highlighter object.
 * It is constructed lazily on first call. */
function getHighlighter(): HighlighterCore {
    if (!highlighterSingleton) {
        highlighterSingleton = createHighlighterCoreSync({
            langs: [LEAN4_LANG, LEAN4_MARKDOWN_LANG_STUB],
            themes: [SCOPE_THEME],
            engine: createJavaScriptRegexEngine({ forgiving: true }),
        })
    }
    return highlighterSingleton
}

/* TOKENIZE AND COMPUTE HIGHLIGHTS */

interface SyntaxToken {
    start: number
    end: number
    highlight: HighlightKind
}

/** Tokenize a Lean 4 code string into sorted, non-overlapping highlight spans. */
function tokenizeLean(code: string): SyntaxToken[] {
    if (code.length === 0) return []
    const lines = getHighlighter().codeToTokensBase(code, {
        lang: 'lean',
        theme: SCOPE_THEME_NAME,
    })
    const tokens: SyntaxToken[] = []
    const bracketStack: { expectedClose: string; tokenIndex: number }[] = []

    for (const line of lines) {
        for (const tok of line) {
            if (tok.content.length === 0) continue
            if (tok.color && HIGHLIGHT_NAMES.has(tok.color)) {
                tokens.push({
                    start: tok.offset,
                    end: tok.offset + tok.content.length,
                    highlight: tok.color as HighlightKind,
                })
                continue
            }

            // Scan unhighlighted code (outside strings, comments, keywords, and entities)
            // for matching bracket pairs using a nesting stack.
            for (let i = 0; i < tok.content.length; i++) {
                const ch = tok.content[i]
                const closer = BRACKET_OPEN_TO_CLOSE.get(ch)
                if (closer !== undefined) {
                    // Choose one of three alternating bracket colors.
                    const levelHighlight = BRACKET_HIGHLIGHTS[bracketStack.length % BRACKET_HIGHLIGHTS.length]
                    bracketStack.push({ expectedClose: closer, tokenIndex: tokens.length })
                    tokens.push({
                        start: tok.offset + i,
                        end: tok.offset + i + 1,
                        highlight: levelHighlight,
                    })
                } else if (BRACKET_CLOSERS.has(ch)) {
                    let matchIdx = -1
                    for (let j = bracketStack.length - 1; j >= 0; j--) {
                        if (bracketStack[j].expectedClose === ch) {
                            matchIdx = j
                            break
                        }
                    }
                    if (matchIdx === -1) {
                        tokens.push({
                            start: tok.offset + i,
                            end: tok.offset + i + 1,
                            highlight: 'lean-syntax-bracket-unexpected',
                        })
                    } else {
                        for (let j = matchIdx + 1; j < bracketStack.length; j++) {
                            tokens[bracketStack[j].tokenIndex].highlight = 'lean-syntax-bracket-unexpected'
                        }
                        bracketStack.length = matchIdx
                        tokens.push({
                            start: tok.offset + i,
                            end: tok.offset + i + 1,
                            highlight: BRACKET_HIGHLIGHTS[matchIdx % BRACKET_HIGHLIGHTS.length],
                        })
                    }
                }
            }
        }
    }

    for (const unclosed of bracketStack) {
        tokens[unclosed.tokenIndex].highlight = 'lean-syntax-bracket-unexpected'
    }

    return tokens
}

interface HighlightSpan {
    highlight: HighlightKind
    startNode: Text
    startOffset: number
    endNode: Text
    endOffset: number
}

/** Walk {@link Text} descendants of {@link root} in the DOM,
 * tokenize their concatenated text as Lean 4,
 * and map each highlighted token to its {@link HighlightSpan}. */
function buildHighlightSpans(root: Node): HighlightSpan[] {
    const doc = root.ownerDocument
    if (!doc) return []

    interface TextNodeSpan {
        node: Text
        start: number
        end: number
    }

    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const textNodes: TextNodeSpan[] = []
    let offset = 0
    for (let current = walker.nextNode(); current !== null; current = walker.nextNode()) {
        const textNode = current as Text
        const len = textNode.data.length
        if (len === 0) continue
        textNodes.push({ node: textNode, start: offset, end: offset + len })
        offset += len
    }
    if (textNodes.length === 0) return []

    const fullText = textNodes.map(t => t.node.data).join('')
    const tokens = tokenizeLean(fullText)
    const spans: HighlightSpan[] = []

    let nodeIdx = 0
    for (const token of tokens) {
        while (nodeIdx < textNodes.length && textNodes[nodeIdx].end <= token.start) {
            nodeIdx++
        }
        if (nodeIdx >= textNodes.length) break
        const startEntry = textNodes[nodeIdx]

        let endIdx = nodeIdx
        while (endIdx < textNodes.length && textNodes[endIdx].end < token.end) {
            endIdx++
        }
        if (endIdx >= textNodes.length) break
        const endEntry = textNodes[endIdx]

        spans.push({
            highlight: token.highlight,
            startNode: startEntry.node,
            startOffset: token.start - startEntry.start,
            endNode: endEntry.node,
            endOffset: token.end - endEntry.start,
        })

        nodeIdx = endIdx
    }

    return spans
}

function staticRangeOfHighlightSpan(span: HighlightSpan): StaticRange {
    return new StaticRange({
        startContainer: span.startNode,
        startOffset: span.startOffset,
        endContainer: span.endNode,
        endOffset: span.endOffset,
    })
}

/* RENDER CSS HIGHLIGHTS */

/** How many vertical pixels above/below the viewport should also be highlighted.
 * The larger this is, the further users can scroll before unhighlighted text flashes. */
const VIEWPORT_OVERSCAN_PX = 200

function supportsRequiredApi(): boolean {
    return (
        typeof CSS !== 'undefined' &&
        'highlights' in CSS &&
        typeof Highlight !== 'undefined' &&
        typeof StaticRange !== 'undefined'
    )
}

function addHighlightRange(name: HighlightKind, range: AbstractRange): void {
    let highlight = CSS.highlights.get(name)
    if (!highlight) {
        highlight = new Highlight()
        CSS.highlights.set(name, highlight)
    }
    highlight.add(range)
}

function deleteHighlightRange(name: HighlightKind, range: AbstractRange): void {
    const highlight = CSS.highlights.get(name)
    if (!highlight) return
    highlight.delete(range)
    if (highlight.size === 0) {
        CSS.highlights.delete(name)
    }
}

function registerHighlights(spans: HighlightSpan[]): () => void {
    const ranges: [HighlightKind, StaticRange][] = spans.map(s => [s.highlight, staticRangeOfHighlightSpan(s)])
    for (const [name, range] of ranges) {
        addHighlightRange(name, range)
    }
    return () => {
        for (const [name, range] of ranges) {
            deleteHighlightRange(name, range)
        }
    }
}

function getClipAndScrollAncestors(
    root: HTMLElement,
    win: Window,
): { clipAncestors: HTMLElement[]; scrollAncestors: HTMLElement[] } {
    const clipAncestors: HTMLElement[] = []
    const scrollAncestors: HTMLElement[] = []
    const docEl = root.ownerDocument.documentElement
    const body = root.ownerDocument.body
    // Per CSS Overflow, `body`'s overflow propagates to the viewport when `<html>` has `overflow: visible`,
    // in which case `window` handles scrolling and `body` does not clip independently.
    const docStyle = win.getComputedStyle(docEl)
    const bodyPropagatesToViewport = docStyle.overflowX === 'visible' && docStyle.overflowY === 'visible'
    for (let el = root.parentElement; el && el !== docEl; el = el.parentElement) {
        if (el === body && bodyPropagatesToViewport) continue
        const oy = win.getComputedStyle(el).overflowY
        if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') {
            clipAncestors.push(el)
            scrollAncestors.push(el)
        } else if (oy === 'hidden' || oy === 'clip') {
            clipAncestors.push(el)
        }
    }
    return { clipAncestors, scrollAncestors }
}

/** Computes the half-open slice `[startIdx, endIdx)` of `spans` that are visible in the viewport
 * (plus the {@link VIEWPORT_OVERSCAN_PX} margin).
 * Relies on tokens being sorted in document order (monotonically non-decreasing vertical position).
 * Operates in `O(log spans.length)` rect probes. */
function computeVisibleSlice(
    root: HTMLElement,
    spans: HighlightSpan[],
    clipAncestors: HTMLElement[],
    win: Window,
): [number, number] {
    let top = 0
    let bottom = win.innerHeight
    for (const el of clipAncestors) {
        const r = el.getBoundingClientRect()
        if (r.top > top) top = r.top
        if (r.bottom < bottom) bottom = r.bottom
    }
    if (top >= bottom) return [0, 0]

    const visTop = top - VIEWPORT_OVERSCAN_PX
    const visBottom = bottom + VIEWPORT_OVERSCAN_PX

    const rootRect = root.getBoundingClientRect()
    if ((rootRect.width === 0 && rootRect.height === 0) || rootRect.bottom < visTop || rootRect.top > visBottom) {
        return [0, 0]
    }
    if (rootRect.top >= visTop && rootRect.bottom <= visBottom) {
        return [0, spans.length]
    }

    const probe = root.ownerDocument.createRange()
    const getRect = (i: number): DOMRect => {
        const s = spans[i]
        probe.setStart(s.startNode, s.startOffset)
        probe.setEnd(s.endNode, s.endOffset)
        return probe.getBoundingClientRect()
    }
    const isEmptyRect = (r: DOMRect): boolean => r.width === 0 && r.height === 0

    // Binary search over `[lo, hi)` while skipping tokens with empty DOMRects (0×0),
    // whose zero coordinates would otherwise misdirect the search when `visTop > 0`.
    const lowerBound = (start: number, pred: (r: DOMRect) => boolean): number => {
        let lo = start
        let hi = spans.length
        while (lo < hi) {
            const mid = Math.floor((lo + hi) / 2)
            let idx = mid
            let r = getRect(idx)
            while (isEmptyRect(r) && idx + 1 < hi) {
                idx++
                r = getRect(idx)
            }
            if (isEmptyRect(r)) {
                hi = mid
            } else if (pred(r)) {
                lo = idx + 1
            } else {
                hi = mid
            }
        }
        return lo
    }

    // First token whose bottom is at or below visTop.
    const startIdx = lowerBound(0, r => r.bottom < visTop)
    // First token at or after startIdx whose top is strictly below visBottom.
    const endIdx = lowerBound(startIdx, r => r.top <= visBottom)

    probe.collapse(true)
    return [startIdx, endIdx]
}

/** Registers the subset of `spans` currently intersecting the visible viewport
 * (and any scrollable/clipping ancestors such as tooltips),
 * updating incrementally on scroll/resize.
 * Returns a deregistration function. */
function registerVisibleHighlights(root: HTMLElement, spans: HighlightSpan[]): () => void {
    const win = root.ownerDocument.defaultView
    if (!win) return registerHighlights(spans)

    const { clipAncestors, scrollAncestors } = getClipAndScrollAncestors(root, win)
    const cachedRanges: (StaticRange | undefined)[] = new Array(spans.length)
    let activeStart = 0
    let activeEnd = 0

    const getRange = (i: number): StaticRange => {
        let r = cachedRanges[i]
        if (!r) {
            r = staticRangeOfHighlightSpan(spans[i])
            cachedRanges[i] = r
        }
        return r
    }

    const addInterval = (from: number, to: number): void => {
        for (let i = from; i < to; i++) {
            addHighlightRange(spans[i].highlight, getRange(i))
        }
    }

    const removeInterval = (from: number, to: number): void => {
        for (let i = from; i < to; i++) {
            const r = cachedRanges[i]
            if (r) deleteHighlightRange(spans[i].highlight, r)
        }
    }

    const applySlice = (nextStart: number, nextEnd: number): void => {
        if (nextStart === activeStart && nextEnd === activeEnd) return
        if (nextEnd <= activeStart || nextStart >= activeEnd) {
            removeInterval(activeStart, activeEnd)
            addInterval(nextStart, nextEnd)
        } else {
            if (nextStart > activeStart) removeInterval(activeStart, nextStart)
            if (nextEnd < activeEnd) removeInterval(nextEnd, activeEnd)
            if (nextStart < activeStart) addInterval(nextStart, activeStart)
            if (nextEnd > activeEnd) addInterval(activeEnd, nextEnd)
        }
        activeStart = nextStart
        activeEnd = nextEnd
    }

    const update = (): void => {
        const [nextStart, nextEnd] = computeVisibleSlice(root, spans, clipAncestors, win)
        applySlice(nextStart, nextEnd)
    }

    update()

    let rafId: number | undefined
    const scheduleUpdate = (): void => {
        if (rafId !== undefined) return
        rafId = win.requestAnimationFrame(() => {
            rafId = undefined
            update()
        })
    }

    win.addEventListener('scroll', scheduleUpdate, { passive: true })
    win.addEventListener('resize', scheduleUpdate, { passive: true })
    for (const el of scrollAncestors) {
        el.addEventListener('scroll', scheduleUpdate, { passive: true })
    }

    let resizeObserver: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
        // Record initial sizes so the mandatory initial ResizeObserver callback
        // does not schedule a redundant `update()` when nothing actually resized.
        const initialSizes = new Map<Element, [number, number]>()
        resizeObserver = new ResizeObserver(entries => {
            let changed = false
            for (const entry of entries) {
                const baseline = initialSizes.get(entry.target)
                if (baseline) {
                    initialSizes.delete(entry.target)
                    const r = entry.target.getBoundingClientRect()
                    if (Math.abs(r.width - baseline[0]) < 0.5 && Math.abs(r.height - baseline[1]) < 0.5) {
                        continue
                    }
                }
                changed = true
            }
            if (changed) scheduleUpdate()
        })
        const observe = (el: Element): void => {
            const r = el.getBoundingClientRect()
            initialSizes.set(el, [r.width, r.height])
            resizeObserver!.observe(el)
        }
        observe(root)
        for (const el of clipAncestors) {
            observe(el)
        }
    }

    return () => {
        if (rafId !== undefined) {
            win.cancelAnimationFrame(rafId)
            rafId = undefined
        }
        win.removeEventListener('scroll', scheduleUpdate)
        win.removeEventListener('resize', scheduleUpdate)
        for (const el of scrollAncestors) {
            el.removeEventListener('scroll', scheduleUpdate)
        }
        resizeObserver?.disconnect()
        applySlice(0, 0)
    }
}

/** Below this token count, register all highlights rather than only the visible ones. */
const VIEWPORT_TOKENS_THRESHOLD = 200

/** Highlights Lean 4 syntax in all DOM text descendants of `ref`
 * using the TextMate grammar in `vscode-lean4`.
 *
 * Highlighting is recomputed whenever the reference identity of `dep` changes.
 *
 * Uses `CSS.highlights` to style the text—the DOM is not modified.
 * Does nothing if `enabled` is `false`,
 * or if `CSS.highlights` is not supported by the browser.
 *
 * For large code blocks (over 200 tokens),
 * only visible ranges (overlapping the viewport) are registered in `CSS.highlights`. */
export function useSyntaxHighlighting(ref: React.RefObject<HTMLElement | null>, dep: unknown, enabled = true): void {
    React.useLayoutEffect(() => {
        if (!enabled || !supportsRequiredApi()) return
        const root = ref.current
        if (!root) return
        const spans = buildHighlightSpans(root)
        if (spans.length === 0) return
        if (spans.length <= VIEWPORT_TOKENS_THRESHOLD) {
            return registerHighlights(spans)
        }
        return registerVisibleHighlights(root, spans)
    }, [ref, dep, enabled])
}
