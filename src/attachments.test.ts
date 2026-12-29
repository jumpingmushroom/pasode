import { expect, spyOn, test } from "bun:test"
import { attachmentsOf, fetchImage, rememberImages } from "./attachments"
import { daemon } from "./paseo"

const row = (messageId: string) => ({ type: "user_message", text: "x", messageId }) as Parameters<typeof attachmentsOf>[0]

test("only the newest messages' image bytes are kept; older ones fall back to their mime type", () => {
  for (let i = 0; i < 12; i++) rememberImages(`m${i}`, [{ data: `bytes${i}`, mimeType: "image/png" }])
  expect(attachmentsOf(row("m11"))).toEqual([{ mimeType: "image/png", data: "bytes11" }])
  expect(attachmentsOf(row("m2"))).toEqual([{ mimeType: "image/png", data: "bytes2" }])
  expect(attachmentsOf(row("m1"))).toEqual([{ mimeType: "image/png" }])
  expect(attachmentsOf(row("m0"))).toEqual([{ mimeType: "image/png" }])
})

test("fetched images are shared while loading, and the least recently used are dropped past the byte budget", async () => {
  const mb = 1024 * 1024
  const read = spyOn(daemon, "readFile").mockImplementation(async (_cwd, file) => ({ bytes: new Uint8Array(10 * mb), mime: "image/png", size: 10 * mb, path: file, kind: "image", modifiedAt: "" }))
  await Promise.all([fetchImage("/r/0.png"), fetchImage("/r/0.png")])
  expect(read).toHaveBeenCalledTimes(1)
  for (let i = 1; i < 6; i++) await fetchImage(`/r/${i}.png`)
  await fetchImage("/r/0.png") // used again, so 1.png is now the oldest
  await fetchImage("/r/6.png") // 70 MiB: over the 64 MiB budget
  expect(read).toHaveBeenCalledTimes(7)
  await fetchImage("/r/0.png")
  expect(read).toHaveBeenCalledTimes(7)
  await fetchImage("/r/1.png")
  expect(read).toHaveBeenCalledTimes(8)
})
