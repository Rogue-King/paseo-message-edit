import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Alert, Platform } from "react-native";
import { Settings } from "./client/settings";
import { actions, explain } from "./client/actions";
import { installWeb } from "./client/web";

export default function contribute(client: PluginClientContext) {
  const notice = (message: string, recovery?: string) => {
    if (Platform.OS === "web") web.notice(message, recovery);
    else
      Alert.alert(
        "Message edit and recall",
        [message, recovery].filter(Boolean).join("\n\n"),
      );
  };
  const api = actions(client, notice);
  const web = installWeb(client, api);
  const removeSettings = client.addSettingsScreen({
    id: "preferences",
    title: "Message edit and recall",
    icon: "Pencil",
    Component: Settings,
  });
  const removeCommand = client.addCommandCenterItem({
    id: "restore-last",
    title: "Restore and edit the last message",
    context: "agent",
    icon: "Undo2",
    keywords: ["edit", "restore", "recall", "undo", "编辑", "撤回"],
    async onSelect({ agent }) {
      try {
        await api.latest(agent.id);
      } catch (e) {
        notice(explain(e));
      }
    },
  });
  return () => {
    api.dispose();
    web.dispose();
    removeCommand();
    removeSettings();
  };
}
