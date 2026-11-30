// Main's bootstrap context (its services and state), kept for the control server's /eval.

import { createBaseBootstrapContext } from "../../main/bootstrap/context.js";

type MainContext = { state: Record<string, any>; services: Record<string, any>; config: Record<string, any> };

let current: MainContext | null = null;

export const createBootstrapContext = (config: Parameters<typeof createBaseBootstrapContext>[0]) => {
  const context = createBaseBootstrapContext(config);
  // services are attached after creation (context.js), so the base type doesn't list them.
  current = context as unknown as MainContext;
  return context;
};

export const mainContext = () => current;
