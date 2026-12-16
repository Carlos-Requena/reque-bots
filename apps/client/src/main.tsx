import "@fontsource-variable/inter/index.css";
import "./avatars.css";
import "./style.css";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
