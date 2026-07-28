(() => {
  try {
    const storedTheme = window.localStorage.getItem("chartscope_theme");
    if (
      storedTheme === "violet" ||
      storedTheme === "blue" ||
      storedTheme === "green"
    ) {
      document.documentElement.dataset.theme = storedTheme;
    }
  } catch {
    // Local theme storage is optional.
  }
})();
