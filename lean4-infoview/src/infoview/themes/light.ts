import type { ThemeRegistrationRaw } from '@shikijs/core'

const theme: ThemeRegistrationRaw = {
    name: 'light',
    displayName: 'Light (Visual Studio)',
    type: 'light',
    fg: '#000000',
    bg: '#FFFFFF',
    settings: [
        {
            scope: 'comment',
            settings: { foreground: '#008000' },
        },
        {
            scope: ['constant.language', 'keyword', 'storage'],
            settings: { foreground: '#0000ff' },
        },
        {
            scope: 'constant.numeric',
            settings: { foreground: '#098658' },
        },
        {
            scope: 'invalid',
            settings: { foreground: '#cd3131' },
        },
        {
            scope: 'string',
            settings: { foreground: '#a31515' },
        },
    ],
}

export default theme
