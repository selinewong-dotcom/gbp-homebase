// The standalone bundle may display an account, but cannot request a transaction.
export function getWallet(injected) {
  return {
    request: ({ method }) => {
      if (method !== 'eth_requestAccounts') throw Error('Rebuild with viem before using a live wallet.')
      return injected.request({ method })
    },
  }
}

export const canExecute = false
export async function executeAtomic() {
  throw Error('This build supports paper trading only.')
}
