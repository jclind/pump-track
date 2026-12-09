import React from 'react'

type Props = {
  fallback: React.ReactNode
  children: React.ReactNode
}

type State = { hasError: boolean }

// Shows the fallback instead of a blank page when a render throws.
// React only supports this as a class component.
class ErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false }

  static getDerivedStateFromError(): State {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error(error, info.componentStack)
  }

  render() {
    return this.state.hasError ? this.props.fallback : this.props.children
  }
}

export default ErrorBoundary
