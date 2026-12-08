import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { boot } from "./lib/store";
import { loadEditor } from "./page/LazyEditor";
import { router } from "./router";
import "./styles.css";

void boot();
loadEditor().catch(() => {});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
