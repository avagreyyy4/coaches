// Expand/collapse the "Coaches" group in the sidebar.
(function () {
  const toggle = document.getElementById("coaches-toggle");
  const subnav = document.getElementById("coaches-subnav");
  if (!toggle || !subnav) return;

  toggle.addEventListener("click", () => {
    const expanded = toggle.getAttribute("aria-expanded") === "true";
    toggle.setAttribute("aria-expanded", String(!expanded));
    subnav.classList.toggle("collapsed", expanded);
  });
})();

// Register the freshness worker (see sw.js) so a new deploy shows up on the
// next visit instead of after a manual reload.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch((err) => console.warn("[sw] not registered:", err.message));
}
