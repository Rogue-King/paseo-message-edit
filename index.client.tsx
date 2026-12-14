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
        "消息编辑与撤回",
        [message, recovery].filter(Boolean).join("\n\n"),
      );
  };
  const api = actions(client, notice);
  const web = installWeb(client, api);
  const removeSettings = client.addSettingsScreen({
    id: "preferences",
    title: "消息编辑与撤回",
    icon: "Pencil",
    Component: Settings,
  });
  const removeCommand = client.addCommandCenterItem({
    id: "restore-last",
    title: "撤回并编辑上一条消息",
    context: "agent",
    icon: "Undo2",
    keywords: ["编辑", "撤回", "edit", "restore"],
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
