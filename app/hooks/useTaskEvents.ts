import { useEffect, useRef, useState, useCallback } from 'react'

export type TaskEvent = {
  task_id: string
  status: 'PENDING' | 'STARTED' | 'PROGRESS' | 'SUCCESS' | 'FAILURE'
  progress?: number
  message?: string
  result?: any
  error?: string
}

type UseTaskEventsOptions = {
  onEvent?: (event: TaskEvent) => void
  onError?: (error: Error) => void
  retryInterval?: number
  maxRetries?: number
  onMaxRetriesReached?: () => void
}

/**
 * React hook for subscribing to SSE task events from the FastAPI backend
 * with automatic reconnection and fallback handling
 */
export function useTaskEvents(
  taskId: string | null,
  options: UseTaskEventsOptions = {}
) {
  const {
    onEvent,
    onError,
    retryInterval = 3000,
    maxRetries = 5, // Increased max retries
    onMaxRetriesReached
  } = options

  const [isConnected, setIsConnected] = useState(false)
  const eventSourceRef = useRef<EventSource | null>(null)
  const retryCountRef = useRef(0)
  const retryTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const baseUrl = process.env.NEXT_PUBLIC_API_BASE_URL || ''

  // Cleanup function to properly manage connections and timeouts
  const cleanup = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close()
      eventSourceRef.current = null
    }
    if (retryTimeoutRef.current) {
      clearTimeout(retryTimeoutRef.current)
      retryTimeoutRef.current = null
    }
    setIsConnected(false)
  }, [])

  // Reset retry count when taskId changes
  useEffect(() => {
    retryCountRef.current = 0
  }, [taskId])

  useEffect(() => {
    const connect = () => {
      if (!taskId || !baseUrl || !window.EventSource) {
        return false
      }

      cleanup() // Clean up before new connection attempt

      try {
        // Create new EventSource connection
        const eventSource = new EventSource(
          `${baseUrl}/api/events/${taskId}`,
          { withCredentials: false }
        )

        eventSourceRef.current = eventSource

        // Handle successful connection
        eventSource.onopen = () => {
          setIsConnected(true)
          retryCountRef.current = 0 // Reset retry count on successful connection
        }

        // Handle incoming messages
        eventSource.onmessage = (e) => {
          try {
            const data = JSON.parse(e.data) as TaskEvent
            onEvent?.(data)
            retryCountRef.current = 0 // Reset retry count on successful message
          } catch (err) {
            console.warn('Failed to parse SSE message:', err)
            onError?.(new Error('Invalid event data received'))
          }
        }

        // Handle errors and reconnection
        eventSource.onerror = (e) => {
          cleanup()

          // Don't retry if connection was intentionally closed
          if (eventSource.readyState === EventSource.CLOSED) {
            return
          }

          // Attempt reconnection with exponential backoff
          if (retryCountRef.current < maxRetries) {
            const delay = retryInterval * Math.pow(2, retryCountRef.current)
            retryCountRef.current++
            retryTimeoutRef.current = setTimeout(connect, delay)
          } else {
            onError?.(new Error('Max reconnection attempts reached'))
            onMaxRetriesReached?.()
          }
        }

        return true
      } catch (err) {
        console.error('Failed to establish SSE connection:', err)
        onError?.(new Error('Failed to connect to event stream'))
        return false
      }
    }

    const connected = connect()
    setIsConnected(connected)

    // At the end of your useEffect
    return cleanup
  }, [taskId, baseUrl, onEvent, onError, retryInterval, maxRetries])

  return {
    isConnected,
    disconnect: () => {
      if (eventSourceRef.current) {
        eventSourceRef.current.close()
        eventSourceRef.current = null
      }
      setIsConnected(false)
    }
  }
}