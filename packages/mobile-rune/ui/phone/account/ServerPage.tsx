import { useEffect, useState } from "react";
import { useT } from "@/shared/i18n";
import { Icon, Icons } from "../../../../desktop-rune/ui/kit";
import { launchServer, listServers, serverHostOf, type ServerEntry } from "../../../js/servers";
import { connectServer } from "../../servers/ConnectServer";
import { removeServer, switchToServer } from "../../servers/switch";
import { phoneSheet } from "../ask";
import { glyph } from "../icons";
import { Button, Dot, Hairline, TEXT, useRn } from "../kit";
import { tapLight } from "../kit";

// packages/mobile's ServerSection (the drawer's Server page): Stella's own servers and each
// self-hosted one this phone has paired with, the one in use marked; tap another to move the app
// onto it, remove a self-hosted one, or pair with a new one.

export const useServerName = (): string => {
  const t = useT();
  return launchServer.kind === "hosted" ? t("mobile.selfHost.hostedName") : launchServer.name;
};

export function ServerPage({ shown }: { shown: boolean }) {
  const t = useT();
  const c = useRn();
  const [servers, setServers] = useState<ServerEntry[]>(() => listServers());
  const [busy, setBusy] = useState(false);
  // A server paired from the connect screen shows when the page is back in view.
  useEffect(() => {
    if (shown) setServers(listServers());
  }, [shown]);

  const nameOf = (entry: ServerEntry) => (entry.kind === "hosted" ? t("mobile.selfHost.hostedName") : entry.name);

  const confirmSwitch = async (entry: ServerEntry) => {
    tapLight();
    const choice = await phoneSheet({
      title: t("mobile.selfHost.switchTitle", { name: nameOf(entry) }),
      message: t("mobile.selfHost.switchBody"),
      actions: [{ id: "switch", label: t("mobile.selfHost.switchButton") }],
      cancel: t("mobile.common.cancel"),
      alert: true,
    });
    if (choice !== "switch") return;
    setBusy(true);
    void switchToServer(entry.id).finally(() => setBusy(false));
  };

  const confirmRemove = async (entry: ServerEntry) => {
    if (entry.kind === "hosted") return;
    tapLight();
    const choice = await phoneSheet({
      title: t("mobile.selfHost.removeTitle", { name: nameOf(entry) }),
      message: t("mobile.selfHost.removeBody"),
      actions: [{ id: "remove", label: t("mobile.selfHost.removeButton") }],
      destructive: "remove",
      cancel: t("mobile.common.cancel"),
      alert: true,
    });
    if (choice !== "remove") return;
    setBusy(true);
    void removeServer(entry.id)
      .then(() => setServers(listServers()))
      .finally(() => setBusy(false));
  };

  return (
    <col>
      <col gap={4}>
        {servers.map((entry) => {
          const active = entry.id === launchServer.id;
          return (
            <row key={entry.id} minH={50} py={7} align="center" gap={12}>
              <row
                id={`phone-server-row-${entry.id}`}
                role="button"
                label={nameOf(entry)}
                selected={active}
                focusable={!busy && !active}
                disabled={busy || active}
                grow={1}
                minW={0}
                align="center"
                gap={12}
                pressScale={0.985}
                onPress={busy || active ? undefined : () => void confirmSwitch(entry)}
              >
                <box w={24} center shrink={false}>
                  <Icon icon={entry.kind === "hosted" ? glyph("cloud") : Icons.stella.Monitor} size={20} color={c.textMuted} />
                </box>
                <col grow={1} minW={0} gap={3}>
                  <row align="center" gap={8}>
                    <text {...TEXT.toggleLabel} color={c.text} maxLines={1} shrink>
                      {nameOf(entry)}
                    </text>
                    {active ? <Dot size={6} /> : null}
                  </row>
                  <text {...TEXT.rowSub} color={c.textMuted} maxLines={1}>
                    {entry.kind === "hosted" ? t("mobile.selfHost.hostedSub") : t("mobile.selfHost.selfHostedSub", { host: serverHostOf(entry) })}
                  </text>
                </col>
              </row>
              {entry.kind === "self-hosted" ? (
                <box
                  id={`phone-server-remove-${entry.id}`}
                  role="button"
                  label={t("mobile.selfHost.removeButtonA11y", { name: nameOf(entry) })}
                  focusable={!busy}
                  disabled={busy}
                  w={32}
                  h={32}
                  ml={10}
                  center
                  pressScale={0.92}
                  onPress={busy ? undefined : () => void confirmRemove(entry)}
                >
                  <Icon icon={Icons.stella.Trash2} size={16} color={c.textMuted} />
                </box>
              ) : null}
            </row>
          );
        })}
      </col>

      <Hairline space={18} />

      <row>
      <Button
        id="phone-account-add-server"
        size="sm"
        label={t("mobile.selfHost.addServer")}
        icon={glyph("plus")}
        disabled={busy}
        onPress={() => {
          if (busy) return;
          tapLight();
          connectServer.open();
        }}
      />
      </row>
    </col>
  );
}
