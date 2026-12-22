/** Keeps the app inside the part of the screen that the keyboard leaves free. */
export function followKeyboard(page: HTMLElement) {
  const { visualViewport: view } = window;
  if (!view) return;
  function fit() {
    if (!view) return;
    const covered = Math.max(0, window.innerHeight - view.height - view.offsetTop);
    const typing = covered > 90 && view.scale < 1.05;
    page.dataset.keyboard = String(typing);
    if (typing) {
      page.style.setProperty("--view", view.height + "px");
      page.style.setProperty("--view-top", view.offsetTop + "px");
      page.style.setProperty("--keyboard", covered + "px");
    } else for (const name of ["--view", "--view-top", "--keyboard"]) page.style.removeProperty(name);
  }
  view.addEventListener("resize", fit);
  view.addEventListener("scroll", fit);
  fit();
}
