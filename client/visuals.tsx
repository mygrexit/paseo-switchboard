import { Children, isValidElement, type ReactNode } from "react";
import { Platform, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { pillColors } from "./draft";

/** "1 unsaved change", "2 unsaved changes". */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export type Tone = "active" | "success" | "warning" | "danger" | "muted";

/** Paseo's spacing and type scale (not part of `PluginTheme`): a settings row's padding, a hint's and a title's size. */
const ROW_PADDING = 16;
const NOTICE_PADDING = 12;
const SMALL = 12;
const BASE = 14;
const LINE = { [SMALL]: 18, [BASE]: 20 };

/**
 * A short state word with an icon on a pill, coloured as Paseo's status badges (`pillColors`, GLOSSARY "Status pill").
 * The word and the icon carry the state, so colour is never the only signal.
 */
export function StatusPill({ tone, label, theme }: { tone: Tone; label: string; theme: PluginTheme }) {
  const colors = pillColors(tone, theme.colors);
  return (
    <View
      accessible
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        borderRadius: 9999,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.fill,
        paddingHorizontal: 8,
        paddingVertical: 3,
      }}
    >
      <Icon name={colors.icon} size={SMALL} color={colors.text} />
      <Text style={{ color: colors.text, fontSize: SMALL }}>{label}</Text>
    </View>
  );
}

/**
 * A line inside a card that asks or warns, with an icon before it, in the warning colour: softer than a row's error,
 * which Paseo draws in the danger colour.
 */
export function Notice({ text, theme, icon = "CircleAlert" }: { text: string; theme: PluginTheme; icon?: string }) {
  const color = theme.colors.statusWarning;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: ROW_PADDING, paddingVertical: NOTICE_PADDING }}>
      <View style={{ paddingTop: 2 }}>
        <Icon name={icon} size={BASE} color={color} />
      </View>
      <Text style={{ flex: 1, color, fontSize: SMALL, lineHeight: LINE[SMALL] }}>{text}</Text>
    </View>
  );
}

/**
 * Sentences inside a card, padded as a settings row so they line up with the rows around them. Without a title they are
 * the part's main text, in the text colour; with one, the title reads as a row title and the sentences as muted text
 * under it. `children` follow the sentences.
 */
export function Prose({ title, lines, theme, children }: { title?: string; lines: readonly string[]; theme: PluginTheme; children?: ReactNode }) {
  const body = { color: title === undefined ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: BASE, lineHeight: LINE[BASE] };
  return (
    <View style={{ padding: ROW_PADDING, gap: 8 }}>
      {title === undefined ? null : <Text style={{ color: theme.colors.foreground, fontSize: BASE, fontWeight: "600" }}>{title}</Text>}
      {lines.map((line, index) => (
        <Text key={index} style={body}>
          {line}
        </Text>
      ))}
      {children}
    </View>
  );
}

/** A sentence to copy, selectable, on the raised surface in a monospace face. */
export function Example({ text, theme }: { text: string; theme: PluginTheme }) {
  return (
    <Text
      selectable
      style={{
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface2,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 6,
        padding: 8,
        fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }),
        fontSize: SMALL,
      }}
    >
      {text}
    </Text>
  );
}

/**
 * A settings card outlined in the danger color, for state that is wrong unless the owner acts, or in the warning
 * color, for changes not saved yet. After the Agent Vault plugin's; not part of `@getpaseo/plugin`. "neutral"
 * draws it like a settings card, so a card that switches tone keeps its size.
 */
export function AttentionCard({
  theme,
  tone = "danger",
  children,
}: {
  theme: PluginTheme;
  tone?: "danger" | "warning" | "neutral";
  children: ReactNode;
}) {
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: tone === "danger" ? theme.colors.statusDanger : tone === "warning" ? theme.colors.statusWarning : theme.colors.border,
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
