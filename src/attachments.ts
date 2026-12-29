import path from "node:path"
import { kvGet, kvSet } from "./config"
import { daemon } from "./paseo"
import type { AgentTimelineItem } from "./timeline"

type Image = { data: string; mimeType: string }
type Attachment = { mimeType: string; data?: string; name?: string }

// Paseo's timeline keeps a user message's text but not its images, so remember what this client sent:
// bytes for this run (newest KEEP messages: base64 images are megabytes), mime types across restarts (kv.json, newest LIMIT messages).
const LIMIT = 300
const KEEP = 10
const bytes = new Map<string, Image[]>()

export function rememberImages(messageId: string, images: Image[] | undefined) {
  if (!images?.length) return
  bytes.delete(messageId)
  bytes.set(messageId, images)
  for (const oldest of bytes.keys()) {
    if (bytes.size <= KEEP) break
    bytes.delete(oldest)
  }
  const saved = Object.entries(kvGet<Record<string, string[]>>("attachments", {}))
  kvSet("attachments", Object.fromEntries([...saved, [messageId, images.map((image) => image.mimeType)]].slice(-LIMIT)))
}

export function attachmentsOf(row: Extract<AgentTimelineItem, { type: "user_message" }>): Attachment[] {
  const ids = [row.clientMessageId, row.messageId].filter((id): id is string => !!id)
  const sent = ids.map((id) => bytes.get(id)).find(Boolean)
  if (sent) return sent.map((image) => ({ mimeType: image.mimeType, data: image.data }))
  const saved = kvGet<Record<string, string[]>>("attachments", {})
  return (ids.map((id) => saved[id]).find(Boolean) ?? []).map((mimeType) => ({ mimeType }))
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const FETCHED_BUDGET = 64 * 1024 * 1024
/** Images read from the daemon by path, least recently used first; `size` is 0 while loading. */
const fetched = new Map<string, { bytes: Promise<Uint8Array>; size: number }>()

/** The bytes of an image on the daemon's machine. A failure isn't kept, so the next mount tries again. */
export function fetchImage(file: string) {
  // The daemon refuses paths outside the request's cwd, and stores agent images outside the session's.
  const image = fetched.get(file) ?? {
    size: 0,
    bytes: daemon.readFile(path.dirname(file), file, undefined, MAX_IMAGE_BYTES).then(
      ({ bytes }) => {
        image.size = bytes.length
        let total = [...fetched.values()].reduce((sum, { size }) => sum + size, 0)
        for (const [oldest, { size }] of fetched) {
          if (total <= FETCHED_BUDGET) break
          fetched.delete(oldest)
          total -= size
        }
        return bytes
      },
      (error) => {
        fetched.delete(file)
        throw error
      },
    ),
  }
  fetched.delete(file)
  fetched.set(file, image)
  return image.bytes
}
