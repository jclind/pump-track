import React from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import Avatar, { getInitials } from './Avatar'

describe('Avatar', () => {
  it('shows the photo', () => {
    render(<Avatar photoUrl='https://example.com/a.png' displayName='Alex Tester' />)
    const img = screen.getByRole('img', { name: 'Alex Tester' })
    expect(img.tagName).toBe('IMG')
    expect(img.getAttribute('src')).toBe('https://example.com/a.png')
  })

  it('shows initials with no photoUrl', () => {
    render(<Avatar photoUrl='' displayName='Alex Tester' />)
    expect(screen.getByRole('img', { name: 'Alex Tester' }).tagName).toBe('DIV')
    expect(screen.getByText('AT')).toBeTruthy()
  })

  it('shows initials after an image error', () => {
    render(<Avatar photoUrl='https://example.com/broken.png' displayName='Blair Tester' />)
    fireEvent.error(screen.getByRole('img', { name: 'Blair Tester' }))
    expect(screen.queryByRole('img', { name: 'Blair Tester' })?.tagName).toBe('DIV')
    expect(screen.getByText('BT')).toBeTruthy()
  })

  it('uses the username when there is no display name', () => {
    render(<Avatar username='blair' />)
    expect(screen.getByText('B')).toBeTruthy()
  })

  it('uses the username when the display name is only spaces', () => {
    render(<Avatar displayName='   ' username='blair' />)
    expect(screen.getByRole('img', { name: 'blair' })).toBeTruthy()
    expect(screen.getByText('B')).toBeTruthy()
  })
})

describe('getInitials', () => {
  it('takes the first letter of the first two words', () => {
    expect(getInitials('  mary  jane watson ')).toBe('MJ')
    expect(getInitials('', 'zed')).toBe('Z')
    expect(getInitials(null, null)).toBe('')
    expect(getInitials('  ', ' blair ')).toBe('B')
  })
})
