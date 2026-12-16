import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { findSupport } from "./capture";
import { Gate } from "./Login";
import { HOSTED } from "./storage";
import "./styles.css";
const draw = () =>
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>{HOSTED ? <Gate /> : <App />}</React.StrictMode>,
  );
if (window.voices) draw();
else void findSupport().finally(draw);
