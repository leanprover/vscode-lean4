import { createHighlighterCoreSync, HighlighterCore, LanguageRegistration, ThemeRegistrationRaw } from '@shikijs/core'
import { createJavaScriptRegexEngine } from '@shikijs/engine-javascript'
import * as React from 'react'
import languageConfiguration from '../../../vscode-lean4/language-configuration.json'
import lean4Grammar from '../../../vscode-lean4/syntaxes/lean4.json'

/* HIGHLIGHTER SETUP */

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
const BRACKET_HIGHLIGHTS: HighlightKind[] = [
    'lean-syntax-bracket-1',
    'lean-syntax-bracket-2',
    'lean-syntax-bracket-3',
]

/** Bracket pairs from `vscode-lean4/language-configuration.json`.
 * Excludes pairs with
 * - multi-character openers (e.g. `` `( ``, `#[`, `@[`),
 *   whose bracket character is already covered by `()` / `[]`; and
 * - identical open and close characters, e.g. string literals (`""`).
 */
const BRACKET_PAIRS: [string, string][] = languageConfiguration.brackets
    .filter(([open, close]) => open.length === 1 && close.length === 1 && open !== close) as [string, string][]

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

interface SyntaxToken {
    start: number
    end: number
    highlight: HighlightKind
}

/* TOKENIZATION AND HIGHLIGHTING */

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

interface TextNodeSpan {
    node: Text
    start: number
    end: number
}

/** Walk `Text` descendants of `root` in the DOM,
 * tokenize their concatenated text as Lean 4,
 * and build DOM `StaticRange`s corresponding to highlighted tokens. */
function buildHighlightRanges(root: Node): [HighlightKind, StaticRange][] {
    const doc = root.ownerDocument
    if (!doc) return []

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
    const ranges: [HighlightKind, StaticRange][] = []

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

        const range = new StaticRange({
            startContainer: startEntry.node,
            startOffset: token.start - startEntry.start,
            endContainer: endEntry.node,
            endOffset: token.end - endEntry.start,
        })
        ranges.push([token.highlight, range])

        nodeIdx = endIdx
    }

    return ranges
}

/* CSS HIGHLIGHTS */

function supportsRequiredApi(): boolean {
    return (
        typeof CSS !== 'undefined' &&
        'highlights' in CSS &&
        typeof Highlight !== 'undefined' &&
        typeof StaticRange !== 'undefined'
    )
}

function registerHighlightRanges(ranges: [HighlightKind, AbstractRange][]): () => void {
    for (const [name, range] of ranges) {
        let highlight = CSS.highlights.get(name)
        if (!highlight) {
            highlight = new Highlight()
            CSS.highlights.set(name, highlight)
        }
        highlight.add(range)
    }

    return () => {
        for (const [name, range] of ranges) {
            const highlight = CSS.highlights.get(name)
            if (!highlight) continue
            highlight.delete(range)
            if (highlight.size === 0) {
                CSS.highlights.delete(name)
            }
        }
    }
}

/** Highlights Lean 4 syntax in all DOM text descendants of `ref`
 * using the TextMate grammar in `vscode-lean4`.
 *
 * Highlighting is recomputed whenever the reference identity of `dep` changes.
 *
 * Uses `CSS.highlights` to style the text—the DOM is not modified.
 * Does nothing if `enabled` is `false`,
 * or if `CSS.highlights` is not supported by the browswer. */
export function useSyntaxHighlighting(ref: React.RefObject<HTMLElement | null>, dep: unknown, enabled = true): void {
    React.useLayoutEffect(() => {
        if (!enabled || !supportsRequiredApi()) return
        const root = ref.current
        if (!root) return
        const ranges = buildHighlightRanges(root)
        if (ranges.length === 0) return
        return registerHighlightRanges(ranges)
    }, [ref, dep, enabled])
}
