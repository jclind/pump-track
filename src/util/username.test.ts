import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  RESERVED_USERNAMES,
  USERNAME_CHANGES_MAX,
  USERNAME_PATTERN,
  cleanUsername,
  signupCandidates,
  usernameBase,
  usernameProblem,
} from './username'

describe('usernameProblem', () => {
  it('allows names the rules allow', () => {
    for (const name of ['sam', 'sam_lee', 'sam2', '123', 'x'.repeat(30)]) {
      expect(usernameProblem(name)).toBeNull()
    }
  })

  it('says what is wrong with the rest', () => {
    expect(usernameProblem('')).toBe('At least 3 characters')
    expect(usernameProblem('al')).toBe('At least 3 characters')
    expect(usernameProblem('x'.repeat(31))).toBe('At most 30 characters')
    expect(usernameProblem('sam lee')).toBe('Letters, numbers and _ only')
    expect(usernameProblem('josé')).toBe('Letters, numbers and _ only')
    expect(usernameProblem('_sam')).toBe("Can't start or end with _")
    expect(usernameProblem('sam_')).toBe("Can't start or end with _")
    expect(usernameProblem('admin')).toBe('Taken')
  })

  it('matches firestore.rules', () => {
    const rules = readFileSync('firestore.rules', 'utf8')
    expect(rules).toContain(`name.matches('${USERNAME_PATTERN}')`)
    const list = rules.match(/!\(name in \[([^\]]*)\]\)/)?.[1] ?? ''
    expect(list.match(/\w+/g)).toEqual(RESERVED_USERNAMES)
    expect(rules).toContain(`d.usernameChanges <= ${USERNAME_CHANGES_MAX}`)
  })
})

it('cleanUsername drops a typed @, edge spaces and capitals', () => {
  expect(cleanUsername(' @Sam_Lee ')).toBe('sam_lee')
})

describe('usernameBase', () => {
  it('keeps only lowercase letters, digits and underscores', () => {
    expect(usernameBase("José O'Brien-Smith")).toBe('joseobriensmith')
    expect(usernameBase('a/b?c#d%e.f')).toBe('abcdef')
    expect(usernameBase('李小龍')).toBe('')
  })
})

describe('signupCandidates', () => {
  it('starts with the plain name, then counts up', () => {
    const names = signupCandidates('Sam Lee')
    expect(names.slice(0, 3)).toEqual(['samlee', 'samlee2', 'samlee3'])
    expect(names).toHaveLength(10)
  })

  it('keeps a short name plain', () => {
    expect(signupCandidates('Li')[0]).toBe('li')
  })

  it('skips reserved names', () => {
    expect(signupCandidates('Support')[0]).toBe('support2')
    expect(signupCandidates('李小龍')[0]).toBe('user2')
    expect(signupCandidates('')[0]).toBe('user2')
  })

  it('never builds a name Firestore or the length limit refuses', () => {
    expect(signupCandidates('__x__')[0]).toBe('x')
    for (const name of signupCandidates('x'.repeat(80))) {
      expect(usernameProblem(name)).toBeNull()
    }
    expect(signupCandidates(`${'x'.repeat(21)}_y`)[0]).toBe('x'.repeat(21))
  })
})
