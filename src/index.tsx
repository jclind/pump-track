import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.scss'
import 'normalize.css'
import { BrowserRouter } from 'react-router-dom'
import ErrorFallback from './Components/ErrorFallback/ErrorFallback'
import ErrorBoundary from './Components/ErrorBoundary/ErrorBoundary'

const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement)
root.render(
  <React.StrictMode>
    <ErrorBoundary fallback={<ErrorFallback />}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ErrorBoundary>
  </React.StrictMode>
)
