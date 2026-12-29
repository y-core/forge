import process from "node:process";

const SIGNAL_NUMBERS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 } as const;

type InterruptSignal = keyof typeof SIGNAL_NUMBERS;

const signals = Object.keys(SIGNAL_NUMBERS) as InterruptSignal[];

const open = new Set<() => Promise<void>>();

/** The status a run ended by `signal` exits with, `128` plus its POSIX number, as a shell reports it. @internal */
export function signalExitStatus(signal: InterruptSignal): number {
  return 128 + SIGNAL_NUMBERS[signal];
}

const handlers = signals.map((signal) => ({ signal, handler: () => disposeAndExit(signal) }));

function stopHandling(): void {
  for (const { signal, handler } of handlers) process.off(signal, handler);
}

function disposeAndExit(signal: InterruptSignal): void {
  stopHandling();
  // It ends the run itself: a listener suppresses the runtime's default termination, and a run that carries on
  // past one meets the handles this disposed.
  void Promise.allSettled([...open].map((dispose) => dispose())).then(() => process.exit(signalExitStatus(signal)));
}

/** Answers `dispose` as a call that runs it once, and runs it too when a signal ends the process before that. @internal */
export function disposeOnSignal(dispose: () => Promise<void>): () => Promise<void> {
  let disposing: Promise<void> | undefined;
  const disposeOnce = (): Promise<void> => {
    disposing ??= dispose().finally(() => {
      open.delete(disposeOnce);
      if (open.size === 0) stopHandling();
    });
    return disposing;
  };
  if (open.size === 0) for (const { signal, handler } of handlers) process.on(signal, handler);
  open.add(disposeOnce);
  return disposeOnce;
}
