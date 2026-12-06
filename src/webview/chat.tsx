import "./chat.css";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { Home } from "./home";
import { inHome } from "./vscode";

createRoot(document.getElementById("app")!).render(inHome ? <Home /> : <App />);
