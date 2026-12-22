/** Builds Invoker Command attributes routing a custom `--action` into the resumable scope whose root id is `target`. @public */
export function createCommandAttrs<A extends string = string>(options: { action: A; target: string }): { command: string; commandfor: string } {
  const { action, target } = options;
  const id = target.startsWith("#") ? target.slice(1) : target;
  return { command: `--${action}`, commandfor: id };
}
