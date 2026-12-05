const CLOUD_GENERAL_TOOLS = [
  "Bash",
  "write_stdin",
  "apply_patch",
  "web",
  "view",
  "drive",
  "Read",
  "Write",
  "Edit",
  "Grep",
  "ask_user",
  "request_secure_input",
  "use_secure_value",
  "code",
] as const;

export const cloudGeneralToolNames = (): readonly string[] =>
  CLOUD_GENERAL_TOOLS;
