declare module 'desk-wallet' {
  export function getWallet(injected: unknown): {
    request: (args: { method: string; params?: unknown[] }) => Promise<any>
  }
  export const canExecute: boolean
  export function executeAtomic(
    injected: unknown,
    account: string,
    info: import('./order').LiveInfo,
    quote: import('./order').LiveQuote,
    bps: number,
  ): Promise<string>
}
