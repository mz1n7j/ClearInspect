import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Analytics } from "@vercel/analytics/react";
import App from "./App.jsx";
import { analyticsBeforeSend } from "./analyticsUrl.mjs";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
    <Analytics beforeSend={analyticsBeforeSend} />
  </StrictMode>
);
