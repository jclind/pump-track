import React from 'react'
import './NotInHistory.scss'

// Shown for an exercise line with no name, like "100 5". The sets still
// parse and save, but history and suggestions key on the name, so the line
// never shows up there. Hidden, it keeps its space, so the rows below don't
// move under a click.
const NotInHistory = ({ hidden = false }: { hidden?: boolean }) => (
  <div
    className='not-in-history'
    style={hidden ? { visibility: 'hidden' } : undefined}
  >
    not in history
  </div>
)

export default NotInHistory
