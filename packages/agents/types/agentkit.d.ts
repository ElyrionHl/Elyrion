// Minimal subset of @coinbase/agentkit 0.10 used by src/agentkit.ts, so this repo typechecks without installing it.
// Checked against @coinbase/agentkit 0.10.4 (customActionProvider.d.ts, evmWalletProvider.d.ts, network/types.d.ts).
declare module "@coinbase/agentkit" {
  import type { z } from "zod";
  export interface Network {
    protocolFamily: string;
    networkId?: string;
    chainId?: string;
  }
  export abstract class WalletProvider {
    abstract getAddress(): string;
    abstract getNetwork(): Network;
  }
  export abstract class EvmWalletProvider extends WalletProvider {
    abstract sendTransaction(transaction: { to?: `0x${string}`; data?: `0x${string}`; value?: bigint }): Promise<`0x${string}`>;
    abstract waitForTransactionReceipt(txHash: `0x${string}`): Promise<any>;
    abstract readContract(params: { address: `0x${string}`; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
  }
  interface CustomActionProviderOptions<TWalletProvider extends WalletProvider> {
    name: string;
    description: string;
    schema: z.ZodSchema;
    invoke: ((args: any) => Promise<any>) | ((walletProvider: TWalletProvider, args: any) => Promise<any>);
  }
  export class CustomActionProvider<TWalletProvider extends WalletProvider> {
    constructor(actions: CustomActionProviderOptions<TWalletProvider>[]);
  }
  export const customActionProvider: <TWalletProvider extends WalletProvider>(
    actions: CustomActionProviderOptions<TWalletProvider> | CustomActionProviderOptions<TWalletProvider>[],
  ) => CustomActionProvider<TWalletProvider>;
}
