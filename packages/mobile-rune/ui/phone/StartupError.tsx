/// <reference path="../../js/natives.d.ts" />
import { Component, type ReactNode } from "react";
import { rt } from "./kit";

// What the phone shows when its UI fails to start or a render error takes the whole tree down,
// instead of an empty screen: what went wrong, and a reload. Plain elements and fixed colours, so
// it draws even when the theme or the app's own providers are what failed. js/diagnostics.ts
// sends the log of the run to the user's Drive.

const TITLE = rt(22, 700, -0.4, 28);
const BODY = rt(15, 500, 0, 21);
const BUTTON = rt(16, 600);

export function StartupError({ error }: { error: unknown }) {
  const dark = __native.env.dark;
  const text = dark ? "#ffffff" : "#111111";
  const muted = dark ? "rgba(255,255,255,0.6)" : "rgba(17,17,17,0.6)";
  const message = (error instanceof Error ? error.message : String(error ?? ""))
    .split("\n")[0]!
    .slice(0, 240);
  return (
    <window id="main" bg={dark ? "#000000" : "#ffffff"}>
      <col id="phone-startup-error" w="full" h="full" center gap={14} px={32}>
        <text role="heading" {...TITLE} color={text} align="center">
          Stella couldn't open
        </text>
        {message ? (
          <text {...BODY} color={muted} align="center" maxLines={4}>
            {message}
          </text>
        ) : null}
        <row
          role="button"
          label="Reload"
          focusable
          h={48}
          px={28}
          radius={24}
          fill="#0a84ff"
          center
          mt={8}
          pressScale={0.97}
          onPress={() => __native.post(JSON.stringify({ cmd: "app.reload" }))}
        >
          <text {...BUTTON} color="#ffffff">
            Reload
          </text>
        </row>
      </col>
    </window>
  );
}

/** Catches a render error anywhere under it (React unmounts the whole root on an uncaught one). */
export class StartupGuard extends Component<
  { children?: ReactNode; onError: (error: unknown) => void },
  { error: unknown }
> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error("unknown error") };
  }

  componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
    console.error(
      "[phone] the app's UI failed:",
      error instanceof Error
        ? `${error.message}\n${error.stack ?? ""}`
        : String(error),
      info.componentStack ?? "",
    );
    this.props.onError(error);
  }

  render() {
    return this.state.error ? (
      <StartupError error={this.state.error} />
    ) : (
      this.props.children
    );
  }
}
