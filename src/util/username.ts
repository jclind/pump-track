// What a username may look like. firestore.rules holds the same pattern and
// list, and username.test.ts checks that they match.
export const USERNAME_MAX = 30
export const USERNAME_PATTERN = '^[a-z0-9][a-z0-9_]{1,28}[a-z0-9]$'
export const RESERVED_USERNAMES = [
  'admin',
  'administrator',
  'help',
  'mod',
  'moderator',
  'official',
  'pumptrack',
  'root',
  'staff',
  'support',
  'system',
  'user',
]
// The cap in firestore.rules on renames per account.
export const USERNAME_CHANGES_MAX = 20

const USERNAME_REGEX = new RegExp(USERNAME_PATTERN)

// "@Sam_Lee " -> "sam_lee". What's left may still not be allowed.
export const cleanUsername = (typed: string) =>
  typed.trim().replace(/^@/, '').toLowerCase()

// Why a name can't be picked, or null when it can.
export const usernameProblem = (name: string): string | null => {
  if (/[^a-z0-9_]/.test(name)) return 'Letters, numbers and _ only'
  if (name.length < 3) return 'At least 3 characters'
  if (name.length > USERNAME_MAX) return `At most ${USERNAME_MAX} characters`
  if (!USERNAME_REGEX.test(name)) return "Can't start or end with _"
  if (RESERVED_USERNAMES.includes(name)) return 'Taken'
  return null
}

// Usernames end up in URLs (/user/:username) and Firestore doc ids, so keep
// only lowercase letters, digits and underscores.
export const usernameBase = (name: string) =>
  name
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 50)

// The name a new account starts from, with room left for a number.
export const signupBase = (name: string) =>
  usernameBase(name)
    .replace(/^_+/, '')
    .slice(0, 22)
    .replace(/_+$/, '') || 'user'

// "Sam Lee" -> samlee, samlee2, ... samlee10. Sign-up takes the first free
// one.
export const signupCandidates = (name: string) => {
  const base = signupBase(name)
  return [base, ...Array.from({ length: 9 }, (_, i) => `${base}${i + 2}`)].filter(
    candidate => !RESERVED_USERNAMES.includes(candidate)
  )
}
