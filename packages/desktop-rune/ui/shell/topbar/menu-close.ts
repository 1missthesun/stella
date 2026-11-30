import { createContext } from "react";

const Close = createContext<() => void>(() => {});
export const MenuCloseProvider = Close.Provider;
