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
        "Default rewind scope",
        [
          ["conversation", "Conversation only"],
          ["both", "Conversation and files"],
        ],
        "Removes the selected message and everything after it. Rewinding files also undoes their changes, when the provider supports it.",
      )}
      {group(
        "fallback",
        "Providers without rewind",
        [
          ["fork", "Fork to a new tab"],
          ["composer_only", "Write back to composer only"],
        ],
        "Forking keeps the original conversation. Write-back does not send a message.",
      )}
      {group(
        "draft",
        "When the composer already has a draft",
        [
          ["replace", "Replace it"],
          ["append", "Append to the end"],
        ],
        "Review the draft after restoring before sending. Images and attachments must be re-added.",
      )}
      {state.status !== "ready" || state.saveError ? (
        <Text style={{ color: c.foreground }}>
          {state.status === "loading"
            ? "Loading…"
            : state.status === "ready"
              ? state.saveError
              : state.error}
        </Text>
      ) : null}
      <Pressable disabled={state.saving} onPress={() => void state.reset()}>
        <Text style={{ fontSize: size, color: c.foregroundMuted }}>
          Restore default settings
        </Text>
      </Pressable>
    </ScrollView>
  );
}
