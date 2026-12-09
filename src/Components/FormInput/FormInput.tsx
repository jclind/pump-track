import React, { useId, useState } from 'react'
import './FormInput.scss'
import { AiFillCloseCircle } from 'react-icons/ai'
import {
  removeTextAfterSubstring,
  removeTextBeforeSubstring,
} from '../../util/stringModifiers'

type FormInputProps = {
  val: string
  setVal: React.Dispatch<React.SetStateAction<string>>
  label: string
  LabelInfo?: React.ReactNode
  placeholder?: string
  inputID?: string
  onEnter?: (nextID: string | null) => void
  onBackspaceEmpty?: () => void
  nextID?: string | null
  inputRef?: React.RefObject<HTMLInputElement | null>
  nextFocusRef?: React.RefObject<HTMLInputElement | null>
  suggestedText?: string
}

const FormInput = ({
  val,
  setVal,
  label,
  LabelInfo,
  placeholder,
  inputID,
  onEnter,
  onBackspaceEmpty,
  nextID = null,
  inputRef,
  nextFocusRef,
  suggestedText,
}: FormInputProps) => {
  const [isFocused, setIsFocused] = useState(false)

  const faded = val && !isFocused

  const handleClearInput = (
    e: React.MouseEvent<HTMLButtonElement, MouseEvent>
  ) => {
    e.preventDefault()
    e.stopPropagation()
    setVal('')
  }

  const handleKeyPress = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      if (suggestedText && val && suggestedText.includes(val.toLowerCase())) {
        setVal(suggestedText + ' ')
      } else if (onEnter) {
        e.preventDefault()
        onEnter(nextID)
      } else if (nextFocusRef && nextFocusRef.current) {
        e.preventDefault()
        nextFocusRef.current.focus()
      }
    } else if (!val && onBackspaceEmpty && e.key === 'Backspace') {
      e.preventDefault()
      onBackspaceEmpty()
    } else if (e.key === 'Tab') {
      if (suggestedText && val && suggestedText.includes(val.toLowerCase())) {
        e.preventDefault()
        setVal(suggestedText + ' ')
      }
    }
  }

  const generatedID = useId()
  const id = inputID ?? generatedID

  return (
    <div className={`input-container ${LabelInfo ? 'with-info' : ''}`}>
      <label htmlFor={id} className={faded ? 'fade' : ''}>
        {label}
      </label>
      <div className='input'>
        <input
          type='text'
          value={val}
          className={faded ? 'fade' : ''}
          onChange={e => setVal(e.target.value)}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setIsFocused(false)}
          onKeyDown={handleKeyPress}
          placeholder={placeholder}
          ref={inputRef}
          id={id}
        />
        {isFocused && val ? (
          <button
            className='btn-no-styles clear-btn'
            onMouseDown={handleClearInput}
            // It goes away when the input loses focus, so tabbing to it
            // would land nowhere.
            tabIndex={-1}
            aria-label='Clear input'
          >
            <AiFillCloseCircle className='icon' />
          </button>
        ) : null}
        {isFocused && suggestedText && val && (
          <div className='suggested-text'>
            <span className='invisible'>
              {removeTextAfterSubstring(suggestedText, val.toLowerCase())}
            </span>
            <span>{`${removeTextBeforeSubstring(
              suggestedText,
              val.toLowerCase()
            )}`}</span>
          </div>
        )}
      </div>
      {/* After the input, so Tab reaches the input first. The stylesheet
          puts it beside the label. */}
      {LabelInfo}
    </div>
  )
}

export default FormInput
