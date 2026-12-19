import type { ColorTheme, ColorThemeKind } from '@leanprover/infoview-api'
import {
    createHighlighterCoreSync,
    HighlighterCore,
    LanguageRegistration,
    ThemeRegistrationAny,
    ThemeRegistrationRaw,
} from '@shikijs/core'
import { createJavaScriptRegexEngine } from '@shikijs/engine-javascript'
import { FontStyle } from '@shikijs/vscode-textmate'
import * as React from 'react'
import languageConfiguration from '../../../vscode-lean4/language-configuration.json'
import lean4Grammar from '../../../vscode-lean4/syntaxes/lean4.json'
import darkTheme from './themes/dark'
import highContrastTheme from './themes/high-contrast'
import highContrastLightTheme from './themes/high-contrast-light'
import lightTheme from './themes/light'

/* CONSTANTS */

function supportsRequiredApi(): boolean {
    return (
        typeof CSS !== 'undefined' &&
        'highlights' in CSS &&
        typeof Highlight !== 'undefined' &&
        typeof StaticRange !== 'undefined' &&
        typeof CSSStyleSheet === 'function' &&
        typeof CSSStyleSheet.prototype.replaceSync === 'function' &&
        typeof document !== 'undefined' &&
        'adoptedStyleSheets' in document
    )
}

type BracketKind = 'bracket-1' | 'bracket-2' | 'bracket-3' | 'bracket-unexpected'

/** Subset of {@link BracketKind}s corresponding to expected brackets. */
const VALID_BRACKET_KINDS: BracketKind[] = ['bracket-1', 'bracket-2', 'bracket-3']

const BRACKET_CSS_SPECS: Record<BracketKind, { themeColorKey: string; cssVar: string }> = {
    'bracket-1': {
        themeColorKey: 'editorBracketHighlight.foreground1',
        cssVar: '--vscode-editorBracketHighlight-foreground1',
    },
    'bracket-2': {
        themeColorKey: 'editorBracketHighlight.foreground2',
        cssVar: '--vscode-editorBracketHighlight-foreground2',
    },
    'bracket-3': {
        themeColorKey: 'editorBracketHighlight.foreground3',
        cssVar: '--vscode-editorBracketHighlight-foreground3',
    },
    'bracket-unexpected': {
        themeColorKey: 'editorBracketHighlight.unexpectedBracket.foreground',
        cssVar: '--vscode-editorBracketHighlight-unexpectedBracket-foreground',
    },
}

/** Default VS Code `editorBracketHighlight.*` colors for each bundled theme variant. */
const BUILTIN_BRACKET_COLORS: Record<ColorThemeKind, Record<BracketKind, string>> = {
    light: {
        'bracket-1': '#0431fa',
        'bracket-2': '#319331',
        'bracket-3': '#7b3814',
        'bracket-unexpected': 'rgba(255, 18, 18, 0.8)',
    },
    dark: {
        'bracket-1': '#ffd700',
        'bracket-2': '#da70d6',
        'bracket-3': '#179fff',
        'bracket-unexpected': 'rgba(255, 18, 18, 0.8)',
    },
    'high-contrast': {
        'bracket-1': '#ffd700',
        'bracket-2': '#da70d6',
        'bracket-3': '#87cefa',
        'bracket-unexpected': '#ff3232',
    },
    'high-contrast-light': {
        'bracket-1': '#0431fa',
        'bracket-2': '#319331',
        'bracket-3': '#7b3814',
        'bracket-unexpected': '#b5200d',
    },
}

/** Compute CSS color values for bracket pairs for `theme`.
 * Uses VS Code's `--vscode-editorBracketHighlight-*` CSS variables when set,
 * otherwise falling back to `theme.colors` (for custom themes) or VS Code's bundled theme defaults. */
function resolveBracketColors(theme: ColorTheme, resolvedType: 'light' | 'dark'): Record<BracketKind, string> {
    const defaults = typeof theme === 'string' ? BUILTIN_BRACKET_COLORS[theme] : BUILTIN_BRACKET_COLORS[resolvedType]
    const themeColors = typeof theme === 'string' ? undefined : theme.colors
    const colorOf = (kind: BracketKind): string => {
        const { themeColorKey, cssVar } = BRACKET_CSS_SPECS[kind]
        const fallback = themeColors?.[themeColorKey] || defaults[kind]
        return `var(${cssVar}, ${fallback})`
    }
    return {
        'bracket-1': colorOf('bracket-1'),
        'bracket-2': colorOf('bracket-2'),
        'bracket-3': colorOf('bracket-3'),
        'bracket-unexpected': colorOf('bracket-unexpected'),
    }
}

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

/** `StandardTokenType.Other` from `@shikijs/vscode-textmate` (not exported). */
const STANDARD_TOKEN_TYPE_OTHER = 0

function hasFontStyleFlag(fontStyle: number | undefined, flag: FontStyle): boolean {
    // eslint-disable-next-line no-bitwise
    return fontStyle !== undefined && (fontStyle & flag) !== 0
}

const BUILTIN_THEMES: Record<ColorThemeKind, ThemeRegistrationRaw> = {
    light: lightTheme,
    dark: darkTheme,
    'high-contrast': highContrastTheme,
    'high-contrast-light': highContrastLightTheme,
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

/* CSS CUSTOM HIGHLIGHTS */

function addHighlightRange(name: string, range: AbstractRange): void {
    let highlight = CSS.highlights.get(name)
    if (!highlight) {
        highlight = new Highlight()
        CSS.highlights.set(name, highlight)
    }
    highlight.add(range)
}

function deleteHighlightRange(name: string, range: AbstractRange): void {
    const highlight = CSS.highlights.get(name)
    if (!highlight) return
    highlight.delete(range)
    if (highlight.size === 0) {
        CSS.highlights.delete(name)
    }
}

const TOKEN_HIGHLIGHT_PREFIX = 'lean-syntax-t-'

function hasActiveTokenHighlights(): boolean {
    for (const key of CSS.highlights.keys()) {
        if (key.startsWith(TOKEN_HIGHLIGHT_PREFIX)) return true
    }
    return false
}

/* HIGHLIGHTER AND CSS STATE */

interface LoadedTheme {
    input: ThemeRegistrationAny
    name: string
    defaultFg: string
    bracketColors: Record<BracketKind, string>
}

class HighlightingState {
    readonly highlighter: HighlighterCore

    /** Used to style CSS Custom Highlights with the loaded theme. */
    private readonly cssSheet: CSSStyleSheet
    /** Maps each style string (e.g. `color:#ff7b72;`) to its unique CSS Custom Highlight name. */
    private readonly cssRules = new Map<string, string>()

    private loadedTheme: LoadedTheme | undefined
    private nextThemeSlot = 0

    constructor() {
        this.highlighter = createHighlighterCoreSync({
            langs: [LEAN4_LANG, LEAN4_MARKDOWN_LANG_STUB],
            themes: [],
            engine: createJavaScriptRegexEngine({ forgiving: true }),
        })
        this.cssSheet = new CSSStyleSheet()
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.cssSheet]
    }

    /** Ensure `theme` is loaded into the highlighter and its stylesheet is active.
     * Return the loaded theme metadata. */
    ensureThemeLoaded(theme: ColorTheme): LoadedTheme {
        if (!document.adoptedStyleSheets.includes(this.cssSheet)) {
            document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.cssSheet]
        }
        const inputTheme = typeof theme === 'string' ? BUILTIN_THEMES[theme] : theme
        if (!this.loadedTheme || inputTheme !== this.loadedTheme.input) {
            // Alternate between two internal names so that Shiki's TextMate registry
            // always sees a theme-name change
            // (reloading under the active name is a no-op in `@shikijs/primitive`).
            const nextSlot = 1 - this.nextThemeSlot
            const slotName = `__custom_${nextSlot}`
            const rules = inputTheme.settings ?? inputTheme.tokenColors ?? []
            const raw: ThemeRegistrationRaw = {
                ...inputTheme,
                name: slotName,
                // Clone `settings` because Shiki's `normalizeTheme` mutates it in-place.
                settings: [...rules],
            }
            this.highlighter.loadThemeSync(raw)
            const resolved = this.highlighter.getTheme(slotName)
            this.loadedTheme = {
                input: inputTheme,
                name: slotName,
                defaultFg: resolved.fg.toLowerCase(),
                bracketColors: resolveBracketColors(theme, resolved.type),
            }
            this.nextThemeSlot = nextSlot

            // When switching themes globally, React runs all effect cleanups before new setups,
            // so `CSS.highlights` holds no token highlights and stale rules can be cleared cleanly.
            if (!hasActiveTokenHighlights()) {
                this.cssRules.clear()
                this.cssSheet.replaceSync('')
            }
        }
        return this.loadedTheme
    }

    /** Return a CSS Custom Highlight name styled with `color` and supported `fontStyle` flags
     * (inserting a `:root::highlight(...)` rule into {@link cssSheet} if needed),
     * or `undefined` if the token matches the theme's default foreground style. */
    resolveCssHighlight(color: string | undefined, fontStyle: FontStyle | undefined): string | undefined {
        const defaultFg = this.loadedTheme?.defaultFg
        const hasCustomColor = color !== undefined && color.toLowerCase() !== defaultFg

        // (`Italic` and `Bold` are not supported by the CSS Custom Highlight API.)
        const underline = hasFontStyleFlag(fontStyle, FontStyle.Underline)
        const strikethrough = hasFontStyleFlag(fontStyle, FontStyle.Strikethrough)
        if (!hasCustomColor && !underline && !strikethrough) return undefined

        let cssBody = ''
        if (hasCustomColor) cssBody += `color:${color};`
        if (underline && strikethrough) cssBody += 'text-decoration:underline line-through;'
        else if (underline) cssBody += 'text-decoration:underline;'
        else if (strikethrough) cssBody += 'text-decoration:line-through;'

        let name = this.cssRules.get(cssBody)
        if (!name) {
            const nextName = `${TOKEN_HIGHLIGHT_PREFIX}${this.cssRules.size}`
            // Rules are only attached to `:root` (`<html>`).
            // This avoids potentially expensive CSS computations on child elements.
            // Children nevertheless inherit the styles, applying to `CSS.highlights` ranges.
            this.cssSheet.insertRule(`:root::highlight(${nextName}){${cssBody}}`, this.cssSheet.cssRules.length)
            this.cssRules.set(cssBody, nextName)
            name = nextName
        }
        return name
    }
}

let highlighterState: HighlightingState | undefined

/** Retrieve the module-level highlighter state.
 * It is constructed lazily on first call. */
function getHighlighterState(): HighlightingState {
    if (!highlighterState) {
        highlighterState = new HighlightingState()
    }
    return highlighterState
}

/* TOKENIZE AND COMPUTE HIGHLIGHTS */

interface SyntaxToken {
    start: number
    end: number
    highlight: string
}

/** Tokenize a Lean 4 code string into sorted, non-overlapping highlight spans. */
function tokenizeLean(code: string, theme: ColorTheme): SyntaxToken[] {
    if (code.length === 0) return []
    const state = getHighlighterState()
    const loadedTheme = state.ensureThemeLoaded(theme)
    const lines = state.highlighter.codeToTokensBase(code, {
        lang: 'lean',
        theme: loadedTheme.name,
        includeExplanation: 'tokenType',
    })
    const tokens: SyntaxToken[] = []
    const bracketStack: { expectedClose: string; tokenIndex: number }[] = []

    const bracketHighlight = (kind: BracketKind): string => {
        const name = state.resolveCssHighlight(loadedTheme.bracketColors[kind], undefined)
        if (!name) throw new Error(`Failed to resolve bracket highlight for ${kind}`)
        return name
    }

    const pushBracket = (offset: number, ch: string): boolean => {
        const closer = BRACKET_OPEN_TO_CLOSE.get(ch)
        if (closer !== undefined) {
            // Choose one of three alternating bracket colors.
            const kind = VALID_BRACKET_KINDS[bracketStack.length % VALID_BRACKET_KINDS.length]
            bracketStack.push({ expectedClose: closer, tokenIndex: tokens.length })
            tokens.push({
                start: offset,
                end: offset + 1,
                highlight: bracketHighlight(kind),
            })
            return true
        }
        if (BRACKET_CLOSERS.has(ch)) {
            let matchIdx = -1
            for (let j = bracketStack.length - 1; j >= 0; j--) {
                if (bracketStack[j].expectedClose === ch) {
                    matchIdx = j
                    break
                }
            }
            if (matchIdx === -1) {
                tokens.push({
                    start: offset,
                    end: offset + 1,
                    highlight: bracketHighlight('bracket-unexpected'),
                })
            } else {
                for (let j = matchIdx + 1; j < bracketStack.length; j++) {
                    tokens[bracketStack[j].tokenIndex].highlight = bracketHighlight('bracket-unexpected')
                }
                bracketStack.length = matchIdx
                tokens.push({
                    start: offset,
                    end: offset + 1,
                    highlight: bracketHighlight(VALID_BRACKET_KINDS[matchIdx % VALID_BRACKET_KINDS.length]),
                })
            }
            return true
        }
        return false
    }

    for (const line of lines) {
        for (const tok of line) {
            if (tok.content.length === 0) continue
            const tokHighlight = state.resolveCssHighlight(tok.color, tok.fontStyle)

            // Do not scan for brackets inside comments, strings (including interpolated strings),
            // or regexes (`tok.type !== StandardTokenType.Other`).
            if (tok.type !== undefined && tok.type !== STANDARD_TOKEN_TYPE_OTHER) {
                if (tokHighlight) {
                    tokens.push({
                        start: tok.offset,
                        end: tok.offset + tok.content.length,
                        highlight: tokHighlight,
                    })
                }
                continue
            }

            // Scan non-string/non-comment code for matching bracket pairs.
            let segStart = 0
            for (let i = 0; i < tok.content.length; i++) {
                const ch = tok.content[i]
                if (BRACKET_OPEN_TO_CLOSE.has(ch) || BRACKET_CLOSERS.has(ch)) {
                    if (tokHighlight && i > segStart) {
                        tokens.push({
                            start: tok.offset + segStart,
                            end: tok.offset + i,
                            highlight: tokHighlight,
                        })
                    }
                    pushBracket(tok.offset + i, ch)
                    segStart = i + 1
                }
            }
            if (tokHighlight && segStart < tok.content.length) {
                tokens.push({
                    start: tok.offset + segStart,
                    end: tok.offset + tok.content.length,
                    highlight: tokHighlight,
                })
            }
        }
    }

    for (const unclosed of bracketStack) {
        tokens[unclosed.tokenIndex].highlight = bracketHighlight('bracket-unexpected')
    }

    return tokens
}

interface HighlightSpan {
    highlight: string
    startNode: Text
    startOffset: number
    endNode: Text
    endOffset: number
}

/** Walk {@link Text} descendants of {@link root} in the DOM,
 * tokenize their concatenated text as Lean 4,
 * and map each highlighted token to its {@link HighlightSpan}. */
function buildHighlightSpans(root: Node, theme: ColorTheme): HighlightSpan[] {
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
    const tokens = tokenizeLean(fullText, theme)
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

function registerHighlights(spans: HighlightSpan[]): () => void {
    const ranges: [string, StaticRange][] = spans.map(s => [s.highlight, staticRangeOfHighlightSpan(s)])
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
 * Highlighting is recomputed whenever the reference identity of `dep` or `theme` changes.
 *
 * Uses `CSS.highlights` and `CSSStyleSheet`s to style the text—the DOM is not modified.
 * Does nothing if `enabled` is `false`,
 * or if the required APIs are not supported by the browser.
 *
 * For large code blocks (over 200 tokens),
 * only visible ranges (overlapping the viewport) are registered in `CSS.highlights`. */
export function useSyntaxHighlighting(
    ref: React.RefObject<HTMLElement | null>,
    theme: ColorTheme,
    dep: unknown,
    enabled = true,
): void {
    React.useLayoutEffect(() => {
        if (!enabled || !supportsRequiredApi()) return
        const root = ref.current
        if (!root) return
        const spans = buildHighlightSpans(root, theme)
        if (spans.length === 0) return
        if (spans.length <= VIEWPORT_TOKENS_THRESHOLD) {
            return registerHighlights(spans)
        }
        return registerVisibleHighlights(root, spans)
    }, [ref, dep, enabled, theme])
}
