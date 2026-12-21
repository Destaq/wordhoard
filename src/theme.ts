// Run before the stylesheets and module graph so recovery starts on the
// writer's usual paper. Older versions kept the theme with the other styles.
try {
  const value: unknown = JSON.parse(localStorage.getItem('ink:theme') ?? localStorage.getItem('ink:style') ?? 'null')
  const theme = value && typeof value === 'object' && 'theme' in value ? value.theme : value
  if (theme === 'night' || theme === 'cream' || theme === 'auto' || theme === 'day') {
    document.documentElement.dataset.theme = theme
  }
} catch {} // Private windows may deny access to storage.
