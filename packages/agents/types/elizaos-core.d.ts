// Minimal subset of @elizaos/core 2.x used by src/elizaos.ts, so this repo typechecks without installing elizaOS.
// Checked against @elizaos/core 2.0.5 (dist/types/components.d.ts, plugin.d.ts, runtime.d.ts, primitives.d.ts).
declare module "@elizaos/core" {
  export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
  export interface Content {
    text?: string;
    actions?: string[];
    [key: string]: unknown;
  }
  export interface Memory {
    content: Content;
    [key: string]: unknown;
  }
  export type State = Record<string, unknown>;
  export interface IAgentRuntime {
    getSetting(key: string): string | boolean | number | null;
  }
  export interface ActionExample {
    name: string;
    content: Content;
  }
  export interface ActionResult {
    success: boolean;
    text?: string;
  }
  export type HandlerCallback = (response: Content, actionName?: string) => Promise<Memory[]>;
  export type HandlerOptions = Record<string, unknown>;
  export type Handler = (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: HandlerOptions | Record<string, JsonValue | undefined>,
    callback?: HandlerCallback,
    responses?: Memory[],
  ) => Promise<ActionResult>;
  export type Validator = (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: HandlerOptions | Record<string, JsonValue | undefined>,
  ) => Promise<boolean>;
  export interface ActionParameter {
    name: string;
    description: string;
    required?: boolean;
    schema: { type: string; [key: string]: unknown };
  }
  export interface Action {
    name: string;
    description: string;
    handler: Handler;
    validate: Validator;
    similes?: string[];
    examples?: ActionExample[][];
    parameters?: ActionParameter[];
  }
  export interface ProviderResult {
    text?: string;
    values?: Record<string, unknown>;
    data?: Record<string, unknown>;
  }
  export interface Provider {
    name: string;
    description?: string;
    dynamic?: boolean;
    get: (runtime: IAgentRuntime, message: Memory, state: State) => Promise<ProviderResult>;
  }
  export interface Plugin {
    name: string;
    description: string;
    actions?: Action[];
    providers?: Provider[];
  }
}
