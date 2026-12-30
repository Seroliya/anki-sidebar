// The bridge only transports window geometry. No DOM, notes, SQL or key events.
export const PATH = '/api/dsh-anki/panel'
export const LEASE_MS = 11000
export const ID = /^[a-zA-Z0-9_-]{12,64}$/

export function parseCommand(data) {
  if (!data || typeof data.id !== 'string' || !ID.test(data.id)) return null
  const { id, op } = data
  if (op === 'release' || op === 'detach' || op === 'cover' || op === 'quit') return { id, op }
  if (op !== 'place' || !Array.isArray(data.rect) || data.rect.length !== 6) return null
  const [x, y, width, height, vw, vh] = data.rect
  if (!data.rect.every(v => Number.isSafeInteger(v) && v >= 0 && v <= 32768)) return null
  if (width < 230 || height < 180 || x + width > vw || y + height > vh) return null
  return { id, op, rect: [x, y, width, height, vw, vh],
    launch: data.launch === true, claim: data.claim === true, ...(data.take === true ? { take: true } : {}) }
}

export async function readCommand(request) {
  if (request.method !== 'POST' || request.headers.get('content-type')?.split(';')[0] !== 'application/json') return null
  if (Number(request.headers.get('content-length')) > 1024) return null
  try {
    const raw = await request.text()
    return raw.length <= 1024 ? parseCommand(JSON.parse(raw)) : null
  } catch {
    return null
  }
}
