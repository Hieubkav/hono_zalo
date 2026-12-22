import { DurableObject } from 'cloudflare:workers'
import type { Env } from './env'
import type { RealtimeEvent } from '../shared/types'

/**
 * DriveHub — SQLite Durable Object using the WebSocket Hibernation API.
 * Keeps thousands of open Drive tabs connected at $0 idle duration cost
 * and broadcasts upload/rename/move/delete events instantaneously.
 */
export class DriveHub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    // Auto-reply to client heartbeats without waking the isolate.
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('ping', 'pong'),
    )
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/count') {
      return Response.json({ clients: this.ctx.getWebSockets().length })
    }

    if (url.pathname === '/broadcast' && request.method === 'POST') {
      const event = (await request.json()) as RealtimeEvent
      this.broadcast(event)
      return Response.json({ ok: true, clients: this.ctx.getWebSockets().length })
    }

    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair()
      const [client, server] = Object.values(pair)

      this.ctx.acceptWebSocket(server)

      const clients = this.ctx.getWebSockets().length
      server.send(
        JSON.stringify({
          type: 'connected',
          clients,
          ts: Date.now(),
        } satisfies RealtimeEvent),
      )

      this.broadcast(
        {
          type: 'presence',
          clients,
          ts: Date.now(),
        },
        server,
      )

      return new Response(null, { status: 101, webSocket: client })
    }

    return new Response('Not found', { status: 404 })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string') return
    if (message === 'ping') {
      ws.send('pong')
      return
    }
    if (message === 'presence') {
      ws.send(
        JSON.stringify({
          type: 'presence',
          clients: this.ctx.getWebSockets().length,
          ts: Date.now(),
        } satisfies RealtimeEvent),
      )
    }
  }

  async webSocketClose(ws: WebSocket) {
    try {
      ws.close(1000, 'closed')
    } catch {
      // ignore already-closed socket
    }
    this.broadcast(
      {
        type: 'presence',
        clients: Math.max(0, this.ctx.getWebSockets().length - 1),
        ts: Date.now(),
      },
      ws,
    )
  }

  async webSocketError(ws: WebSocket) {
    try {
      ws.close(1011, 'error')
    } catch {
      // ignore
    }
  }

  private broadcast(event: RealtimeEvent, exclude?: WebSocket) {
    const payload = JSON.stringify(event)
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue
      try {
        ws.send(payload)
      } catch {
        try {
          ws.close(1011, 'send failed')
        } catch {
          // ignore
        }
      }
    }
  }
}

export function getHub(env: Env) {
  const id = env.DRIVE_HUB.idFromName('global')
  return env.DRIVE_HUB.get(id)
}

export async function emitRealtime(env: Env, event: RealtimeEvent) {
  try {
    const hub = getHub(env)
    await hub.fetch('https://hub.internal/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    })
  } catch {
    // Non-fatal: never fail CRUD operations if broadcast hiccups
  }
}

export async function getRealtimeCount(env: Env): Promise<number> {
  try {
    const hub = getHub(env)
    const res = await hub.fetch('https://hub.internal/count')
    if (!res.ok) return 0
    const data = (await res.json()) as { clients?: number }
    return data.clients ?? 0
  } catch {
    return 0
  }
}
