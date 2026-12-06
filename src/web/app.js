(() => {
  const themes = ['system', 'light', 'dark'];
  const key = 'runsplit-theme';
  const legacyKey = 'tracegate-theme';
  const root = document.documentElement;
  let theme = 'system';

  try {
    const saved = localStorage.getItem(key);
    if (themes.includes(saved)) {
      theme = saved;
    } else {
      const legacy = localStorage.getItem(legacyKey);
      if (themes.includes(legacy)) {
        theme = legacy;
        localStorage.setItem(key, theme);
      }
    }
  } catch {
    // Theme switching still works for the current page when storage is unavailable.
  }
  try {
    localStorage.removeItem(legacyKey);
  } catch {
    // Storage may be unavailable.
  }

  root.dataset.theme = theme;

  document.addEventListener('DOMContentLoaded', () => {
    const button = document.querySelector('[data-theme-switch]');
    if (!button) return;

    button.textContent = button.dataset[theme];
    button.hidden = false;
    button.addEventListener('click', () => {
      theme = themes[(themes.indexOf(theme) + 1) % themes.length];
      root.dataset.theme = theme;
      button.textContent = button.dataset[theme];
      try {
        localStorage.setItem(key, theme);
      } catch {
        // The current page already reflects the new choice.
      }
    });
  });
})();
