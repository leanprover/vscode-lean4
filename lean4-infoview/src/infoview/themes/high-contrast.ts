import type { ThemeRegistrationRaw } from '@shikijs/core'

const theme: ThemeRegistrationRaw = {
    name: 'high-contrast',
    displayName: 'Dark High Contrast',
    type: 'dark',
    fg: '#FFFFFF',
    bg: '#000000',
    settings: [
        {
            scope: 'comment',
            settings: { foreground: '#7ca668' },
        },
        {
            scope: ['constant.character', 'constant.language', 'keyword', 'storage'],
            settings: { foreground: '#569cd6' },
        },
        {
            scope: 'constant.numeric',
            settings: { foreground: '#b5cea8' },
        },
        {
            scope: 'entity.name.function',
            settings: { foreground: '#DCDCAA' },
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
