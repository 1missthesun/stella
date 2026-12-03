/** The most of a command's output a tool result shows the model; longer output keeps its start and end and spills to a file. */
export const COMMAND_OUTPUT_MAX_BYTES = 30_000;
export const COMMAND_OUTPUT_BYTES_PER_TOKEN = 4;
export const DEFAULT_COMMAND_OUTPUT_TOKENS = COMMAND_OUTPUT_MAX_BYTES / COMMAND_OUTPUT_BYTES_PER_TOKEN;

export const COMMAND_OUTPUT_BUDGET_DESCRIPTION = `Output token budget. Defaults to about ${DEFAULT_COMMAND_OUTPUT_TOKENS.toLocaleString("en-US")} tokens (${COMMAND_OUTPUT_MAX_BYTES / 1000} KB), which is also the most one result shows; longer output keeps its start and end, and the full text is saved to a file the result names.`;
