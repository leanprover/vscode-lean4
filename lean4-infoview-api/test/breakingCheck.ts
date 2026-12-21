/**
 * Shared helpers for testing breaking changes
 * in the local state of a package's API (anything exported from `src/index`)
 * relative to its latest published NPM release.
 *
 * Each package's `test/breaking.ts` imports {@link Recordify}, {@link CheckExtends},
 * and {@link runBreakingChangesTest} and declares:
 * - `CurrentRelease` to be `typeof import('current-release')`.
 *   This is downloaded by {@link runBreakingChangesTest} into `test/node_modules/current-release`,
 *   so it won't typecheck before the release is downloaded.
 * - `NextRelease` to be `typeof import('../src/index')`.
 * - `CheckSelfCompatible` to ensure that the test isn't broken (the codebase must be compatible with itself).
 * - `CheckNoBreakingChanges` to give a compile-time error
 *   if the current version makes any breaking changes relative to the latest release
 *   (the printed error may be noisy, but should point at the source of incompatibility;
 *   adapted from https://stackoverflow.com/a/71618156 and
 *   https://lostintime.dev/2021/01/02/typescript-api-breaking-changes.html).
 * - Optionally additional, package-specific checks.
 *   - `InfoviewApi` (covariant) and `EditorApi` (contravariant) are checked explicitly
 *     because pure interfaces do not appear in value-level module types.
 *
 * Breaking changes are permitted when the version in `<package>/package.json`
 * is a semver-breaking bump relative to the NPM release.
 *
 * @module
 */

import { exec } from 'node:child_process'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import * as path from 'node:path'
import { promisify } from 'node:util'
import ts from 'typescript'

declare const privateSymbol: unique symbol
type WellKnownSymbol = Extract<SymbolConstructor[keyof SymbolConstructor], symbol>

/**
 * Recursively transform any type into a structural form
 * suitable for testing compatibility of public interfaces.
 * - `private` fields are forgotten.
 *   For example, it is not true that `typeof Foo extends typeof Bar` below
 *   since the `private` fields are considered distinct by the type system.
 *   However the public interfaces are the same,
 *   so `typeof Foo extends Recordify<typeof Bar>` is true.
 *   ```typescript
 *   declare class Foo { private x: number; y: number }
 *   declare class Bar { private x: number; y: number }
 *   ```
 * - Module-private `unique symbol` keys (such as in branded types like `RpcPtr`)
 *   are mapped to a shared symbol while preserving their value types.
 */
export type Recordify<T> =
    // Avoid distributing over `any` as a union:
    // https://www.typescriptlang.org/docs/handbook/2/conditional-types.html#distributive-conditional-types
    [T] extends [number]
        ? T
        : T extends string
          ? T
          : T extends boolean
            ? T
            : T extends bigint
              ? T
              : T extends symbol
                ? T
                : T extends undefined
                  ? T
                  : T extends null
                    ? T
                    : T extends Promise<infer U>
                      ? Promise<Recordify<U>>
                      : T extends (...args: infer As) => infer R
                        ? (..._: Recordify<As>) => Recordify<R>
                        : T extends abstract new (...args: infer As) => infer R
                          ? new (..._: Recordify<As>) => Recordify<R>
                          : T extends readonly any[]
                            ? { [P in keyof T]: Recordify<T[P]> }
                            : {
                                  [P in keyof T as P extends symbol
                                      ? P extends WellKnownSymbol
                                          ? P
                                          : typeof privateSymbol
                                      : P]: Recordify<T[P]>
                              }

/** Compile-time error unless the first type extends the second. */
export type CheckExtends<T extends F, F> = never

// Sanity checks
type CheckAny = CheckExtends<any, Recordify<any>>
type CheckNumber = CheckExtends<number, Recordify<number>>
type CheckString = CheckExtends<string, Recordify<string>>
type CheckBoolean = CheckExtends<boolean, Recordify<boolean>>
type CheckPromise<T> = CheckExtends<Promise<Recordify<T>>, Recordify<Promise<T>>>
type CheckArray<T> = CheckExtends<Recordify<T>[], Recordify<T[]>>
declare class Foo {
    private x: number
}
declare class Bar {
    private x: number
}
type CheckPrivate = CheckExtends<typeof Foo, Recordify<typeof Bar>>
declare class Baz extends Bar {
    y: number
}
type CheckCovariant = CheckExtends<(_: any) => Baz, Recordify<(_: any) => Bar>>
type CheckContravariant = CheckExtends<Recordify<(_: Bar) => any>, (_: Baz) => any>
declare const symA: unique symbol
declare const symB: unique symbol
type CheckUniqueSymbolBrand = CheckExtends<
    Recordify<{ readonly [symA]: number }>,
    Recordify<{ readonly [symB]: number }>
>

/** Name of the declaration whose type errors are breaking changes. */
const breakingChangesDecl = 'CheckNoBreakingChanges'

const execAsync = promisify(exec)

/** Downloads the latest NPM release of `packageName` to `dir`.
 * Dependencies of the release are not downloaded:
 * its imports resolve to the packages in the repository's `node_modules`. */
async function downloadCurrentRelease(packageName: string, dir: string): Promise<void> {
    await rm(dir, { recursive: true, force: true })
    await mkdir(dir, { recursive: true })
    const options = { cwd: dir }
    // `npm pack` writes the tarball of the release to the working directory.
    await execAsync(`npm pack ${packageName}@latest --loglevel=error --no-update-notifier`, options)
    const [tarball] = await readdir(dir)
    // All files of the tarball are in the folder `package`.
    await execAsync(`tar -xzf ${tarball} --strip-components=1`, options)
    await rm(path.join(dir, tarball))
}

async function readPackageInfo(packageJson: string): Promise<{ name: string; version: string }> {
    return JSON.parse(await readFile(packageJson, 'utf8')) as { name: string; version: string }
}

type Version = [major: number, minor: number, patch: number]

function parseVersion(version: string): Version {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version)
    if (!m) {
        throw new Error(`cannot parse '${version}' as semver`)
    }
    return [Number(m[1]), Number(m[2]), Number(m[3])]
}

/** The first version that is a semver-breaking bump relative to `current`,
 * that is, the first version after the caret range `^current`.
 * This is a bump of the major version, or of the minor version for `0.x.y`, or of the patch version for `0.0.x`.
 * For example, this is `0.13.0` for `0.12.3`. */
function firstBreakingVersion([major, minor, patch]: Version): Version {
    return major > 0 ? [major + 1, 0, 0] : minor > 0 ? [0, minor + 1, 0] : [0, 0, patch + 1]
}

/** Whether the version `a` is the version `b` or a later one. */
function versionIsAtLeast(a: Version, b: Version): boolean {
    const i = a.findIndex((component, k) => component !== b[k])
    return i === -1 || a[i] > b[i]
}

/** Downloads the latest NPM release of the package containing `testFile`,
 * type-checks `test/tsconfig.json`, and returns the exit code of the test. */
export async function runBreakingChangesTest(testFile: string): Promise<number> {
    const testDir = path.dirname(testFile)
    const packageDir = path.resolve(testDir, '..')
    const packageJsonPath = path.join(packageDir, 'package.json')
    const currentReleaseDir = path.join(testDir, 'node_modules', 'current-release')

    const { name: packageName, version: next } = await readPackageInfo(packageJsonPath)
    try {
        await downloadCurrentRelease(packageName, currentReleaseDir)
    } catch (ex) {
        console.error(
            `Cannot download the latest release of ${packageName} from NPM: ${ex instanceof Error ? ex.message : ex}`,
        )
        return 1
    }

    const formatHost: ts.FormatDiagnosticsHost = {
        getCanonicalFileName: fileName => fileName,
        getCurrentDirectory: () => ts.sys.getCurrentDirectory(),
        getNewLine: () => ts.sys.newLine,
    }
    const format = (diagnostics: readonly ts.Diagnostic[]) =>
        process.stdout.isTTY
            ? ts.formatDiagnosticsWithColorAndContext(diagnostics, formatHost)
            : ts.formatDiagnostics(diagnostics, formatHost)

    const config = ts.getParsedCommandLineOfConfigFile(path.join(testDir, 'tsconfig.json'), undefined, {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: diagnostic => console.error(format([diagnostic])),
    })
    if (!config) {
        return 1
    }
    const program = ts.createProgram({
        rootNames: config.fileNames,
        options: config.options,
        projectReferences: config.projectReferences,
        configFileParsingDiagnostics: ts.getConfigFileParsingDiagnostics(config),
    })
    const errors = ts
        .sortAndDeduplicateDiagnostics(ts.getPreEmitDiagnostics(program))
        .filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)

    const thisFile = program.getSourceFile(testFile)
    const check = thisFile?.statements.find(
        statement => ts.isTypeAliasDeclaration(statement) && statement.name.text === breakingChangesDecl,
    )
    if (!check) {
        console.error(`error: ${testFile} does not declare '${breakingChangesDecl}'`)
        return 1
    }
    const isBreakingChange = (diagnostic: ts.Diagnostic) =>
        diagnostic.file === thisFile &&
        diagnostic.start !== undefined &&
        check.pos <= diagnostic.start &&
        diagnostic.start < check.end

    const { version: current } = await readPackageInfo(path.join(currentReleaseDir, 'package.json'))
    const firstBreaking = firstBreakingVersion(parseVersion(current)).join('.')
    const breakingChangesPermitted = versionIsAtLeast(parseVersion(next), parseVersion(firstBreaking))

    if (errors.length > 0) {
        process.stdout.write(format(errors))
    }

    const hasBreakingChanges = errors.some(isBreakingChange)
    const failures = errors.filter(error => !isBreakingChange(error))

    if (failures.length > 0) {
        console.error(
            `\nThis test is broken: ${testFile} has errors outside of \`${breakingChangesDecl}\`. ` + 'Fix them first.',
        )
        return 1
    } else if (hasBreakingChanges && !breakingChangesPermitted) {
        console.error(
            [
                `\nThe working directory has breaking changes relative to the latest NPM release of ${packageName} (${current}), ` +
                    `but its version (${next}) is not semver-breaking relative to the release. ` +
                    'Breaking changes are reported above.',
                `1. Bump ${path.basename(packageDir)}/package.json to version ${firstBreaking}. ` +
                    'Doing so will cause this test to pass.',
                '2. When your changes are finalized and merged, publish the new release on NPM.',
                '3. Alternatively, if breaking changes were not intended, roll them back and keep the current version.',
            ].join('\n'),
        )
        return 1
    } else if (hasBreakingChanges) {
        console.log(
            `\nThe working directory has breaking changes relative to the latest NPM release of ${packageName} (${current}), ` +
                `and its version (${next}) is semver-breaking relative to the release.`,
            'This is permitted.',
            'Once the changes are reviewed and merged, publish the new release to NPM.',
        )
    }
    return 0
}
