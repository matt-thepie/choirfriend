#!/usr/bin/env node
// MCP server for choirfriend.
//
// Calls the choirfriend REST API over HTTPS with an API token, so it runs on
// a laptop and adds nothing to the deployed app. The server's own access rules
// stay in charge: the token acts as one member, with that member's roles.
//
// Env:
//   CHOIRFRIEND_URL          base URL (default https://music.sgmc.org.uk)
//   CHOIRFRIEND_TOKEN        API token (cf_…), made on the server with
//                            src/tools/api-token.ts
//   CHOIRFRIEND_ALLOW_WRITES set to 1 to register the tools that change data

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

const BASE = (process.env.CHOIRFRIEND_URL || 'https://music.sgmc.org.uk').replace(/\/+$/, '')
const TOKEN = process.env.CHOIRFRIEND_TOKEN || ''
const ALLOW_WRITES = ['1', 'true', 'yes'].includes((process.env.CHOIRFRIEND_ALLOW_WRITES || '').toLowerCase())
const MAX_CHARS = 60_000

async function api(method, path, body) {
  if (!TOKEN) throw new Error('CHOIRFRIEND_TOKEN is not set')
  const headers = { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
  const text = await res.text()
  let data
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${typeof data === 'string' ? data.slice(0, 500) : JSON.stringify(data)}`)
  return data
}

function out(data) {
  let text = typeof data === 'string' ? data : JSON.stringify(data, null, 2)
  if (text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS) + `\n… truncated (${text.length} chars)`
  return { content: [{ type: 'text', text }] }
}

function tool(server, name, description, shape, fn) {
  server.tool(name, description, shape, async (args) => {
    try { return out(await fn(args)) }
    catch (e) { return { isError: true, content: [{ type: 'text', text: String(e?.message ?? e) }] } }
  })
}

const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

// Pieces, trimmed to what's useful for picking songs (the full piece record
// carries files and annotations).
async function listPieces() {
  const pieces = await api('GET', '/api/pieces')
  return (Array.isArray(pieces) ? pieces : pieces.pieces ?? []).map((p) => ({
    id: p.id, title: p.title, composer: p.composer ?? null, arranger: p.arranger ?? null,
  }))
}

const server = new McpServer({ name: 'choirfriend', version: '1.0.0' })

tool(server, 'whoami', 'Which member the token acts as, their roles, and the API in use.', {}, async () => ({
  api: BASE, writes: ALLOW_WRITES, user: await api('GET', '/auth/whoami'),
}))

tool(server, 'list_pieces', 'The repertoire: id, title, composer, arranger. Optional `query` filters titles (loose match).',
  { query: z.string().optional() },
  async ({ query }) => {
    const pieces = await listPieces()
    if (!query) return pieces
    const q = norm(query)
    return pieces.filter((p) => norm(p.title).includes(q))
  })

tool(server, 'get_piece', 'One piece in full: files, links, section notes.', { id: z.number().int() },
  ({ id }) => api('GET', `/api/pieces/${id}`))

tool(server, 'list_set_lists', 'Every set list this member can see (choir lists and their own personal ones).', {},
  () => api('GET', '/api/setlists'))

tool(server, 'get_set_list', 'One set list with its pieces in order.', { id: z.number().int() },
  ({ id }) => api('GET', `/api/setlists/${id}`))

tool(server, 'match_titles',
  'Match free-text song titles (e.g. a set list pasted from an email) to pieces. Returns, per line, the best ' +
  'matches by title so you can confirm ids before building a set list. Read-only.',
  { titles: z.array(z.string()).min(1) },
  async ({ titles }) => {
    const pieces = await listPieces()
    return titles.map((line) => {
      const q = norm(line)
      const words = q.split(' ').filter((w) => w.length > 1)
      const scored = pieces.map((p) => {
        const t = norm(p.title)
        let score = t === q ? 100 : t.startsWith(q) || q.startsWith(t) ? 80 : t.includes(q) || q.includes(t) ? 60 : 0
        if (!score && words.length) score = Math.round((40 * words.filter((w) => t.split(' ').includes(w)).length) / words.length)
        return { ...p, score }
      }).filter((p) => p.score > 0).sort((a, b) => b.score - a.score).slice(0, 3)
      return { line, matches: scored }
    })
  })

if (ALLOW_WRITES) {
  const listShape = {
    name: z.string().min(1).optional(),
    pieceIds: z.array(z.number().int()).optional().describe('Pieces in concert order. Replaces the whole list. A piece can appear only once.'),
    status: z.enum(['active', 'archived']).optional(),
    pinned: z.boolean().optional().describe('Pin as the current list (choir lists only).'),
  }

  tool(server, 'create_set_list',
    'Create a set list. Admins make a choir list (visible to everyone) unless personal is true; members always get a personal list.',
    { ...listShape, name: z.string().min(1), personal: z.boolean().optional() },
    (body) => api('POST', '/api/setlists', body))

  tool(server, 'update_set_list', 'Change a set list. Only the fields given change; pieceIds replaces the order whole.',
    { id: z.number().int(), ...listShape },
    ({ id, ...body }) => api('PATCH', `/api/setlists/${id}`, body))

  tool(server, 'create_piece', 'Add a piece to the repertoire (no files; upload those in the app).',
    { title: z.string().min(1), composer: z.string().optional(), arranger: z.string().optional(), notes: z.string().optional() },
    (body) => api('POST', '/api/pieces', body))
}

await server.connect(new StdioServerTransport())
console.error(`choirfriend MCP → ${BASE} (${TOKEN ? 'token' : 'NO TOKEN'}, ${ALLOW_WRITES ? 'writes enabled' : 'read-only'})`)
