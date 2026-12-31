import { describe, it, expect } from 'vitest'
import { buildFriendEmail } from '../functions/src/email'

describe('friend email html', () => {
  it('escapes the username', () => {
    const { html } = buildFriendEmail('request', 'Rec', 'Sender', '<b>x</b>"', '')
    expect(html).not.toContain('<b>x</b>')
    expect(html).toContain('@&lt;b&gt;x&lt;/b&gt;&quot;')
    expect(html).toContain(
      'href="https://pumptrack.netlify.app/user/%3Cb%3Ex%3C%2Fb%3E%22"'
    )
  })
})
