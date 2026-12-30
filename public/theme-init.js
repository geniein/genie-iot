// Apply the saved palette before the stylesheet and React load.
try {
  document.documentElement.dataset.theme =
    localStorage.getItem("flow-theme") === "dark" ? "dark" : "light";
} catch {
  document.documentElement.dataset.theme = "light";
}
