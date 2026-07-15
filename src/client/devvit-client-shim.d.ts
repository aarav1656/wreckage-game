/**
 * Local shim: wreckage node_modules/@devvit/client index re-exports broken
 * `@devvit/src/*` paths in some installs. Runtime still works; this keeps tsc green.
 */
declare module "@devvit/web/client" {
  export function showToast(text: string): void;
  export function showToast(toast: { text: string; appearance?: string }): void;
  export function requestExpandedMode(event: MouseEvent, entry: string): void;
}
