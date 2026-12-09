import React from 'react'
import './NotInHistory.scss'

// Shown for an exercise line with no name, like "100 5". The sets still
// parse and save, but history and suggestions key on the name, so the line
// never shows up there.
const NotInHistory = () => <div className='not-in-history'>not in history</div>

export default NotInHistory
