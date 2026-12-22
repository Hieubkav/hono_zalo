import { useEffect, useRef, useState } from 'react'
import type { RealtimeEvent } from '../shared/types'
import { getSavedToken } from './api'

export function useRealtime(onEvent: (event: RealtimeEvent) => void) {
  const [connected, setConnected] = useState(false)
  const [clients, setClients] = useState(1)
  const handlerRef = useRef(onEvent)
  handlerRef.current = onEvent

  useEffect(() => {
    let ws: WebSocket | null = null
    let closedByUser = false
    let reconnectTimer: number | undefined
    let pingTimer: number | undefined
    let retryDelay = 800

    const connect = () => {
      if (closedByUser) return
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      const token = getSavedToken()
      const qs = token ? `?token=${encodeURIComponent(token)}` : ''
      const url = `${protocol}//${window.location.host}/ws${qs}`

      ws = new WebSocket(url)

      ws.onopen = () => {
        setConnected(true)
        retryDelay = 800
        pingTimer = window.setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) ws.send('ping')
        }, 25000)
      }

      ws.onmessage = (ev) => {
        if (ev.data === 'pong') return
        try {
          const event = JSON.parse(String(ev.data)) as RealtimeEvent
          if (event.type === 'connected' || event.type === 'presence') {
            setClients(event.clients)
          }
          handlerRef.current(event)
        } catch {
          // ignore malformed messages
        }
      }

      ws.onclose = () => {
        setConnected(false)
        if (pingTimer) window.clearInterval(pingTimer)
        if (!closedByUser) {
          reconnectTimer = window.setTimeout(connect, retryDelay)
          retryDelay = Math.min(retryDelay * 1.8, 12000)
        }
      }

      ws.onerror = () => {
        ws?.close()
      }
    }

    connect()

    return () => {
      closedByUser = true
      if (pingTimer) window.clearInterval(pingTimer)
      if (reconnectTimer) window.clearTimeout(reconnectTimer)
      ws?.close()
    }
  }, [])

  return { connected, clients }
}
