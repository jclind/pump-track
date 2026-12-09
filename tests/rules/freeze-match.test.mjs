// firestore.freeze.rules must equal firestore.rules outside the header
// comment and the friendships block. Reads the files only, no emulator.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Drops everything before `service` and the whole friendships match block,
// with any comment lines right above it.
function body(path) {
  const text = readFileSync(path, 'utf8')
  const start = text.indexOf('service cloud.firestore {')
  assert.ok(start >= 0, `${path}: no service block`)
  const lines = text.slice(start).split('\n')
  const out = []
  let depth = 0
  let found = false
  for (const line of lines) {
    if (depth === 0 && /^\s*match \/friendships\/\{pairId\} \{\s*$/.test(line)) {
      found = true
      depth = 1
      // A comment right above the block belongs to it.
      while (out.length && /^\s*\/\//.test(out[out.length - 1])) out.pop()
      continue
    }
    if (depth > 0) {
      for (const ch of line) {
        if (ch === '{') depth++
        if (ch === '}') depth--
      }
      continue
    }
    out.push(line)
  }
  assert.ok(found, `${path}: no friendships block`)
  return out.join('\n')
}

test('freeze rules match firestore.rules outside the friendships block', () => {
  assert.equal(body('firestore.freeze.rules'), body('firestore.rules'))
})
