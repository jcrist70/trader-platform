import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import { Guard } from "../../platform/Guard";

const el = document.getElementById("root");
if (!el) throw new Error("#root missing");
createRoot(el).render(
  <StrictMode>
    <Guard what="Trade Agent">
      <App />
    </Guard>
  </StrictMode>,
);
