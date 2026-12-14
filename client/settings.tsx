import React from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { settings, type Preferences } from "../shared/contracts";

export function Settings({ theme, layout }: PluginSurfaceProps) {
  const state = useSettings(settings);
  const c = theme.colors,
    size = theme.fontSize?.base ?? 14;
  function group<K extends keyof Preferences>(
    key: K,
    title: string,
    choices: [Preferences[K], string][],
    note: string,
  ) {
    if (state.status !== "ready") return null;
    return (
      <View style={{ gap: 8, marginBottom: 24 }}>
        <Text
          style={{ color: c.foreground, fontSize: size, fontWeight: "600" }}
        >
          {title}
        </Text>
        <View
          style={{
            flexDirection: layout.compact ? "column" : "row",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          {choices.map(([value, label]) => {
            const active = state.values[key] === value;
            return (
              <Pressable
                key={value}
                accessibilityRole="radio"
                accessibilityState={{ checked: active }}
                disabled={state.saving}
                onPress={() =>
                  void state.save(
                    { ...state.values, [key]: value },
                    state.revision,
                  )
                }
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  borderRadius: 10,
                  backgroundColor: active ? c.accent : c.surface1,
                }}
              >
                <Text
                  style={{
                    color: active ? c.accentForeground : c.foreground,
                    fontSize: size,
                  }}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text
          style={{
            color: c.foregroundMuted,
            fontSize: theme.fontSize?.sm ?? 13,
          }}
        >
          {note}
        </Text>
      </View>
    );
  }
  return (
    <ScrollView
      style={{ backgroundColor: c.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 28 }}
    >
      {group(
        "mode",
        "默认回退范围",
        [
          ["conversation", "仅回退对话"],
          ["both", "同时回退对话和文件"],
        ],
        "会移除所选消息及后续对话。回退文件还会撤销相应文件变更，仅在提供方支持时生效。",
      )}
      {group(
        "fallback",
        "不支持回退的提供方",
        [
          ["fork", "分叉到新标签页"],
          ["composer_only", "仅回写到当前输入框"],
        ],
        "分叉保留原对话。仅回写时不会发送消息。",
      )}
      {group(
        "draft",
        "输入框已有草稿时",
        [
          ["replace", "直接替换"],
          ["append", "追加到末尾"],
        ],
        "撤回后请检查草稿再发送。图片和附件需重新添加。",
      )}
      {state.status !== "ready" || state.saveError ? (
        <Text style={{ color: c.foreground }}>
          {state.status === "loading"
            ? "正在加载…"
            : state.status === "ready"
              ? state.saveError
              : state.error}
        </Text>
      ) : null}
      <Pressable disabled={state.saving} onPress={() => void state.reset()}>
        <Text style={{ fontSize: size, color: c.foregroundMuted }}>
          恢复默认设置
        </Text>
      </Pressable>
    </ScrollView>
  );
}
