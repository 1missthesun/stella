export const VIEW_TOOL_NAME = "view";

export const VIEW_TOOL_DESCRIPTION =
  "Save and show a Stella View: a native, live mini-app or document written as one TSX file, which Stella draws itself (no browser) on desktop, web and phone. It is how Stella shows anything visual: reports, plans, comparisons, dashboards, trackers, tools, games, explainers and apps the user keeps. A view is kept for the user on every device (an app in Apps, anything else in Views) and can be shared as a link. Stella's own views show live in the chat with her reply; a task's view stays out of the chat until Stella shows it, by calling view with just its slug. Something that needs a real browser (a website, an npm or web library) is a web project instead.\n\n" +
  "It checks the file (compile errors, common mistakes, icon names) and returns the saved path and whether it rendered. A view that doesn't compile, or fails when it runs here, isn't saved: the call fails with each problem and its line (in code, `await tools.view(...)` throws), and an open view keeps its last good version; fix the source and call it again. To change a view, call it again with the same slug and the whole new file: the open view swaps to it at once and keeps its state. To change only its data, call it with slug and data and no source (from Stella, a task, a scheduled task or a watch): every open copy on every device shows the new useData() live, with its code and saved values unchanged.\n\n" +
  "How to write the file (components, props, hooks, design) is in the `stella-views` skill: read ~/.stella/skills/stella-views/SKILL.md before you write a view, unless you already read it in this conversation.";

export const VIEW_TOOL_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    slug: {
      type: "string",
      description:
        "Kebab-case id and filename (e.g. 'trip-budget'), up to 64 chars. The same slug replaces that view and keeps its stored values; a new one makes a new view.",
    },
    title: {
      type: "string",
      description: "Short title for the view's tab and card (e.g. 'Trip budget').",
    },
    source: {
      type: "string",
      description: "The whole .view.tsx file. Left out with data, only the view's data changes; left out with no data, Stella shows a view this chat already has (one a task made) in her reply.",
    },
    data: {
      description:
        "Optional JSON the view reads with useData(). With slug and no source, it replaces the data of a view this chat already has, live on every device, without changing its code.",
    },
    kind: {
      type: "string",
      enum: ["view", "app"],
      description:
        "Which list keeps it. 'app' for a tool the user will come back to and use again (a tracker, calculator, planner, game); 'view' (the default) for something read or looked at, however interactive (a report, comparison, benchmark, chart, explainer, one-pager). Left out on an edit, it keeps its kind. The user can move a view between Apps and Views themselves; to move one for them, call view with just its slug and kind.",
    },
  },
  required: ["slug"],
};
