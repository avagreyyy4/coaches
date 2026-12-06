// Renders the coach directory on the home page: one placard per coach,
// each linking to that coach's page.
(function () {
  const grid = document.getElementById("coach-grid");
  if (!grid) return;

  const ARROW =
    '<svg class="coach-card-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="8 7 17 7 17 16"></polyline></svg>';

  function render() {
    grid.innerHTML = "";
    window.COACHES.forEach((coach) => {
      const card = document.createElement("a");
      card.className = "coach-card";
      card.href = `${coach.id}.html`;
      card.innerHTML = `${ARROW}<span class="coach-card-name"></span>`;
      card.querySelector(".coach-card-name").textContent = coach.name;
      grid.appendChild(card);
    });
  }

  window.onCoachAuthChange((session) => {
    if (session) render();
  });
})();
