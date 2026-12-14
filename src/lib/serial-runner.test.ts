import { describe, expect, it } from "vitest"

import { createSerialRunner } from "./serial-runner"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe("createSerialRunner", () => {
  it("queues a request made during a run instead of dropping it", async () => {
    const calls: string[][] = []
    const gates: Array<ReturnType<typeof deferred>> = []
    const run = createSerialRunner(async (args) => {
      calls.push(args)
      const gate = deferred()
      gates.push(gate)
      await gate.promise
    })

    const first = run()
    const second = run(["cal-a"])
    let secondDone = false
    void second.then(() => {
      secondDone = true
    })

    expect(calls).toEqual([[]])
    gates[0].resolve()
    await new Promise((r) => setTimeout(r, 0))
    expect(calls).toEqual([[], ["cal-a"]])
    expect(secondDone).toBe(false)

    gates[1].resolve()
    await Promise.all([first, second])
    expect(secondDone).toBe(true)
  })

  it("collapses queued requests into one run, keeping the latest non-empty list", async () => {
    const calls: string[][] = []
    const gate = deferred()
    const run = createSerialRunner(async (args) => {
      calls.push(args)
      if (calls.length === 1) await gate.promise
    })

    const a = run()
    const b = run(["x"])
    const c = run(["y"])
    const d = run()
    gate.resolve()
    await Promise.all([a, b, c, d])
    expect(calls).toEqual([[], ["y"]])
  })

  it("keeps draining and resolves queued callers when a run throws", async () => {
    const calls: string[][] = []
    const gate = deferred()
    const run = createSerialRunner(async (args) => {
      calls.push(args)
      if (calls.length === 1) {
        await gate.promise
        throw new Error("boom")
      }
    })

    const a = run()
    const b = run(["z"])
    gate.resolve()
    await expect(a).rejects.toThrow("boom")
    await expect(b).resolves.toBeUndefined()
    expect(calls).toEqual([[], ["z"]])
    await expect(run()).resolves.toBeUndefined()
  })
})
