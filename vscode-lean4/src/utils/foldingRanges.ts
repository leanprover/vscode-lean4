/** Lean-specific folding range kind for the values of declarations whose types are propositions. */
export const proofFoldingRangeKind = 'proof'

/**
 * Lean-specific folding range kind for code that importers of the module cannot see:
 * the values of public declarations that are not exposed, and the runs of private commands
 * that `$/lean/extraFoldingRanges` reports.
 */
export const privateFoldingRangeKind = 'private'

export type LeanFoldingRangeKind = typeof proofFoldingRangeKind | typeof privateFoldingRangeKind

export function isLeanFoldingRangeKind(kind: string | undefined): kind is LeanFoldingRangeKind {
    return kind === proofFoldingRangeKind || kind === privateFoldingRangeKind
}

/** The lines and the kind of a folding range with a Lean-specific kind. The lines are zero-based, like in `vscode.FoldingRange`. */
export interface LeanLineRange {
    start: number
    end: number
    kind: LeanFoldingRangeKind
}

/** Returns the lines and the kinds of the folding ranges in `ranges` that have a Lean-specific kind. */
export function leanLineRanges(
    ranges: { start: number; end: number; leanKind?: LeanFoldingRangeKind }[],
): LeanLineRange[] {
    return ranges.flatMap(r => (r.leanKind !== undefined ? [{ start: r.start, end: r.end, kind: r.leanKind }] : []))
}

/**
 * Adds the folding ranges `runs` of `$/lean/extraFoldingRanges` to the folding ranges `ranges` of `textDocument/foldingRange`.
 * VS Code keeps only one folding range for each start line, so each run replaces the folding ranges that start on its start line.
 */
export function addRuns<Range extends { start: number }>(ranges: Range[], runs: Range[]): Range[] {
    const runStartLines = new Set(runs.map(r => r.start))
    return ranges.filter(r => !runStartLines.has(r.start)).concat(runs)
}

/** An edit of a document that replaces the text from a position in `startLine` to a position in `endLine`. */
export interface LineEdit {
    startLine: number
    endLine: number
    /** The number of line breaks in the new text. */
    insertedLineBreakCount: number
}

/** Computes the new line of the end of `line` after `edit`. */
function moveLineEnd(line: number, edit: LineEdit): number {
    if (line < edit.startLine) {
        return line
    }
    if (line < edit.endLine) {
        // The edit removed the end of `line`.
        return edit.startLine + edit.insertedLineBreakCount
    }
    return line - (edit.endLine - edit.startLine) + edit.insertedLineBreakCount
}

/**
 * Moves `ranges` by `edits`, which apply one after the other. Removes the ranges that have only one line after the edits.
 * Like VS Code, this tracks a folding range by the end of its start line and the end of its end line.
 */
export function moveLineRanges(ranges: LeanLineRange[], edits: LineEdit[]): LeanLineRange[] {
    for (const edit of edits) {
        ranges = ranges
            .map(r => ({ ...r, start: moveLineEnd(r.start, edit), end: moveLineEnd(r.end, edit) }))
            .filter(r => r.start < r.end)
    }
    return ranges
}
