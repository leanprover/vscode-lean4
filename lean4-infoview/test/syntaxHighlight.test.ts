// @vitest-environment jsdom
import type { ColorTheme, ColorThemeKind } from '@leanprover/infoview-api'
import type { ThemeRegistrationAny, ThemeRegistrationRaw } from '@shikijs/core'
import * as React from 'react'
import * as ReactDOM from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useSyntaxHighlighting } from '../src/infoview/syntaxHighlight'
import darkTheme from '../src/infoview/themes/dark'
import highContrastTheme from '../src/infoview/themes/high-contrast'
import highContrastLightTheme from '../src/infoview/themes/high-contrast-light'
import lightTheme from '../src/infoview/themes/light'

class MockStaticRange {
    readonly startContainer: Node
    readonly startOffset: number
    readonly endContainer: Node
    readonly endOffset: number
    readonly collapsed: boolean

    constructor(init: StaticRangeInit) {
        this.startContainer = init.startContainer
        this.startOffset = init.startOffset
        this.endContainer = init.endContainer
        this.endOffset = init.endOffset
        this.collapsed = init.startContainer === init.endContainer && init.startOffset === init.endOffset
    }
}

class MockHighlight extends Set<AbstractRange> {}

interface HighlightStyle {
    color: string
    textDecoration: string
}

interface HighlightEntry {
    name: string
    text: string
    style?: HighlightStyle
}

function hexToRgb(hex: string): string {
    const clean = hex.replace(/^#/, '')
    const r = parseInt(clean.slice(0, 2), 16)
    const g = parseInt(clean.slice(2, 4), 16)
    const b = parseInt(clean.slice(4, 6), 16)
    return `rgb(${r}, ${g}, ${b})`
}

function findThemeScopeColor(theme: ThemeRegistrationRaw, targetScope: string): string {
    let found: string | undefined
    for (const rule of theme.settings) {
        const scopes = Array.isArray(rule.scope)
            ? rule.scope
            : typeof rule.scope === 'string'
              ? rule.scope.split(',').map(s => s.trim())
              : []
        if (scopes.includes(targetScope) && rule.settings.foreground) {
            found = rule.settings.foreground
        }
    }
    if (!found) throw new Error(`No foreground color for scope '${targetScope}' in theme '${theme.name}'`)
    return found
}

function parseDynamicRules(doc: Document): Map<string, HighlightStyle> {
    const map = new Map<string, HighlightStyle>()
    const re = /^(?::root)?::highlight\(([^)]+)\)$/
    for (const sheet of doc.adoptedStyleSheets) {
        for (const rule of Array.from(sheet.cssRules)) {
            if (!('selectorText' in rule) || !('style' in rule)) continue
            const styleRule = rule as CSSStyleRule
            const m = re.exec(styleRule.selectorText.trim())
            if (!m) continue
            map.set(m[1], {
                color: styleRule.style.color,
                textDecoration: styleRule.style.textDecoration,
            })
        }
    }
    return map
}

function sliceStaticRange(range: AbstractRange): string {
    if (range.startContainer === range.endContainer && range.startContainer.nodeType === Node.TEXT_NODE) {
        return (range.startContainer as Text).data.slice(range.startOffset, range.endOffset)
    }
    throw new Error('Unexpected cross-node range in single-text-node test')
}

function collectHighlights(doc: Document): HighlightEntry[] {
    const cssRules = parseDynamicRules(doc)
    const entries: (HighlightEntry & { startOffset: number })[] = []
    for (const [name, hl] of CSS.highlights.entries()) {
        for (const range of hl) {
            entries.push({
                name,
                text: sliceStaticRange(range),
                style: cssRules.get(name),
                startOffset: range.startOffset,
            })
        }
    }
    entries.sort((a, b) => a.startOffset - b.startOffset)
    return entries.map(({ name, text, style }) => ({ name, text, style }))
}

function CodeHost({ code, theme, enabled = true }: { code: string; theme: ColorTheme; enabled?: boolean }) {
    const ref = React.useRef<HTMLSpanElement>(null)
    useSyntaxHighlighting(ref, theme, code, enabled)
    return React.createElement('span', { ref }, code)
}

describe('useSyntaxHighlighting', () => {
    let container: HTMLDivElement
    let root: ReactDOM.Root
    let highlightRegistry: Map<string, MockHighlight>

    beforeEach(() => {
        highlightRegistry = new Map()
        ;(globalThis as any).CSS = { highlights: highlightRegistry }
        ;(globalThis as any).Highlight = MockHighlight
        ;(globalThis as any).StaticRange = MockStaticRange
        document.adoptedStyleSheets = []
        container = document.createElement('div')
        document.body.appendChild(container)
        root = ReactDOM.createRoot(container)
    })

    afterEach(async () => {
        await React.act(async () => {
            root.unmount()
        })
        container.remove()
        document.adoptedStyleSheets = []
    })

    async function renderCode(code: string, theme: ColorTheme, enabled = true) {
        await React.act(async () => {
            root.render(React.createElement(CodeHost, { code, theme, enabled }))
        })
    }

    it.each<[ColorThemeKind, ThemeRegistrationRaw]>([
        ['light', lightTheme],
        ['dark', darkTheme],
        ['high-contrast', highContrastTheme],
        ['high-contrast-light', highContrastLightTheme],
    ])('highlights Lean code using built-in %s theme', async (builtinTheme, bundledTheme) => {
        await renderCode('def x := "hi" -- note', builtinTheme)
        const entries = collectHighlights(document)

        const defEntry = entries.find(e => e.text === 'def')
        expect(defEntry?.style?.color).toBe(hexToRgb(findThemeScopeColor(bundledTheme, 'keyword')))

        const strEntry = entries.find(e => e.text === '"hi"')
        expect(strEntry?.style?.color).toBe(hexToRgb(findThemeScopeColor(bundledTheme, 'string')))

        const commentEntry = entries.find(e => e.text === '-- note')
        expect(commentEntry?.style?.color).toBe(hexToRgb(findThemeScopeColor(bundledTheme, 'comment')))

        // Plain default-foreground punctuation/whitespace (` := `) must not be emitted as a token highlight.
        expect(entries.some(e => e.text.includes(':='))).toBe(false)

        // Uses adoptedStyleSheets rather than injecting a `<style>` DOM element.
        expect(document.head.querySelector('style')).toBeNull()
        expect(document.adoptedStyleSheets).toHaveLength(1)
    })

    it('loads custom TextMate themes and updates cleanly when switching custom themes', async () => {
        const themeA: ThemeRegistrationAny = {
            name: 'custom-theme',
            type: 'dark',
            fg: '#eeeeee',
            settings: [
                { scope: 'keyword', settings: { foreground: '#112233' } },
                { scope: 'comment', settings: { foreground: '#445566', fontStyle: 'underline' } },
            ],
        }
        const themeB: ThemeRegistrationAny = {
            name: 'custom-theme',
            type: 'light',
            colors: { 'editor.foreground': '#111111' },
            tokenColors: [
                { scope: 'keyword', settings: { foreground: '#aabbcc', fontStyle: 'strikethrough' } },
                { scope: 'comment', settings: { foreground: '#ddeeff' } },
            ],
        }

        await renderCode('if true -- c', themeA)
        let entries = collectHighlights(document)
        expect(entries.find(e => e.text === 'if')?.style).toEqual({
            color: hexToRgb('#112233'),
            textDecoration: '',
        })
        expect(entries.find(e => e.text === '-- c')?.style).toEqual({
            color: hexToRgb('#445566'),
            textDecoration: 'underline',
        })

        // Switch to another custom theme object with the same `name` and `tokenColors` fallback.
        await renderCode('if true -- c', themeB)
        entries = collectHighlights(document)
        expect(entries.find(e => e.text === 'if')?.style).toEqual({
            color: hexToRgb('#aabbcc'),
            textDecoration: 'line-through',
        })
        expect(entries.find(e => e.text === '-- c')?.style).toEqual({
            color: hexToRgb('#ddeeff'),
            textDecoration: '',
        })

        // Stale CSS rules from themeA should have been cleared on global theme switch.
        const styleRules = parseDynamicRules(document)
        expect([...styleRules.values()].some(v => v.color === hexToRgb('#112233'))).toBe(false)
    })

    it('colorizes nested and unexpected brackets while skipping strings and comments', async () => {
        const code = '([{}]) ) "(not)" \'(\' s!"hi {x + (1)}" -- (\n/- ( -/'
        await renderCode(code, 'dark')
        const entries = collectHighlights(document)
        const brackets = entries.filter(e => e.style?.color.startsWith('var(--vscode-editorBracketHighlight-'))

        expect(brackets.map(b => [b.text, b.style?.color])).toEqual([
            ['(', expect.stringContaining('--vscode-editorBracketHighlight-foreground1')],
            ['[', expect.stringContaining('--vscode-editorBracketHighlight-foreground2')],
            ['{', expect.stringContaining('--vscode-editorBracketHighlight-foreground3')],
            ['}', expect.stringContaining('--vscode-editorBracketHighlight-foreground3')],
            [']', expect.stringContaining('--vscode-editorBracketHighlight-foreground2')],
            [')', expect.stringContaining('--vscode-editorBracketHighlight-foreground1')],
            [')', expect.stringContaining('--vscode-editorBracketHighlight-unexpectedBracket\\.foreground')],
        ])
    })

    it('ignores empty or malformed foreground colors in custom themes', async () => {
        const brokenTheme: ThemeRegistrationAny = {
            name: 'broken-colors',
            type: 'dark',
            fg: '#eeeeee',
            settings: [
                { scope: 'keyword', settings: { foreground: '' } },
                { scope: 'string', settings: { foreground: '} invalid {' } },
                { scope: 'comment', settings: { foreground: '#44aa66' } },
            ],
        }

        await renderCode('def x := "hi" -- ok', brokenTheme)
        const entries = collectHighlights(document)
        expect(entries.find(e => e.text === '-- ok')?.style?.color).toBe(hexToRgb('#44aa66'))
        expect(entries.find(e => e.text === 'def')).toBeUndefined()
        expect(entries.find(e => e.text === '"hi"')).toBeUndefined()
    })

    it('cleans up highlights when disabled', async () => {
        await renderCode('def x := (1)', 'dark', true)
        expect(CSS.highlights.size).toBeGreaterThan(0)

        await renderCode('def x := (1)', 'dark', false)
        expect(CSS.highlights.size).toBe(0)
    })
})
