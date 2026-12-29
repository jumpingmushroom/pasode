// Opens the TUI of a built binary in a pseudo-terminal, against a stand-in daemon, and checks that themes load:
// bun script/check-binary.ts dist/pasode-linux-x64
// Tests run from source, where files the bundler left out still exist; only the binary itself shows they're missing.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const command = process.argv.slice(2)
if (!command.length) throw new Error("usage: bun script/check-binary.ts <pasode binary>")
if (command[0]!.includes("/")) command[0] = path.resolve(command[0]!)

// Just enough daemon for pasode to open its home screen: the handshake and an empty session list.
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request, server) => (server.upgrade(request) ? undefined : new Response("websocket only", { status: 400 })),
  websocket: {
    message(socket, data) {
      const reply = (type: string, payload: unknown) => socket.send(JSON.stringify({ type: "session", message: { type, payload } }))
      const { type, message } = JSON.parse(String(data))
      if (type === "hello") reply("status", { status: "server_info", serverId: "check-binary", features: { backgroundWorkspaces: true } })
      if (message?.type === "fetch_agents_request")
        reply("fetch_agents_response", { requestId: message.requestId, entries: [], pageInfo: { nextCursor: null, prevCursor: null, hasMore: false } })
    },
  },
})

const background = (rgb: string) => `48;2;${rgb}m`
const themeJson = JSON.stringify({ base: { background: { base: "#123456" }, text: { base: "#ffffff" } }, dark: {} })

/** Runs pasode with `theme` configured and hands `check` the terminal. */
async function run(name: string, theme: string | undefined, check: (tui: { until(what: string): Promise<void>; keys(keys: string): void; text(): string }) => Promise<void>) {
  const home = mkdtempSync(path.join(tmpdir(), "pasode-check-"))
  const config = path.join(home, ".config")
  mkdirSync(path.join(config, "pasode/themes"), { recursive: true })
  mkdirSync(path.join(config, "opencode"))
  writeFileSync(path.join(config, "opencode/themes"), "a broken theme source: a file, not a directory")
  writeFileSync(path.join(config, "real.json"), themeJson)
  symlinkSync(path.join(config, "real.json"), path.join(config, "pasode/themes/linked.json"))
  if (theme) writeFileSync(path.join(config, "pasode/cli.json"), JSON.stringify({ theme: { name: theme } }))

  let output = ""
  const decoder = new TextDecoder()
  // Only what it needs, so the caller's own config, state and terminal can't change the result.
  const child = Bun.spawn(command, {
    env: { PATH: process.env.PATH, HOME: home, TERM: "xterm-256color", COLORTERM: "truecolor", PASEO_URL: `ws://127.0.0.1:${server.port}/ws` },
    terminal: { cols: 120, rows: 40, data: (_, data) => void (output += decoder.decode(data, { stream: true })) },
  })
  const text = () => Bun.stripANSI(output)
  try {
    await check({
      text,
      keys: (keys) => child.terminal!.write(keys),
      async until(what) {
        for (const deadline = Date.now() + 20_000; !output.includes(what) && !text().includes(what); await Bun.sleep(50))
          if (Date.now() > deadline || child.exitCode !== null) throw new Error(`${name}: never showed ${JSON.stringify(what)}; the screen had:\n${text().slice(-2000)}`)
      },
    })
    console.log(`ok: ${name}`)
  } finally {
    child.kill("SIGKILL")
    await child.exited
    child.terminal!.close()
    rmSync(home, { recursive: true, force: true })
  }
}

try {
  await run("built-in theme at startup", "opencode", (tui) => tui.until(background("10;10;10")))
  await run("symlinked user theme at startup, and the theme list", "linked", async (tui) => {
    await tui.until(background("18;52;86"))
    await Bun.sleep(500) // until the prompt takes keys
    tui.keys("\x18")
    await Bun.sleep(100)
    tui.keys("t")
    await tui.until("builtin")
    await tui.until("linked")
  })
  await run("a configured theme that doesn't exist is reported", "missing", (tui) => tui.until("Unknown theme: missing"))
  await run("the default theme loads without a message", undefined, async (tui) => {
    await tui.until(background("44;37;37"))
    await Bun.sleep(1500)
    if (/Unknown theme|ENOENT|ENOTDIR/.test(tui.text())) throw new Error(`the default theme showed an error:\n${tui.text().slice(-2000)}`)
  })
} finally {
  server.stop(true)
}
