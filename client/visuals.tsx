import { Children, isValidElement, type ReactNode } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";

/** "1 unsaved change", "2 unsaved changes". */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * A settings card outlined in the danger color, for state that is lost or wrong unless the owner acts.
 * Copied from the Agent Vault plugin; not part of `@getpaseo/plugin`. "neutral" draws it like a
 * settings card, so a card that switches tone keeps its size.
 */
export function AttentionCard({
  theme,
  tone = "danger",
  children,
}: {
  theme: PluginTheme;
  tone?: "danger" | "neutral";
  children: ReactNode;
}) {
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: tone === "danger" ? theme.colors.statusDanger : theme.colors.border,
        borderRadius: 8,
        overflow: "hidden",
        backgroundColor: theme.colors.surface1,
      }}
    >
      {Children.toArray(children).map((child, index) => (
        <View
          key={isValidElement(child) && child.key !== null ? child.key : index}
          style={index ? { borderTopWidth: 1, borderTopColor: theme.colors.border } : undefined}
        >
          {child}
        </View>
      ))}
    </View>
  );
}
