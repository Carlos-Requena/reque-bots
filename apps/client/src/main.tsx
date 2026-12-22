import "@fontsource-variable/inter/index.css";
import "@fontsource/zen-maru-gothic/latin-700.css";
import "@fontsource/zen-maru-gothic/latin-900.css";
import "@fontsource/zen-maru-gothic/latin-ext-700.css";
import "@fontsource/zen-maru-gothic/latin-ext-900.css";
import "./avatars.css";
import "./style.css";
import "./look/look.css";
import "./chat.css";
import "./directo.css";
import "./expenses.css";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { VIDEO_CHARACTER_IDS, posterUrl } from "./avatar/manifest.js";
import { facePoster } from "./look/Face.js";
import { SPRING } from "./look/motion.js";
import { followKeyboard } from "./look/viewport.js";
import { appUpdates } from "./updates.js";

const page = document.documentElement;
page.style.setProperty("--spring", SPRING.easing);
page.style.setProperty("--spring-ms", SPRING.duration + "ms");
followKeyboard(page);
for (const id of VIDEO_CHARACTER_IDS) {
  new Image().src = facePoster(id);
  new Image().src = posterUrl(id);
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
void appUpdates.check("startup");
