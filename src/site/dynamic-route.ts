const DYNAMIC_ROUTE = /[:*{}()?\\]/;

/** Whether a route source carries pattern syntax. @internal */
export function isDynamicRoute(source: string): boolean {
  return DYNAMIC_ROUTE.test(source);
}
