const SIGNAL_NUMBERS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 } as const;

/** The status a run ended by `signal` exits with, `128` plus its POSIX number, as a shell reports it. @internal */
export function signalExitStatus(signal: keyof typeof SIGNAL_NUMBERS): number {
  return 128 + SIGNAL_NUMBERS[signal];
}
