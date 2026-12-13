import { createWalletClient, custom, encodeFunctionData } from 'viem'
import { exactInputAbi, submitOrder } from './order.ts'
export const canExecute = true
export const getWallet = (injected) =>
  createWalletClient({ transport: custom(injected, { retryCount: 0 }) })

export async function executeAtomic(injected, account, info, quote, bps) {
  const wallet = getWallet(injected)
  const rpc = (method, params) => wallet.request({ method, params }, { retryCount: 0 })
  const encode = (params) =>
    encodeFunctionData({
      abi: exactInputAbi,
      functionName: 'exactInput',
      args: [params],
    })
  return submitOrder(rpc, encode, account, info, quote, bps)
}
