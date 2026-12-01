import { defineExtension } from "@earendil-works/pi-durable";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";

export const STELLA_CODING_EXTENSION = "stella-coding";

const fileTools = [
  { ...createReadTool(), name: "Read" },
  { ...createWriteTool(), name: "Write" },
  { ...createEditTool(), name: "Edit" },
];

export const StellaCoding = defineExtension({
  name: STELLA_CODING_EXTENSION,
  tools: [{ ...createBashTool(), name: "Bash" }, ...fileTools],
});

/** With all tools in `code` (`STELLA_CODE_ALL_TOOLS=1`), the model reaches Bash/Read/Edit/Write only there. */
export const StellaCodingInCode = defineExtension({
  name: STELLA_CODING_EXTENSION,
  tools: [],
});

export const StellaCodingFiles = defineExtension({
  name: STELLA_CODING_EXTENSION,
  tools: fileTools,
});
