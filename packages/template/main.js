// My Plugin — minimal marketplace panel with persistent per-plugin data.
// Rename the plugin and replace this example with your own useful behavior.

export async function activate(context) {
  const savedLaunches = await context.storage.getItem("my-plugin.launches");
  const previous = Number(savedLaunches || "0");
  const launches = (Number.isSafeInteger(previous) && previous >= 0 ? previous : 0) + 1;
  await context.storage.setItem("my-plugin.launches", String(launches));

  context.ui.registerPanel({
    title: "My Plugin",
    render(container) {
      const summary = document.createElement("p");
      summary.textContent = `This panel has opened ${launches} time(s).`;

      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Save a click";
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          const current = Number(await context.storage.getItem("my-plugin.clicks") || "0");
          const clicks = (Number.isSafeInteger(current) && current >= 0 ? current : 0) + 1;
          await context.storage.setItem("my-plugin.clicks", String(clicks));
          summary.textContent = `Saved clicks: ${clicks}. Data survives app restarts.`;
          context.ui.notify("Click saved in this plugin's private storage.");
        } catch (error) {
          summary.textContent = `Could not save data: ${error.message || error}`;
        } finally {
          button.disabled = false;
        }
      });
      container.append(summary, button);
    },
  });
}
