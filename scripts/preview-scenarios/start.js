// Tutorial scenario: `&scenario=start&surface=home` (the home has the "How to use beam" row; a chat's start screen is `&empty=1`). Clicks "How to use beam" after 600 ms, so the tutorial dialog opens by itself. `&open=0` leaves it closed. `&all=1` opens every accordion row.
window.beamScenarios.push(() => {
  const params = new URLSearchParams(location.search);
  if (params.get("open") === "0") return;
  setTimeout(() => {
    document.querySelector(".guides-open")?.click();
    setTimeout(() => {
      if (params.get("all") === "1") document.querySelectorAll(".modal details").forEach((row) => (row.open = true));
    }, 100);
  }, 600);
});
