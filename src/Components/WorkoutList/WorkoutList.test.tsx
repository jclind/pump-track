import React, { useEffect, useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import WorkoutList from './WorkoutList'
import { WorkoutDataType } from '../../types'
import { parseExercise } from '../../util/parseExercise'

const mocks = vi.hoisted(() => ({
  getUniqueTitles: vi.fn(),
  getWorkouts: vi.fn(),
  updateExercise: vi.fn(),
  updateWorkout: vi.fn(),
  deleteWorkout: vi.fn(),
  toastError: vi.fn(),
  toastPromise: vi.fn(),
}))

vi.mock('../../services/tracker', () => ({
  getUniqueTitles: mocks.getUniqueTitles,
  getWorkouts: mocks.getWorkouts,
  updateExercise: mocks.updateExercise,
  updateWorkout: mocks.updateWorkout,
  deleteWorkout: mocks.deleteWorkout,
}))
vi.mock('react-hot-toast', () => ({
  default: { error: mocks.toastError, promise: mocks.toastPromise },
}))

const pushDay = (): WorkoutDataType => ({
  id: 'w1',
  name: 'push',
  date: new Date(2026, 9, 1).getTime(),
  exercises: [
    parseExercise('bench 135 5', 'e1'),
    parseExercise('dips 0 10', 'e2'),
  ],
})

// Set by Harness, so a test can add a workout the way the form does.
let setList: React.Dispatch<React.SetStateAction<WorkoutDataType[]>>
const Harness = () => {
  const [workoutList, setWorkoutList] = useState<WorkoutDataType[]>([])
  useEffect(() => {
    setList = setWorkoutList
  }, [])
  const [loading, setLoading] = useState(false)
  return (
    <WorkoutList
      workoutList={workoutList}
      setWorkoutList={setWorkoutList}
      loading={loading}
      setLoading={setLoading}
      currWorkoutTitle=''
    />
  )
}

// TextareaAutosize renders a hidden copy of each textarea for measuring.
const field = (value: string) => {
  const visible = screen
    .getAllByDisplayValue(value)
    .filter(el => el.getAttribute('aria-hidden') !== 'true')
  expect(visible).toHaveLength(1)
  return visible[0]
}

const editTextarea = (from: string, to: string) => {
  const textarea = field(from)
  fireEvent.focus(textarea)
  fireEvent.change(textarea, { target: { value: to } })
  fireEvent.blur(textarea)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getUniqueTitles.mockResolvedValue(['push'])
  mocks.getWorkouts.mockResolvedValue({
    data: [pushDay()],
    lastDoc: null,
    totalResults: 1,
  })
  mocks.updateExercise.mockResolvedValue([])
  mocks.updateWorkout.mockResolvedValue(undefined)
})

describe('WorkoutList edits', () => {
  it('builds a second edit in the same workout on the first one', async () => {
    render(<Harness />)
    await screen.findByText('Past Workouts')

    editTextarea('bench 135 5', 'bench 140 5')
    editTextarea('dips 0 10', 'dips 25 10')

    expect(mocks.updateExercise).toHaveBeenCalledTimes(2)
    const [workoutSent, exerciseSent] = mocks.updateExercise.mock.calls[1]
    expect(workoutSent.exercises[0].originalString).toBe('bench 140 5')
    expect(exerciseSent.originalString).toBe('dips 25 10')
  })

  it('puts the old text back and shows a text error when the save fails', async () => {
    mocks.updateExercise.mockRejectedValue(new Error('offline'))
    render(<Harness />)
    await screen.findByText('Past Workouts')

    editTextarea('bench 135 5', 'bench 140 5')

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        'Edit not saved: offline',
        expect.anything()
      )
    )
    expect(field('bench 135 5')).toBeTruthy()
  })

  it('saves a renamed title lowercased', async () => {
    render(<Harness />)
    await screen.findByText('Past Workouts')

    const input = field('push')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Push Day' } })
    fireEvent.blur(input)

    expect(mocks.updateWorkout).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'w1' }),
      { name: 'push day' }
    )
    expect(field('push day')).toBeTruthy()
  })
})

describe('WorkoutList delete', () => {
  it('needs a confirm and keeps the workout when the delete fails', async () => {
    mocks.deleteWorkout.mockRejectedValue(new Error('permission-denied'))
    render(<Harness />)
    await screen.findByText('Past Workouts')

    fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByText('Delete'))
    expect(mocks.deleteWorkout).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('Confirm'))
    expect(mocks.deleteWorkout).toHaveBeenCalledWith('w1')
    await Promise.resolve()
    expect(field('bench 135 5')).toBeTruthy()
  })
})

describe('WorkoutList delete guard', () => {
  const confirmDelete = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByText('Delete'))
    fireEvent.click(screen.getByText('Confirm'))
  }

  it('ignores a second delete while the first is in flight', async () => {
    let finish: (() => void) | undefined
    mocks.deleteWorkout.mockImplementation(
      () => new Promise<void>((_, reject) => (finish = () => reject(new Error('x'))))
    )
    render(<Harness />)
    await screen.findByText('Past Workouts')

    confirmDelete()
    confirmDelete()
    expect(mocks.deleteWorkout).toHaveBeenCalledTimes(1)

    // Once the first settles, a retry goes through.
    finish!()
    await waitFor(() => expect(field('bench 135 5')).toBeTruthy())
    await Promise.resolve()
    confirmDelete()
    expect(mocks.deleteWorkout).toHaveBeenCalledTimes(2)
  })
})

describe('WorkoutList paging', () => {
  it('works out Load More for a new filter from the filtered results only', async () => {
    mocks.getWorkouts
      .mockResolvedValueOnce({ data: [pushDay()], lastDoc: null, totalResults: 1 })
      .mockResolvedValueOnce({ data: [pushDay()], lastDoc: null, totalResults: 2 })
    render(<Harness />)
    await screen.findByText('Past Workouts')
    expect(screen.queryByText('Load More')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'push' }))

    expect(await screen.findByText('Load More')).toBeTruthy()
    expect(mocks.getWorkouts.mock.calls[1][2]).toBe('push')
  })
})

describe('WorkoutList not in history', () => {
  it('marks a saved exercise with no name, and only that one', async () => {
    mocks.getWorkouts.mockResolvedValue({
      data: [
        {
          ...pushDay(),
          exercises: [
            parseExercise('bench 135 5', 'e1'),
            parseExercise('100 5', 'e2'),
            // A blank row left in the form when the workout was saved.
            parseExercise('', 'e3'),
          ],
        },
      ],
      lastDoc: null,
      totalResults: 1,
    })
    render(<Harness />)
    await screen.findByText('Past Workouts')
    field('100 5')
    expect(screen.getAllByText('not in history')).toHaveLength(1)
    expect(screen.getAllByLabelText('Exercise')).toHaveLength(2)
  })
})

// GitHub issue 22: the titles were read once, when the page opened.
describe('WorkoutList title filters', () => {
  const chips = () =>
    [...document.querySelectorAll('.workout-titles-list button')].map(
      el => el.textContent
    )

  it("shows a new user's first title after they add a workout", async () => {
    mocks.getUniqueTitles.mockResolvedValue([])
    mocks.getWorkouts.mockResolvedValue({ data: [], lastDoc: null, totalResults: 0 })
    render(<Harness />)
    await waitFor(() => expect(mocks.getWorkouts).toHaveBeenCalled())

    mocks.getUniqueTitles.mockResolvedValue(['push'])
    act(() => setList(prev => [pushDay(), ...prev]))
    await waitFor(() => expect(chips()).toEqual(['push']))
  })

  it('shows the new title after a rename is saved', async () => {
    let save = () => {}
    mocks.updateWorkout.mockReturnValue(
      new Promise<void>(resolve => {
        save = resolve
      })
    )
    render(<Harness />)
    await waitFor(() => expect(chips()).toEqual(['push']))

    const title = field('push')
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: 'chest' } })
    fireEvent.blur(title)
    mocks.getUniqueTitles.mockResolvedValue(['chest'])
    await act(async () => save())
    await waitFor(() => expect(chips()).toEqual(['chest']))
  })

  it('drops a title when its last workout is gone', async () => {
    mocks.getUniqueTitles.mockResolvedValue(['push', 'legs'])
    mocks.getWorkouts.mockResolvedValue({
      data: [pushDay(), { ...pushDay(), id: 'w2', name: 'legs' }],
      lastDoc: null,
      totalResults: 2,
    })
    render(<Harness />)
    await waitFor(() => expect(chips()).toEqual(['push', 'legs']))

    mocks.getUniqueTitles.mockResolvedValue(['push'])
    act(() => setList(prev => prev.filter(w => w.id !== 'w2')))
    await waitFor(() => expect(chips()).toEqual(['push']))
  })

  it('keeps the active title on screen, so the filter can be turned off', async () => {
    mocks.getUniqueTitles.mockResolvedValue(['push', 'legs', 'pull'])
    render(<Harness />)
    await waitFor(() => expect(chips()).toEqual(['push', 'legs', 'pull']))
    fireEvent.click(screen.getByRole('button', { name: 'pull' }))

    mocks.getUniqueTitles.mockResolvedValue(['push', 'legs', 'core', 'pull'])
    act(() => setList(prev => [{ ...pushDay(), id: 'w3', name: 'core' }, ...prev]))
    await waitFor(() => expect(chips()).toEqual(['push', 'legs', 'pull']))
    expect(screen.getByRole('button', { name: 'pull' }).className).toContain('active')
  })

  it('ignores an older reply that arrives last', async () => {
    render(<Harness />)
    await waitFor(() => expect(chips()).toEqual(['push']))
    const replies: ((titles: string[]) => void)[] = []
    mocks.getUniqueTitles.mockImplementation(
      () => new Promise(resolve => replies.push(resolve))
    )
    act(() => setList(prev => [{ ...pushDay(), id: 'w4' }, ...prev]))
    act(() => setList(prev => [{ ...pushDay(), id: 'w5' }, ...prev]))
    expect(replies).toHaveLength(2)
    await act(async () => {
      replies[1](['push', 'new'])
      replies[0](['push', 'old'])
    })
    expect(chips()).toEqual(['push', 'new'])
  })
})
