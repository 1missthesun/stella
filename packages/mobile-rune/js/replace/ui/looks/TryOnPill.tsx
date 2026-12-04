export const TRY_ON_MATCH = "look-try-on";
export const lookNameKey = (_id: string | null) => "app.looks.names.original";
export type TryOnMenu = { menuOpen: boolean; setMenuOpen: (open: boolean) => void };

/** Desktop Looks try-on pill (unreachable on phone). */
export function TryOnRow(_menu: TryOnMenu) {
  return null;
}
