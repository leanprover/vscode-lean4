import type { ThemeRegistrationRaw } from '@shikijs/core'

const theme: ThemeRegistrationRaw = {
    name: 'dark',
    displayName: 'Dark (Visual Studio)',
    type: 'dark',
    fg: '#D4D4D4',
    bg: '#1E1E1E',
    settings: [
        {
            scope: 'comment',
            settings: { foreground: '#6A9955' },
        },
        {
            scope: ['constant.language', 'keyword', 'storage'],
            settings: { foreground: '#569cd6' },
        },
        {
            scope: 'constant.numeric',
            settings: { foreground: '#b5cea8' },
        },
        {
            scope: 'invalid',
            settings: { foreground: '#f44747' },
        },
        {
            scope: 'string',
            settings: { foreground: '#ce9178' },
        },
    ],
}

export default theme
