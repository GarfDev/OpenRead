import js from '@eslint/js'
import globals from 'globals'
export default [
  js.configs.recommended,
  { files: ['**/*.js'], languageOptions: { globals: globals.browser } },
  { files: ['**/*.mjs', 'eslint.config.js'], languageOptions: { globals: globals.node } },
  { rules: { 'no-control-regex': 'off' } },
]
