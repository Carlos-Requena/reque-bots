import "@fontsource-variable/inter/index.css";
import "./avatars.css";
import "./style.css";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { VIDEO_CHARACTER_IDS, posterUrl } from "./avatar/manifest.js";
import { appUpdates } from "./updates.js";

for (const id of VIDEO_CHARACTER_IDS) new Image().src = posterUrl(id);

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
void appUpdates.check("startup");
