export function buildOpenApiSpec(origin: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'EdgeDrive REST API (Hono + R2 + Backblaze B2)',
      version: '1.0.0',
      description:
        'High-speed personal cloud drive API with automatic R2/B2 tiering, direct presigned uploads, edge caching, scoped API keys, and WebSocket Hibernation realtime sync.',
    },
    servers: [{ url: origin }],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer' },
        apiKeyHeader: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
      },
    },
    security: [{ bearerAuth: [] }, { apiKeyHeader: [] }],
    paths: {
      '/api/health': {
        get: { summary: 'Health check', responses: { '200': { description: 'OK' } } },
      },
      '/api/stats': {
        get: {
          summary: 'Get R2/B2 storage usage and realtime client count',
          responses: { '200': { description: 'Storage stats JSON' } },
        },
      },
      '/api/files': {
        get: {
          summary: 'List / search files',
          parameters: [
            { name: 'folder', in: 'query', schema: { type: 'string' } },
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'provider', in: 'query', schema: { type: 'string', enum: ['r2', 'b2'] } },
            { name: 'type', in: 'query', schema: { type: 'string', enum: ['image', 'video', 'audio', 'pdf', 'text', 'other'] } },
            { name: 'all', in: 'query', schema: { type: 'string', enum: ['1', '0'] } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 100 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } },
          ],
          responses: { '200': { description: 'List of files' } },
        },
      },
      '/api/files/presign': {
        post: {
          summary: 'Init upload (presigned PUT URL to R2/B2, or direct fallback)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name', 'size'],
                  properties: {
                    name: { type: 'string' },
                    size: { type: 'integer' },
                    mime: { type: 'string' },
                    folder: { type: 'string', default: '/' },
                    tier: { type: 'string', enum: ['auto', 'hot', 'cold'], default: 'auto' },
                    tags: { type: 'array', items: { type: 'string' } },
                    isPublic: { type: 'boolean', default: true },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Upload target info' } },
        },
      },
      '/api/files/upload': {
        post: {
          summary: 'Single-shot multipart upload (great for curl -F file=@...)',
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  required: ['file'],
                  properties: {
                    file: { type: 'string', format: 'binary' },
                    folder: { type: 'string', default: '/' },
                    tier: { type: 'string', enum: ['auto', 'hot', 'cold'], default: 'auto' },
                    isPublic: { type: 'string', enum: ['true', 'false'] },
                  },
                },
              },
            },
          },
          responses: { '201': { description: 'Uploaded DriveFile' } },
        },
      },
      '/api/files/{id}': {
        get: { summary: 'Get file metadata by ID', responses: { '200': { description: 'DriveFile' } } },
        patch: {
          summary: 'Rename, move folder, update tags, or toggle public/private',
          responses: { '200': { description: 'Updated DriveFile' } },
        },
        delete: { summary: 'Delete file from bucket, D1, and edge cache', responses: { '200': { description: 'Deleted' } } },
      },
      '/api/files/{id}/confirm': {
        post: {
          summary: 'Verify uploaded object exists and broadcast realtime event',
          responses: { '200': { description: 'Confirmed DriveFile' } },
        },
      },
      '/api/folders': {
        get: { summary: 'List all folders', responses: { '200': { description: 'Folders list' } } },
        post: { summary: 'Create a folder', responses: { '201': { description: 'Created folder' } } },
        delete: { summary: 'Delete folder (?path=/foo&recursive=1)', responses: { '200': { description: 'Deleted' } } },
      },
      '/api/keys': {
        get: { summary: 'List scoped API keys (hashed, no secrets exposed)', responses: { '200': { description: 'Keys list' } } },
        post: { summary: 'Create scoped API key for external apps', responses: { '201': { description: 'Created API key (raw token shown once)' } } },
      },
      '/api/keys/{id}': {
        delete: { summary: 'Revoke an API key', responses: { '200': { description: 'Revoked' } } },
      },
      '/api/notes': {
        get: {
          summary: 'List Zalo-style saved notes, links, prompts, code & file messages',
          parameters: [
            { name: 'kind', in: 'query', schema: { type: 'string', enum: ['text', 'link', 'prompt', 'code'] } },
            { name: 'pinned', in: 'query', schema: { type: 'string', enum: ['1'] } },
            { name: 'hasFile', in: 'query', schema: { type: 'string', enum: ['1'] } },
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 200 } },
          ],
          responses: { '200': { description: 'Notes list' } },
        },
        post: {
          summary: 'Create a quick note, link, prompt, code snippet, or file message',
          responses: { '201': { description: 'Created DriveNote' } },
        },
      },
      '/api/notes/{id}': {
        patch: { summary: 'Edit note content, title, kind, tags, or pin state', responses: { '200': { description: 'Updated DriveNote' } } },
        delete: { summary: 'Delete a note', responses: { '200': { description: 'Deleted' } } },
      },
      '/files/{key}': {
        get: { summary: 'Stream file with Edge Cache, ETag, and HTTP Range support', responses: { '200': { description: 'File bytes' } } },
      },
      '/ws': {
        get: { summary: 'WebSocket endpoint backed by DriveHub SQLite Durable Object', responses: { '101': { description: 'Switching Protocols' } } },
      },
    },
  }
}
