// See `breakingCheck.ts` for how this breaking-change test works.

import type * as CurrentReleaseTypes from 'current-release'
import {
    type CheckExtends,
    type Recordify,
    runBreakingChangesTest,
} from '../../lean4-infoview-api/test/breakingCheck.ts'
import type * as NextReleaseTypes from '../src/index'

type CurrentRelease = typeof import('current-release')
type NextRelease = typeof import('../src/index')

/* eslint-disable @typescript-eslint/no-redundant-type-constituents, @typescript-eslint/no-duplicate-type-constituents */
type CheckSelfCompatible =
    | CheckExtends<Recordify<Pick<CurrentRelease, keyof CurrentRelease>>, Recordify<CurrentRelease>>
    | CheckExtends<Recordify<Pick<NextRelease, keyof NextRelease>>, Recordify<NextRelease>>
    | CheckExtends<Recordify<CurrentReleaseTypes.InfoviewApi>, Recordify<CurrentReleaseTypes.InfoviewApi>>
    | CheckExtends<Recordify<NextReleaseTypes.InfoviewApi>, Recordify<NextReleaseTypes.InfoviewApi>>
    | CheckExtends<Recordify<CurrentReleaseTypes.EditorApi>, Recordify<CurrentReleaseTypes.EditorApi>>
    | CheckExtends<Recordify<NextReleaseTypes.EditorApi>, Recordify<NextReleaseTypes.EditorApi>>

type CheckNoBreakingChanges =
    | CheckExtends<Recordify<Pick<NextRelease, keyof CurrentRelease>>, Recordify<CurrentRelease>>
    | CheckExtends<Recordify<NextReleaseTypes.InfoviewApi>, Recordify<CurrentReleaseTypes.InfoviewApi>>
    | CheckExtends<Recordify<CurrentReleaseTypes.EditorApi>, Recordify<NextReleaseTypes.EditorApi>>
/* eslint-enable @typescript-eslint/no-redundant-type-constituents, @typescript-eslint/no-duplicate-type-constituents */

process.exitCode = await runBreakingChangesTest(import.meta.filename)
