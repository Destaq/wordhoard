export const appleKeyboard = () => /^(Mac|iPhone|iPad|iPod)/.test(navigator.platform)

// Ctrl moves the caret on macOS. Elsewhere AltGr can appear as Ctrl+Alt
// without the AltGraph flag, including on Czech and Polish keyboards.
export function shortcutModifier(event: KeyboardEvent | MouseEvent) {
  if (appleKeyboard()) return event.metaKey && !event.ctrlKey
  return event.ctrlKey && !event.metaKey && !event.getModifierState('AltGraph') &&
    (!event.altKey || 'key' in event && event.key.startsWith('Arrow'))
}
