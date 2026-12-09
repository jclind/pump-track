import React, { useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ExerciseList from './ExerciseList'

const mocks = vi.hoisted(() => ({
  addWorkout: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('../../services/tracker', () => ({
  addWorkout: mocks.addWorkout,
  getCurrentWorkoutData: async () => ({
    workoutTitle: 'push',
    exercises: [{ id: 'a', text: 'bench 100 5' }],
  }),
  searchExercises: async () => undefined,
  updateCurrentWorkout: async () => {},
}))
vi.mock('react-hot-toast', () => ({ toast: { error: mocks.toastError } }))

const Harness = () => {
  const [loading, setLoading] = useState(true)
  const [title, setTitle] = useState('')
  return (
    <ExerciseList
      setWorkoutList={() => {}}
      loading={loading}
      setLoading={setLoading}
      workoutTitle={title}
      setWorkoutTitle={setTitle}
    />
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('ExerciseList add workout', () => {
  it('clears the spinner without a second toast when addWorkout reports failure', async () => {
    // addWorkout shows its own error and resolves undefined.
    mocks.addWorkout.mockResolvedValue(undefined)
    render(<Harness />)

    fireEvent.click(await screen.findByRole('button', { name: 'Add Workout' }))

    expect(
      await screen.findByRole('button', { name: 'Add Workout' })
    ).toBeTruthy()
    await waitFor(() => expect(mocks.addWorkout).toHaveBeenCalled())
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('shows a thrown error as text and clears the spinner', async () => {
    mocks.addWorkout.mockRejectedValue(new Error('offline'))
    render(<Harness />)

    fireEvent.click(await screen.findByRole('button', { name: 'Add Workout' }))

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('offline', expect.anything())
    )
    expect(screen.getByRole('button', { name: 'Add Workout' })).toBeTruthy()
  })
})

describe('ExerciseList form', () => {
  it('leaves blank rows out of the saved workout', async () => {
    mocks.addWorkout.mockResolvedValue(undefined)
    render(<Harness />)
    await screen.findByDisplayValue('bench 100 5')
    fireEvent.click(screen.getByRole('button', { name: 'Add Exercise' }))
    expect(screen.getAllByText(/^Exercise \d$/)).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Add Workout' }))
    await waitFor(() =>
      expect(mocks.addWorkout).toHaveBeenCalledWith('push', [
        { id: 'a', text: 'bench 100 5' },
      ])
    )
  })

  it('tabs from the title straight to the first exercise', async () => {
    const { container } = render(<Harness />)
    const exercise = await screen.findByDisplayValue('bench 100 5')
    // The clear button shows only while the title has focus.
    fireEvent.focus(screen.getByLabelText('Workout Title'))
    expect(screen.getByLabelText('Clear input')).toBeTruthy()
    const stops = [
      ...container.querySelectorAll<HTMLElement>('input, button'),
    ].filter(el => el.tabIndex >= 0)
    expect(stops[0]).toBe(screen.getByLabelText('Workout Title'))
    expect(stops[1]).toBe(exercise)
  })
})

describe('ExerciseList not in history', () => {
  it('nameless exercise shows not in history', async () => {
    render(<Harness />)
    const input = await screen.findByDisplayValue('bench 100 5')
    expect(screen.queryByText('not in history')).toBeNull()

    fireEvent.change(input, { target: { value: '100 5' } })
    expect(await screen.findByText('not in history')).toBeTruthy()

    fireEvent.change(input, { target: { value: 'bench 100 5' } })
    await waitFor(() =>
      expect(screen.queryByText('not in history')).toBeNull()
    )
  })
})
