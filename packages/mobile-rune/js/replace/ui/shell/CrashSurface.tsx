// The desktop's crash surface (a route's error component, ErrorBoundary's fallback) drew nothing on
// the phone: a render error deep in the chat left a black screen and no report. Here it hands the
// error up to the phone's root guard (ui/phone/StartupError.tsx), which shows "Stella couldn't open"
// with Reload and sends the run's log to Drive.
type Props = { error: Error | null; componentStack?: string | null; inApp?: boolean };

export function CrashSurface({ error }: Props): never {
  throw error ?? new Error("the app's UI failed");
}
