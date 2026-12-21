import type { ThemeRegistrationRaw } from '@shikijs/core'

const theme: ThemeRegistrationRaw = {
    name: 'high-contrast-light',
    displayName: 'Light High Contrast',
    type: 'light',
    fg: '#292929',
    bg: '#FFFFFF',
    settings: [
        {
            scope: 'comment',
            settings: { foreground: '#515151' },
        },
        {
            scope: 'constant.character.escape',
            settings: { foreground: '#EE0000' },
        },
        {
            scope: ['constant.language', 'keyword', 'storage', 'string'],
            settings: { foreground: '#0F4A85' },
        },
        {
            scope: 'constant.numeric',
            settings: { foreground: '#096d48' },
        },
        {
            scope: 'entity.name.function',
            settings: { foreground: '#5e2cbc' },
        },
        {
            scope: 'invalid',
            settings: { foreground: '#B5200D' },
        },
    ],
}

export default theme
