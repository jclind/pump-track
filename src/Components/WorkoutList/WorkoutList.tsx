import React, { useEffect, useRef, useState } from 'react'
import './WorkoutList.scss'
import { ExerciseDataType, WorkoutDataType } from '../../types'
import { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore'
import {
  deleteWorkout,
  getUniqueTitles,
  getWorkouts,
  updateExercise,
  updateWorkout,
} from '../../services/tracker'
import { hasMoreResults } from '../../util/hasMoreResults'

const WORKOUTS_PER_PAGE = 15
import { formatDateToString } from '../../util/dateUtil'
import { parseExercise } from '../../util/parseExercise'
import NotInHistory from '../NotInHistory/NotInHistory'
import { BsChevronCompactDown } from 'react-icons/bs'
import ActionsDropdown from '../ActionsDropdown/ActionsDropdown'
import { BsTrashFill } from 'react-icons/bs'
import toast from 'react-hot-toast'
import TextareaAutosize from '@mui/material/TextareaAutosize'
import { TailSpin } from 'react-loader-spinner'
import { calculateInputWidth } from '../../util/calculateInputWidth'
import { errorMessage } from '../../util/errorMessage'

type ExerciseItemProps = {
  exercise: ExerciseDataType
  handleUpdateExercise: (exerciseID: string, updatedExerciseStr: string) => void
}
const ExerciseItem = ({
  exercise,
  handleUpdateExercise,
}: ExerciseItemProps) => {
  const [editedStr, setEditedStr] = useState(exercise.originalString)
  const [isFocused, setIsFocused] = useState(false)

  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter') {
      if (textareaRef.current) {
        textareaRef.current.blur()
      }
    }
  }

  const handleFocus = () => {
    setIsFocused(true)
  }
  const handleBlur = () => {
    setIsFocused(false)
    if (!editedStr.trim()) {
      setEditedStr(exercise.originalString)
    } else if (editedStr.trim() !== exercise.originalString) {
      handleUpdateExercise(exercise.id, editedStr.trim())
    }
  }

  const textarea = (
    <TextareaAutosize
      className={`exercise ${isFocused ? 'focused' : 'blurred'}`}
      aria-label='Exercise'
      value={editedStr}
      onChange={e => setEditedStr(e.target.value)}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      ref={textareaRef}
      key={exercise.id}
    />
  )
  if (exercise.name) return textarea
  return (
    <div className='exercise-item'>
      {textarea}
      <NotInHistory hidden={isFocused} />
    </div>
  )
}

type WorkoutTitleProps = {
  title: string
  handleUpdateTitle: (updatedTitle: string) => void
}

const WorkoutTitle = ({ title, handleUpdateTitle }: WorkoutTitleProps) => {
  const [editedStr, setEditedStr] = useState(title)
  const [isFocused, setIsFocused] = useState(false)

  const inputRef = useRef<HTMLInputElement>(null)

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      if (inputRef.current) {
        inputRef.current.blur()
      }
    }
  }

  const handleBlur = () => {
    setIsFocused(false)
    if (!editedStr.trim()) {
      setEditedStr(title)
    } else if (editedStr.trim() !== title) {
      handleUpdateTitle(editedStr.trim())
    }
  }

  return (
    <input
      className={`workout-title ${isFocused ? 'focused' : 'blurred'}`}
      aria-label='Workout title'
      value={editedStr}
      onChange={e => {
        setEditedStr(e.target.value)
      }}
      onFocus={e => {
        setIsFocused(true)
        e.target.select()
      }}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      ref={inputRef}
      style={{ width: calculateInputWidth(editedStr, 'Nunito', 10) }}
    />
  )
}

type WorkoutListProps = {
  workoutList: WorkoutDataType[]
  setWorkoutList: React.Dispatch<React.SetStateAction<WorkoutDataType[]>>
  loading: boolean
  setLoading: React.Dispatch<React.SetStateAction<boolean>>
  currWorkoutTitle: string
}

const WorkoutList = ({
  workoutList,
  setWorkoutList,
  setLoading,
}: WorkoutListProps) => {
  // Workout ids with a delete in flight. A second click before the first
  // settles would decrement the titles twice.
  const deletingIds = useRef(new Set<string>())
  const [lastDoc, setLastDoc] = useState<QueryDocumentSnapshot<
    DocumentData,
    DocumentData
  > | null>(null)
  const [isMoreData, setIsMoreData] = useState(true)
  const [moreLoading, setMoreLoading] = useState(false)
  const [nameFilter, setNameFilter] = useState<string | null>(null)
  const [workoutTitles, setWorkoutTitles] = useState<string[]>([])

  const titleRef = useRef<HTMLHeadingElement>(null)
  const scrollParentRef = useRef<HTMLDivElement>(null)

  // Counts the title reads, so an older reply can't replace a newer one.
  const titlesRead = useRef(0)
  const refreshTitles = () => {
    const read = ++titlesRead.current
    return getUniqueTitles('workoutTitles').then(res => {
      if (res && read === titlesRead.current) setWorkoutTitles(res)
    })
  }

  useEffect(() => {
    setLoading(true)
    getNextWorkouts(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The form and the import add workouts from outside, after they save, and a
  // delete drops one. All of them change the length. A rename doesn't, so
  // handleUpdateTitle refreshes the titles itself.
  useEffect(() => {
    refreshTitles()
  }, [workoutList.length])

  useEffect(() => {
    if (nameFilter !== null) {
      getNextWorkouts(null, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nameFilter])

  const handleScroll = () => {
    if (titleRef?.current) {
      titleRef.current.scrollIntoView({ behavior: 'smooth' })
    }
  }

  const getNextWorkouts = (
    lastDoc: QueryDocumentSnapshot<DocumentData, DocumentData> | null,
    newQuery: boolean = false
  ) => {
    setMoreLoading(true)
    getWorkouts(WORKOUTS_PER_PAGE, lastDoc, nameFilter)
      .then(res => {
        if (res?.data) {
          const updatedWorkoutList = newQuery
            ? res.data
            : [...workoutList, ...res.data]
          setWorkoutList(updatedWorkoutList)
          setLastDoc(res.lastDoc)
          setIsMoreData(
            hasMoreResults(
              res.totalResults,
              updatedWorkoutList.length,
              res.data,
              WORKOUTS_PER_PAGE
            )
          )
        }
      })
      .catch((error: unknown) => {
        console.log(error)
        toast.error(errorMessage(error), { position: 'bottom-center' })
      })
      .finally(() => {
        setLoading(false)
        setMoreLoading(false)
      })
  }

  const replaceWorkout = (
    workoutID: string,
    update: (workout: WorkoutDataType) => WorkoutDataType
  ) => {
    setWorkoutList(prev =>
      prev.map(workout =>
        workout.id === workoutID ? update(workout) : workout
      )
    )
  }

  const setExerciseInList = (workoutID: string, exercise: ExerciseDataType) => {
    replaceWorkout(workoutID, workout => ({
      ...workout,
      exercises: workout.exercises.map(ex =>
        ex.id === exercise.id ? exercise : ex
      ),
    }))
  }

  if (workoutList.length <= 0 && !nameFilter) return null

  // The active title keeps its button even when it falls out of the top 3,
  // because that button is how the filter gets turned off.
  const topTitles = workoutTitles.slice(0, 3)
  const shownTitles =
    nameFilter && !topTitles.includes(nameFilter)
      ? [...topTitles.slice(0, 2), nameFilter]
      : topTitles

  return (
    <div className='workout-list-container' ref={scrollParentRef}>
      <button
        className='scroll-to-workouts-btn btn-no-styles'
        onClick={handleScroll}
      >
        Workouts{' '}
        <div className='icons'>
          <BsChevronCompactDown className='icon' />
          <BsChevronCompactDown className='icon' />
        </div>
      </button>
      <div className='title-content'>
        <h5 className='title' ref={titleRef}>
          Past Workouts
        </h5>

        <div className='workout-titles-list'>
          {shownTitles.map(title => {
            return (
              <button
                key={title}
                className={`btn-no-styles ${
                  title === nameFilter ? 'active' : ''
                }`}
                onClick={() =>
                  setNameFilter(() => {
                    if (nameFilter === title) return ''
                    return title
                  })
                }
              >
                {title}
              </button>
            )
          })}
        </div>
      </div>
      <div className='workout-list'>
        {workoutList.map(workout => {
          // The list is updated before the save, so a second edit in the
          // same workout builds on the first. A failed save puts back only
          // the exercise it changed.
          const handleUpdateExercise = (
            exerciseID: string,
            updatedExerciseStr: string
          ) => {
            const currExercise = workout.exercises.find(
              ex => ex.id === exerciseID
            )
            if (
              !currExercise ||
              currExercise.originalString === updatedExerciseStr
            )
              return
            const parsedExercise = parseExercise(updatedExerciseStr, exerciseID)
            setExerciseInList(workout.id, parsedExercise)
            updateExercise(workout, parsedExercise).catch((error: unknown) => {
              console.log(error)
              setExerciseInList(workout.id, currExercise)
              toast.error(`Edit not saved: ${errorMessage(error)}`, {
                position: 'bottom-center',
              })
            })
          }
          const handleUpdateTitle = (updatedTitle: string) => {
            const name = updatedTitle.toLowerCase().trim()
            if (!name || workout.name === name) return
            const previousName = workout.name
            replaceWorkout(workout.id, w => ({ ...w, name }))
            updateWorkout(workout, { name }).then(
              refreshTitles,
              (error: unknown) => {
                console.log(error)
                replaceWorkout(workout.id, w => ({ ...w, name: previousName }))
                toast.error(`Title not saved: ${errorMessage(error)}`, {
                  position: 'bottom-center',
                })
              }
            )
          }
          const date = workout.date

          const handleDeleteWorkout = () => {
            if (deletingIds.current.has(workout.id)) return
            deletingIds.current.add(workout.id)
            const deletePromise = deleteWorkout(workout.id).finally(() => {
              deletingIds.current.delete(workout.id)
            })
            // toast.promise shows the failure.
            deletePromise.then(
              () => {
                setWorkoutList(prev => prev.filter(w => w.id !== workout.id))
              },
              () => {}
            )
            toast.promise(
              deletePromise,
              {
                loading: 'Deleting...',
                success: 'Workout Deleted',
                error: 'Failed To Delete',
              },
              {
                position: 'bottom-center',
              }
            )
          }

          return (
            <div className='single-workout' key={workout.id}>
              <div className='head'>
                <WorkoutTitle
                  // Remount when the stored title changes, so the input
                  // shows the saved form or the title a failed save restored.
                  key={workout.name}
                  title={workout.name}
                  handleUpdateTitle={handleUpdateTitle}
                />
                {date && <div className='date'>{formatDateToString(date)}</div>}
                <div className='actions'>
                  <ActionsDropdown
                    buttons={[
                      {
                        text: 'Delete',
                        icon: <BsTrashFill className='icon' />,
                        type: 'danger',
                        confirm: true,
                        action: handleDeleteWorkout,
                      },
                    ]}
                  />
                </div>
              </div>
              <div className='exercise-list'>
                {/* The form used to save blank rows, so old workouts hold some. */}
                {workout.exercises
                  .filter(exercise => exercise.originalString.trim())
                  .map(exercise => (
                    <ExerciseItem
                      key={`${exercise.id}:${exercise.originalString}`}
                      exercise={exercise}
                      handleUpdateExercise={handleUpdateExercise}
                    />
                  ))}
              </div>
            </div>
          )
        })}
        {isMoreData && (
          <button
            className='btn-no-styles load-more'
            disabled={moreLoading}
            onClick={() => getNextWorkouts(lastDoc)}
          >
            {moreLoading ? (
              <TailSpin
                height='25'
                width='25'
                color='#303841'
                ariaLabel='loading'
              />
            ) : (
              'Load More'
            )}
          </button>
        )}
      </div>
    </div>
  )
}

export default WorkoutList
