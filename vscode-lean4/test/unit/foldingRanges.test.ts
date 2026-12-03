import { describe, expect, it } from 'vitest'
import { addRuns, leanLineRanges, moveLineRanges } from '../../src/utils/foldingRanges'

describe('leanLineRanges', () => {
    it('keeps only the folding ranges with a Lean-specific kind', () => {
        expect(
            leanLineRanges([
                { start: 0, end: 3 },
                { start: 5, end: 6, leanKind: 'proof' },
                { start: 8, end: 9, leanKind: undefined },
                { start: 11, end: 14, leanKind: 'private' },
            ]),
        ).toEqual([
            { start: 5, end: 6, kind: 'proof' },
            { start: 11, end: 14, kind: 'private' },
        ])
    })
})

describe('addRuns', () => {
    it('replaces the folding ranges that start on the start line of a run', () => {
        expect(
            addRuns(
                [
                    { start: 2, end: 3 },
                    { start: 5, end: 6 },
                    { start: 8, end: 9 },
                ],
                [{ start: 5, end: 9 }],
            ),
        ).toEqual([
            { start: 2, end: 3 },
            { start: 8, end: 9 },
            { start: 5, end: 9 },
        ])
    })

    it('changes nothing without runs', () => {
        const ranges = [{ start: 2, end: 3 }]
        expect(addRuns(ranges, [])).toEqual(ranges)
    })
})

describe('moveLineRanges', () => {
    const range = { start: 5, end: 8, kind: 'proof' as const }

    it('keeps a range before an edit', () => {
        expect(moveLineRanges([range], [{ startLine: 9, endLine: 12, insertedLineBreakCount: 0 }])).toEqual([range])
    })

    it('moves a range after an edit that inserts lines', () => {
        expect(moveLineRanges([range], [{ startLine: 2, endLine: 2, insertedLineBreakCount: 3 }])).toEqual([
            { start: 8, end: 11, kind: 'proof' },
        ])
    })

    it('moves a range after an edit that removes lines', () => {
        expect(moveLineRanges([range], [{ startLine: 1, endLine: 3, insertedLineBreakCount: 0 }])).toEqual([
            { start: 3, end: 6, kind: 'proof' },
        ])
    })

    it('grows a range when an edit inserts lines in it', () => {
        expect(moveLineRanges([range], [{ startLine: 6, endLine: 6, insertedLineBreakCount: 2 }])).toEqual([
            { start: 5, end: 10, kind: 'proof' },
        ])
    })

    it('moves the start line when an edit inserts a line break in the start line', () => {
        expect(moveLineRanges([range], [{ startLine: 5, endLine: 5, insertedLineBreakCount: 1 }])).toEqual([
            { start: 6, end: 9, kind: 'proof' },
        ])
    })

    it('removes a range that an edit reduces to one line', () => {
        expect(moveLineRanges([range], [{ startLine: 5, endLine: 8, insertedLineBreakCount: 0 }])).toEqual([])
    })

    it('applies the edits one after the other', () => {
        expect(
            moveLineRanges(
                [range],
                [
                    { startLine: 0, endLine: 0, insertedLineBreakCount: 2 },
                    { startLine: 0, endLine: 1, insertedLineBreakCount: 0 },
                ],
            ),
        ).toEqual([{ start: 6, end: 9, kind: 'proof' }])
    })
})
