import js from '@eslint/js'
import globals from 'globals'
export default [
  {
    ignores: [
      'host/target/**',
      'apps/host/target/**',
      'release/**',
      'apps/web/screen.generated.js',
    ],
  },
  js.configs.recommended,
  { files: ['**/*.js'], languageOptions: { globals: globals.browser } },
  { files: ['**/*.mjs', 'eslint.config.js'], languageOptions: { globals: globals.node } },
  { rules: { 'no-control-regex': 'off' } },
]
