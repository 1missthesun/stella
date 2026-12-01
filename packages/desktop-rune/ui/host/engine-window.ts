import { createContext, useContext } from "react";

/** The engine id of the `<window>` an element is drawn in ("main" outside `HostWindow`), for window commands such as full screen. */
export const EngineWindowContext = createContext("main");

export const useEngineWindowId = () => useContext(EngineWindowContext);
