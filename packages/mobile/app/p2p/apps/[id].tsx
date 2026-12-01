// A paired computer's Apps and Views, from its own store over the device link. They open here and
// keep their saved values and live data on that computer, so a change on either side shows on both.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  IndexedView,
  ViewKind,
} from "@stella/contracts/backend/view-index";
import { Text } from "../../../src/components/Text";
import {
  AppBackdrop,
  TOP_BAR_BAR_HEIGHT,
} from "../../../src/components/AppBackdrop";
import { GlassIconButton } from "../../../src/components/GlassIconButton";
import { SegmentedControl } from "../../../src/components/SegmentedControl";
import { useViewShelves, ViewRow } from "../../../src/components/AppsPage";
import { useAiryList } from "../../../src/components/airy-list";
import { AppViewHost } from "../../../src/views/ViewSurface";
import {
  bootDeviceLink,
  stellaP2pAvailable,
  useComputer,
} from "../../../src/lib/p2p/link";
import {
  setComputerViewKind,
  watchComputerViews,
} from "../../../src/lib/p2p/computer-views";
import { CONTENT_MAX_FONT_SCALE } from "../../../src/lib/font-scale";
import { tapLight } from "../../../src/lib/haptics";
import { fonts } from "../../../src/theme/fonts";
import { fadeHex } from "../../../src/theme/oklch";
import { useColors, useTheme } from "../../../src/theme/theme-context";
import { useT } from "../../../src/i18n";

const TOP_BAR_INSET = 10;
const TOP_BAR_BUTTON = 40;

export default function ComputerAppsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (!stellaP2pAvailable || typeof id !== "string" || !id)
    return <Redirect href="/p2p" />;
  return <ComputerApps computerId={id} />;
}

const setKind = (view: IndexedView, kind: ViewKind) =>
  setComputerViewKind(view.id, kind);

function ComputerApps({ computerId }: { computerId: string }) {
  const colors = useColors();
  const list = useAiryList();
  const { isDark } = useTheme();
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const computer = useComputer(computerId);
  const link = computer?.link.state ?? "connecting";
  const update = link === "online" ? computer?.update : undefined;
  const online = link === "online" && !update;
  const name = computer?.name ?? "";
  const [allViews, setAllViews] = useState<IndexedView[] | undefined>(
    undefined,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void bootDeviceLink().catch(() => undefined);
  }, []);

  // The link holds the watch while the computer is away and brings it back when it returns.
  useEffect(
    () =>
      watchComputerViews(
        computerId,
        (views) => {
          setFailed(false);
          setAllViews(views);
        },
        () => setFailed(true),
      ),
    [computerId],
  );

  const { shelf, setShelf, kindOf, move, anyViews, views, hasViews } =
    useViewShelves(allViews, setKind);

  const goBack = useCallback(() => {
    tapLight();
    if (router.canGoBack()) router.back();
    else router.replace(`/p2p/${encodeURIComponent(computerId)}`);
  }, [computerId, router]);

  const notice = !computer
    ? null
    : link === "revoked" || link === "not_paired"
      ? t("devices.chat.unpaired", { name })
      : update
        ? t(update === "computer" ? "devices.chat.updateComputer" : "devices.chat.updateDevice", { name })
        : link === "offline"
        ? t("devices.chat.offline", { name })
        : !online && allViews === undefined
          ? t("devices.chat.connecting", { name })
          : null;

  const barHeight = insets.top + TOP_BAR_BAR_HEIGHT;

  return (
    <View style={styles.shell}>
      <StatusBar style={isDark ? "light" : "dark"} />
      <AppBackdrop />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{
          paddingTop: barHeight + 8,
          paddingBottom: insets.bottom + 32,
        }}
        showsVerticalScrollIndicator={false}
        testID="p2p-apps"
      >
        {notice ? (
          <View
            style={styles.notice}
            accessibilityLiveRegion="polite"
            testID="p2p-apps-notice"
          >
            <View
              style={[
                styles.noticeDot,
                {
                  backgroundColor: online
                    ? colors.ok
                    : fadeHex(colors.textMuted, 0.5),
                },
              ]}
            />
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}
        {anyViews ? (
          <View style={styles.shelf}>
            <SegmentedControl
              accessibilityLabel={t("devices.chat.appsTitle", { name })}
              options={[
                { value: "apps", label: t("app.apps.tabApps") },
                { value: "views", label: t("app.apps.viewsHeading") },
              ]}
              value={shelf}
              onChange={setShelf}
            />
          </View>
        ) : null}
        {views?.map((view) => (
          <ViewRow
            key={view.id}
            view={view}
            isApp={kindOf(view) === "app"}
            onMove={move}
          />
        ))}
        {allViews !== undefined && !hasViews ? (
          <Text
            style={[list.detail, styles.empty]}
            maxFontSizeMultiplier={CONTENT_MAX_FONT_SCALE}
          >
            {t(
              !anyViews
                ? "mobile.apps.empty"
                : shelf === "apps"
                  ? "app.apps.emptyBodyWithViews"
                  : "app.apps.viewsEmptyBody",
            )}
          </Text>
        ) : null}
        {allViews === undefined && online && !failed ? (
          <ActivityIndicator color={colors.textMuted} style={styles.loading} />
        ) : null}
      </ScrollView>
      <View
        pointerEvents="box-none"
        style={[styles.topBar, { height: barHeight }]}
      >
        <View pointerEvents="none" style={styles.titleLane}>
          <Text
            accessibilityRole="header"
            style={styles.title}
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
            testID="p2p-apps-title"
          >
            {name ? t("devices.chat.appsTitle", { name }) : ""}
          </Text>
        </View>
        <View style={styles.topBarSide}>
          <GlassIconButton
            icon="chevron-left"
            size={TOP_BAR_BUTTON}
            iconSize={20}
            accessibilityLabel={t("mobile.common.back")}
            onPress={goBack}
          />
        </View>
      </View>
      <AppViewHost />
    </View>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    shell: { flex: 1, backgroundColor: colors.background },
    scroll: { flex: 1, paddingHorizontal: 20 },
    shelf: { paddingBottom: 8 },
    empty: { paddingVertical: 24, textAlign: "center" },
    loading: { marginTop: 32 },
    topBar: {
      alignItems: "flex-end",
      flexDirection: "row",
      left: 0,
      paddingHorizontal: TOP_BAR_INSET,
      position: "absolute",
      right: 0,
      top: 0,
      zIndex: 1,
    },
    topBarSide: {
      alignItems: "center",
      height: 44,
      justifyContent: "center",
      width: 44,
    },
    titleLane: {
      alignItems: "center",
      bottom: 0,
      height: 44,
      justifyContent: "center",
      left: TOP_BAR_INSET + TOP_BAR_BUTTON + 8,
      position: "absolute",
      right: TOP_BAR_INSET + TOP_BAR_BUTTON + 8,
    },
    title: {
      color: colors.textMuted,
      fontFamily: fonts.sans.semiBold,
      fontSize: 16,
      letterSpacing: -0.3,
    },
    // As the computer's chat shows its state.
    notice: {
      alignItems: "center",
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderRadius: 15,
      borderWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: 10,
      marginBottom: 12,
      paddingHorizontal: 14,
      paddingVertical: 11,
    },
    noticeDot: { width: 7, height: 7, borderRadius: 4 },
    noticeText: {
      flex: 1,
      color: colors.text,
      fontFamily: fonts.sans.regular,
      fontSize: 14,
      lineHeight: 19,
    },
  });
