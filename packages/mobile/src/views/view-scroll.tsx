import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { ScrollView, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewProps, type StyleProp, type ViewStyle } from "react-native";

/** A vertical scroller's view of its content, for windowed Lists inside it to work out which rows are on screen. */
export type ViewScrollPort = {
  /** The view the band is measured in: everything the scroller scrolls. */
  readonly content: RefObject<View | null>;
  /** The band of `content` on screen. */
  band(): { top: number; height: number };
  /** Called when the band moves or the content changes size. */
  subscribe(listener: () => void): () => void;
};

const Port = createContext<ViewScrollPort | null>(null);

/** The nearest scroller around a view node, or null outside every one. */
export const useViewScrollPort = () => useContext(Port);

/**
 * A vertical ScrollView whose content sits in one view (`contentStyle` styles it; padding and gap
 * belong there rather than on `contentContainerStyle`) and that says where it's scrolled to the windowed Lists inside it.
 * Scroll events only flow while one of them is listening.
 */
export function ViewScrollArea({ ref, contentStyle, children, onScroll, onLayout, ...props }: ScrollViewProps & { ref?: Ref<ScrollView>; contentStyle?: StyleProp<ViewStyle>; children?: ReactNode }) {
  const content = useRef<View>(null);
  const at = useRef({ top: 0, height: 0 });
  const listeners = useRef(new Set<() => void>());
  const [watched, setWatched] = useState(false);
  const notify = useCallback(() => {
    for (const listener of listeners.current) listener();
  }, []);
  const port = useMemo<ViewScrollPort>(
    () => ({
      content,
      band: () => at.current,
      subscribe: (listener) => {
        listeners.current.add(listener);
        setWatched(true);
        return () => {
          listeners.current.delete(listener);
          if (listeners.current.size === 0) setWatched(false);
        };
      },
    }),
    [],
  );
  const scrolled = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      at.current = { top: e.nativeEvent.contentOffset.y, height: e.nativeEvent.layoutMeasurement.height };
      notify();
      onScroll?.(e);
    },
    [notify, onScroll],
  );
  const laidOut = useCallback(
    (e: LayoutChangeEvent) => {
      at.current = { top: at.current.top, height: e.nativeEvent.layout.height };
      notify();
      onLayout?.(e);
    },
    [notify, onLayout],
  );
  return (
    <ScrollView ref={ref} {...props} onLayout={laidOut} onScroll={watched ? scrolled : onScroll} scrollEventThrottle={watched ? 16 : props.scrollEventThrottle}>
      <View ref={content} style={contentStyle} onLayout={watched ? notify : undefined}>
        <Port.Provider value={port}>{children}</Port.Provider>
      </View>
    </ScrollView>
  );
}
