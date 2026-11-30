// What a paired computer's Stella remembers, and its memory switch, from that computer's chat: read
// and switched in its own store over the device link, the same calls the account's memory answers.

import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Crypto from "expo-crypto";
import type { MemoryPreference, MemorySyncFile } from "@stella/contracts/backend/home";
import { Text } from "./Text";
import { GlassToggle } from "./glass";
import { Note } from "./chat-settings/kit";
import { AssistantMarkdown } from "./AssistantMarkdown";
import { makeSettingsStyles } from "./settings/settings-styles";
import { computerStore } from "../lib/p2p/link";
import { type Colors } from "../theme/colors";
import { fonts } from "../theme/fonts";
import { useColors } from "../theme/theme-context";
import { useT } from "../i18n";

const fileLabel = (path: string) => (path.startsWith("memories/") ? path.slice("memories/".length) : path);

type Files = { status: "loading" } | { status: "ready"; files: MemorySyncFile[] } | { status: "error" };

export function ComputerMemorySheet({
  conversationId,
  name,
  visible,
  onClose,
}: {
  conversationId: string;
  name: string;
  visible: boolean;
  onClose: () => void;
}) {
  const colors = useColors();
  const t = useT();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const settingsStyles = useMemo(() => makeSettingsStyles(colors), [colors]);
  const [preference, setPreference] = useState<MemoryPreference | null>(null);
  const [failed, setFailed] = useState<"load" | "save" | null>(null);
  const [saving, setSaving] = useState(false);
  const [files, setFiles] = useState<Files>({ status: "loading" });
  const [open, setOpen] = useState<string | null>(null);
  const [contents, setContents] = useState<Record<string, string | null>>({});

  useEffect(() => {
    if (!visible) return;
    const client = computerStore(conversationId);
    if (!client) {
      setFailed("load");
      setFiles({ status: "error" });
      return;
    }
    setFailed(null);
    setOpen(null);
    setContents({});
    const stop = client.watch("memory.preference", {}, setPreference, () => setFailed("load"));
    let live = true;
    void client
      .call("memory.files.list", {})
      .then((listing) => live && setFiles({ status: "ready", files: listing.files }))
      .catch(() => live && setFiles({ status: "error" }));
    return () => {
      live = false;
      stop();
    };
  }, [conversationId, visible]);

  const toggle = async (memoryEnabled: boolean) => {
    const client = computerStore(conversationId);
    if (!client || !preference) return;
    setSaving(true);
    setFailed(null);
    try {
      setPreference(
        await client.call("memory.setEnabled", {
          requestId: Crypto.randomUUID(),
          memoryEnabled,
          expectedRevision: preference.revision,
          expectedOwnerGeneration: preference.ownerGeneration,
        }),
      );
    } catch {
      setFailed("save");
    } finally {
      setSaving(false);
    }
  };

  const expand = (path: string) => {
    setOpen((current) => (current === path ? null : path));
    if (path in contents) return;
    void computerStore(conversationId)
      ?.call("memory.files.read", { expectedMemoryEpoch: "local", path })
      .then((file) => setContents((current) => ({ ...current, [path]: file?.content ?? null })))
      .catch(() => setContents((current) => ({ ...current, [path]: null })));
  };

  const title = t("devices.chat.memoryTitle", { name });

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.sheet} testID="p2p-memory-sheet">
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header" numberOfLines={1}>
            {title}
          </Text>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.common.done")}
            style={styles.close}
          >
            <Text style={styles.closeText}>{t("mobile.common.done")}</Text>
          </Pressable>
        </View>
        <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowCopy}>
              <Text style={settingsStyles.rowLabel}>{t("settings.memory.title")}</Text>
              <Text style={settingsStyles.rowSub}>{t("settings.memory.description")}</Text>
            </View>
            <View style={styles.control}>
              {saving || (!preference && !failed) ? <ActivityIndicator color={colors.accent} size="small" /> : null}
              <GlassToggle
                value={preference?.memoryEnabled ?? false}
                disabled={!preference || saving}
                onValueChange={(next) => void toggle(next)}
                accessibilityLabel={t("settings.memory.title")}
              />
            </View>
          </View>
          {failed ? (
            <Note tone="danger">{t(failed === "load" ? "settings.errors.loadMemory" : "settings.errors.saveMemory")}</Note>
          ) : null}
          <View style={styles.files} accessibilityRole="list">
            {files.status === "loading" ? <ActivityIndicator color={colors.textMuted} /> : null}
            {files.status === "ready" && files.files.length === 0 ? (
              <Text style={styles.muted}>{t("devices.chat.memoryEmpty")}</Text>
            ) : null}
            {files.status === "ready"
              ? files.files.map((file) => {
                  const expanded = open === file.path;
                  const content = contents[file.path];
                  return (
                    <View key={file.path}>
                      <Pressable
                        onPress={() => expand(file.path)}
                        accessibilityRole="button"
                        accessibilityState={{ expanded }}
                        style={({ pressed }) => [styles.fileRow, pressed && styles.pressed]}
                      >
                        <Text style={styles.fileName} numberOfLines={1}>
                          {fileLabel(file.path)}
                        </Text>
                        <Text style={styles.chevron}>{expanded ? "−" : "+"}</Text>
                      </Pressable>
                      {expanded ? (
                        <View style={styles.fileBody}>
                          {content === undefined ? (
                            <ActivityIndicator color={colors.textMuted} />
                          ) : content === null ? (
                            <Note tone="danger">{t("settings.errors.loadMemory")}</Note>
                          ) : (
                            <AssistantMarkdown text={content} colors={colors} selectable />
                          )}
                        </View>
                      ) : null}
                    </View>
                  );
                })
              : null}
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    sheet: { flex: 1, backgroundColor: colors.background },
    header: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: 12,
      justifyContent: "space-between",
      paddingHorizontal: 20,
      paddingVertical: 14,
    },
    title: { color: colors.text, flex: 1, fontFamily: fonts.sans.semiBold, fontSize: 18, letterSpacing: -0.4 },
    close: { paddingHorizontal: 8, paddingVertical: 4 },
    closeText: { color: colors.accent, fontFamily: fonts.sans.semiBold, fontSize: 16 },
    scroll: { flex: 1 },
    content: { gap: 16, padding: 20, paddingBottom: 40 },
    control: { alignItems: "center", flexDirection: "row", gap: 10 },
    files: { gap: 2 },
    muted: { color: colors.textMuted, fontFamily: fonts.sans.regular, fontSize: 14 },
    fileRow: {
      alignItems: "center",
      borderRadius: 10,
      flexDirection: "row",
      gap: 8,
      minHeight: 44,
      paddingHorizontal: 10,
    },
    pressed: { backgroundColor: colors.surface },
    fileName: { color: colors.text, flex: 1, fontFamily: fonts.sans.medium, fontSize: 15 },
    chevron: { color: colors.textMuted, fontFamily: fonts.sans.regular, fontSize: 18 },
    fileBody: { paddingBottom: 12, paddingHorizontal: 10 },
  });
