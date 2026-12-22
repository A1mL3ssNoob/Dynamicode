/**
 * One turn at a time per session, and nothing said to a busy session gets lost: what can't join the
 * running turn waits here and is handled together in the next one.
 */
export class SessionLanes<Input, Result> {
  private readonly lanes = new Map<
    string,
    { input: Input; settle: (result: Result) => void; fail: (err: unknown) => void }[]
  >();

  isBusy(key: string): boolean {
    return this.lanes.has(key);
  }

  hasWaiting(key: string): boolean {
    return (this.lanes.get(key)?.length ?? 0) > 0;
  }

  /** Runs now, or as soon as the turns before it are over. Resolves when this input was handled. */
  submit(key: string, input: Input, run: (inputs: Input[]) => Promise<Result>): Promise<Result> {
    return new Promise<Result>((settle, fail) => {
      const waiting = this.lanes.get(key);
      if (waiting) {
        waiting.push({ input, settle, fail });
        return;
      }
      this.lanes.set(key, [{ input, settle, fail }]);
      void this.drain(key, run);
    });
  }

  /** Forgets what is waiting: the user stopped or deleted the session. */
  drop(key: string, result: Result): void {
    const waiting = this.lanes.get(key)?.splice(0) ?? [];
    for (const entry of waiting) entry.settle(result);
  }

  private async drain(key: string, run: (inputs: Input[]) => Promise<Result>): Promise<void> {
    for (;;) {
      const batch = this.lanes.get(key)?.splice(0) ?? [];
      if (batch.length === 0) {
        this.lanes.delete(key);
        return;
      }
      try {
        const result = await run(batch.map((entry) => entry.input));
        for (const entry of batch) entry.settle(result);
      } catch (err) {
        for (const entry of batch) entry.fail(err);
      }
    }
  }
}
